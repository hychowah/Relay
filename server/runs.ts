import { setTimeout as delay } from "node:timers/promises";
import type { AppContext, Run, ViewContext } from "../shared/types.ts";
import type { Harness } from "./harness.ts";
import type { agentMemories } from "./memories.ts";
import type { SavedRun, Store } from "./store.ts";

type RunAgent = Pick<Harness, "prompt" | "inspect" | "interrupt" | "complete">;

/** The user's message as the messages route accepted it. */
interface Question {
  text: string;
  deviceId: string;
  tabId: string;
  context?: ViewContext;
  appContext?: AppContext;
  /** A screenshot, as base64 PNG. */
  image?: string;
  responseStyle?: Run["responseStyle"];
}

/**
 * Agent runs, one per question: recording it, the agent's turn, and its end.
 * A run ends once, each way with its own message:
 *   completed    the agent went idle; pending view commands stay open for a late acknowledgement
 *   failed       the agent reported an error, or a call to it threw; pending commands fail
 *   cancelled    the user stopped it and the agent confirmed; pending commands failed when the stop began
 *   interrupted  the agent did not confirm a stop, or Relay stopped; pending commands fail
 * Runs left running by an earlier process are ended by Store.recover.
 * Callers check the conversation, the question, the provider switch and that
 * no run is active before `start`; nothing here checks them again.
 */
export function createRuns(
  store: Store,
  agent: () => RunAgent,
  memories: Pick<ReturnType<typeof agentMemories>, "afterReply">,
) {
  const turns = new Set<Promise<void>>();
  const admissions = new Map<string, Promise<void>>();
  // Apart from the turn: a Stop that lands during the first inspection ends
  // the turn while its interrupt is still pending, and tools stay refused
  // until the Stop finishes.
  const cancelling = new Set<string>();
  const controllers = new Map<string, AbortController>();
  let stopping = false;

  function live(runId: string) {
    return !stopping && !cancelling.has(runId) && store.run(runId)?.status === "running";
  }

  async function turn(
    runId: string,
    sessionId: string,
    recoverBefore: string | undefined,
    messageId: string,
    { text, context, appContext, image }: Question,
  ) {
    const timing: { admittedAt?: string; firstTextAt?: string } = {};
    const end = (status: "completed" | "failed", error?: string, usage?: Record<string, number>) => {
      store.finishRun(runId, status, error, usage, timing);
      // A completed run's view commands stay open for a late acknowledgement.
      if (status === "failed") store.failPendingCommands(runId, "The agent request failed.");
    };
    try {
      // A stop or failed poll can leave assistant text only in OpenCode.
      const before = await agent().inspect(sessionId, recoverBefore ? "history" : "usage");
      const baseline = before.usage ?? {};
      if (!live(runId)) return;
      const conversation = store.conversation(store.run(runId)!.conversationId)!;
      if (recoverBefore) store.recoverReplies(conversation.id, recoverBefore, before.messages);
      const admission = agent().prompt(sessionId, text, context, appContext, conversation.reasoningEffort,
        image ? { png: image, relayFile: messageId } : undefined);
      admissions.set(runId, admission);
      try {
        await admission;
        timing.admittedAt = new Date().toISOString();
      } finally {
        admissions.delete(runId);
      }
      while (live(runId)) {
        const state = await agent().inspect(sessionId, "turn");
        if (!live(runId)) return;
        const run = store.run(runId)!;
        const usage =
          state.usage &&
          Object.fromEntries(
            Object.entries(state.usage).map(([key, value]) => [
              key,
              value - (baseline[key] ?? 0),
            ]),
          );
        for (const message of state.messages) {
          if (message.role === "assistant") {
            if (message.text.trim()) timing.firstTextAt ??= new Date().toISOString();
            store.message(run.conversationId, message);
          }
        }
        // A failed poll can leave the previous turn still finishing at admission.
        if (recoverBefore && before.status === "running" && state.status !== "running") {
          const history = await agent().inspect(sessionId, "history");
          if (!live(runId)) return;
          store.recoverReplies(conversation.id, recoverBefore, history.messages);
        }
        if (state.status === "error") {
          end("failed", state.error ?? "The agent could not finish this request.", usage);
          return;
        }
        if (state.status === "idle") {
          end("completed", undefined, usage);
          // After finishing, so a Stop during the check cannot cancel the reply.
          await memories.afterReply(run, { id: messageId, text }, (prompt, signal) => agent().complete(prompt, signal),
            controllers.get(runId)!.signal);
          return;
        }
        await delay(100);
      }
    } catch (error) {
      if (!live(runId)) return;
      end("failed", error instanceof Error ? error.message : "Agent request failed.");
    }
  }

  /** Keeps `task`, the turn or check of a run, until it settles. */
  function track(runId: string, task: Promise<void>) {
    turns.add(task);
    void task.finally(() => { turns.delete(task); controllers.delete(runId); });
  }

  return {
    /**
     * Records the question (naming a new conversation after it), starts the
     * turn in the background and returns the running run. When the previous
     * run did not complete, the turn first recovers text the agent wrote that
     * was not recorded.
     */
    start(conversationId: string, question: Question): SavedRun {
      const snapshot = store.snapshot(conversationId)!;
      const previous = snapshot.runs.at(-1);
      if (!snapshot.messages.length)
        store.renameConversation(conversationId, question.text.slice(0, 80));
      const { messageId, ...run } = store.startRun(conversationId, question.text, question.deviceId, question.tabId,
        question.context, question.appContext, question.image ? Buffer.from(question.image, "base64") : undefined,
        question.responseStyle);
      controllers.set(run.id, new AbortController());
      const recoverBefore = previous && previous.status !== "completed" ? messageId : undefined;
      track(run.id, turn(run.id, store.sessionId(conversationId)!, recoverBefore, messageId, question));
      return run;
    },

    /** Whether a run's turn or its check after the reply is still under way. */
    busy: (runId: string) => controllers.has(runId),

    /** Starts the check after the reply again, once the user has put an ended run in another project. */
    recheck(runId: string) {
      const run = store.run(runId)!, controller = new AbortController();
      const question = store.snapshot(run.conversationId)!.messages.find((message) => message.id === run.messageId)!;
      controllers.set(runId, controller);
      track(runId, memories.afterReply(run, question, (prompt, signal) => agent().complete(prompt, signal), controller.signal, true));
    },

    /**
     * Stops a running run; does nothing to one that has ended. Waits for the
     * question to reach the agent before interrupting, so no work is queued
     * after the stop. If the agent does not confirm, records the run
     * interrupted and rethrows the agent's error.
     */
    async cancel(runId: string) {
      const run = store.run(runId);
      if (run?.status !== "running") return;
      cancelling.add(runId);
      controllers.get(runId)?.abort();
      store.failPendingCommands(runId, "The request was cancelled.");
      try {
        await admissions.get(runId);
        await agent().interrupt(store.sessionId(run.conversationId)!);
        store.finishRun(runId, "cancelled");
      } catch (error) {
        store.finishRun(runId, "interrupted", "The agent did not confirm cancellation.");
        throw error;
      } finally {
        cancelling.delete(runId);
      }
    },

    /** Whether work may still happen for this run: it is running, no stop has begun, and Relay is not stopping. */
    live,

    /** Aborted when the run is cancelled or Relay stops; undefined once its turn has finished. */
    signal(runId: string): AbortSignal | undefined {
      return controllers.get(runId)?.signal;
    },

    /** No run's turn or after-reply memory check is in flight. A provider switch waits for this. */
    get idle() {
      return turns.size === 0;
    },

    /** True once close has begun. */
    get stopping() {
      return stopping;
    },

    /** Ends every running run as interrupted before awaiting anything, then waits for admissions, interrupts and turns to settle. */
    async close() {
      stopping = true;
      for (const controller of controllers.values()) controller.abort();
      const running = store.conversations().flatMap((item) => store.activeRun(item.id) ?? []);
      for (const run of running) {
        store.finishRun(run.id, "interrupted", "Relay stopped before this run finished.");
        store.failPendingCommands(run.id, "Relay stopped.");
      }
      await Promise.allSettled(admissions.values());
      await Promise.allSettled(running.map((run) => agent().interrupt(store.sessionId(run.conversationId)!)));
      await Promise.allSettled(turns);
    },
  };
}
