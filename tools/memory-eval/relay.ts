// One empty Relay of one checkout, in a process and a data folder of its own,
// used over the HTTP API as the clients use it. Its model is whatever
// `connection` answers; it holds no real pass and opens no real data.
import { fork } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { LiveMode, ProviderConnection } from "../../server/provider-connection.ts";
import { startProviderGateway } from "../../server/provider-gateway.ts";
import type { AnswerReview } from "../../server/wrong-answers.ts";
import { liveProviders } from "../../shared/provider.ts";
import type { Conversation, Memory, Message, Project, Run } from "../../shared/types.ts";

export interface RelayOptions {
  /** The folder of the version to run, with `npm ci` done. */
  checkout: string;
  provider: LiveMode;
  model: string;
  connection: ProviderConnection;
  /** The names of the projects it starts with. */
  projects: string[];
}

export interface Reply {
  /** The user's message, which a value saved from it names as its `sourceMessageId`. */
  questionId: string;
  /** The answer's message, which its review names as `messageId`. Missing when there was no answer. */
  answerId?: string;
  /** "cancelled" or "interrupted" only when it took longer than two minutes. */
  status: Run["status"];
  error?: string;
  text: string;
  startedAt: string;
  endedAt: string;
}

export interface Evidence {
  /** What Relay recorded about every answer. */
  reviews: AnswerReview[];
  /** Each project's values with their history, and under null those of no project. */
  memories: Array<{ project: string | null; memories: Memory[] }>;
}

/** How long after the last provider request and the last reply Relay counts as quiet. A check after a reply starts well within it. */
const quietMs = 1000;
/** How long after a failed request it may be sent again: a check after a reply takes 30 s at most. */
const retryMs = 35_000;
const longestReplyMs = 120_000;

export async function startRelay({ checkout, provider, model, connection, projects }: RelayOptions) {
  let open = 0, lastChange = 0;
  /** When each request that failed did, by its body, until the same one succeeds. */
  const failed = new Map<string, number>();
  const gateway = await startProviderGateway(provider, {
    ...connection,
    async send(mode, path, request) {
      open++;
      lastChange = Date.now();
      // The gateway aborts each request's signal once its answer has gone out or was cut off.
      request.signal!.addEventListener("abort", () => { open--; lastChange = Date.now(); }, { once: true });
      const body = Buffer.from(request.body!).toString();
      const answer = await connection.send(mode, path, request).catch((error) => {
        failed.set(body, Date.now());
        throw error;
      });
      if (answer.ok) failed.delete(body);
      else failed.set(body, Date.now());
      return answer;
    },
  });
  const dataDir = mkdtempSync(join(tmpdir(), "relay-memory-eval-"));
  mkdirSync(join(dataDir, "key-gate"));
  writeFileSync(join(dataDir, "key-gate", provider), gateway.token, { mode: 0o600 });
  const child = fork(fileURLToPath(new URL("serve.ts", import.meta.url)), [checkout, dataDir, new URL(gateway.url).origin], {
    env: { PATH: process.env.PATH, RELAY_PROVIDER: provider, [`${liveProviders[provider].envPrefix}_MODEL`]: model },
    execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"],
    // A process group of its own, so that what it started can be stopped with it.
    detached: true,
  });
  const stopGroup = () => {
    try { process.kill(-child.pid!, "SIGKILL"); }
    catch { /* All of it has ended. */ }
  };
  const ended = new Promise<void>((resolve) => child.once("exit", () => {
    // Nothing is left to do unless it was killed.
    stopGroup();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
    resolve();
  }));

  async function close() {
    if (child.connected) child.disconnect();
    const stuck = setTimeout(stopGroup, 15_000);
    await ended;
    clearTimeout(stuck);
    await gateway.close();
  }

  let address = "";
  async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const answer = await fetch(address + path, {
      method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!answer.ok) throw new Error(`${method} ${path} answered ${answer.status}: ${await answer.text()}`);
    return await answer.json() as T;
  }

  const projectIds: Array<[string, string]> = [];
  try {
    const port = await new Promise<number>((resolve, reject) => {
      child.once("message", (message) => resolve((message as { port: number }).port));
      void ended.then(() => reject(new Error(`Relay of ${checkout} did not start.`)));
    });
    address = `http://127.0.0.1:${port}`;
    for (const name of projects) projectIds.push([name, (await call<Project>("/api/projects", "POST", { name })).id]);
  } catch (error) {
    await close();
    throw error;
  }

  const chats = new Map<string, string>();
  const answers: Array<{ chatId: string; answerId: string }> = [];
  let lastReplyEnded = 0;

  async function quiet() {
    while (open || Date.now() - Math.max(lastChange, lastReplyEnded) < quietMs || [...failed.values()].some((at) => Date.now() - at < retryMs)) await delay(50);
  }

  return {
    /**
     * Sends `text` in the chat called `chat`, new the first time it is named,
     * and waits for the reply, not for the check after it. It is sent `after`
     * seconds after the last reply ended, or without `after` once Relay is quiet.
     */
    async say(chat: string, text: string, after?: number): Promise<Reply> {
      if (!chats.has(chat)) chats.set(chat, (await call<Conversation>("/api/conversations", "POST", {})).id);
      const chatId = chats.get(chat)!;
      if (after === undefined) await quiet();
      else await delay(Math.max(0, lastReplyEnded + after * 1000 - Date.now()));
      const { id } = await call<Run>(`/api/conversations/${chatId}/messages`, "POST", { text, deviceId: "memory-eval", tabId: "memory-eval" });
      const giveUp = Date.now() + longestReplyMs;
      while (true) {
        const { messages, runs } = await call<{ messages: Message[]; runs: Run[] }>(`/api/conversations/${chatId}`);
        const run = runs.find((item) => item.id === id)!;
        if (run.status === "running") {
          // A stop that the agent does not confirm still ends the run.
          if (Date.now() > giveUp) await call(`/api/runs/${id}/cancel`, "POST").catch(() => {});
          await delay(50);
          continue;
        }
        lastReplyEnded = Date.parse(run.finishedAt!);
        const question = messages.findLastIndex((message) => message.role === "user");
        const reply = messages.slice(question + 1);
        const answerId = reply.at(-1)?.id;
        if (answerId) answers.push({ chatId, answerId });
        return {
          questionId: messages[question].id, answerId, status: run.status, error: run.error,
          text: reply.map((message) => message.text).join("\n"), startedAt: run.startedAt, endedAt: run.finishedAt!,
        };
      }
    },

    /** Once Relay is quiet: marks every answer as wrong, which changes no memory, and gives what Relay recorded. */
    async evidence(): Promise<Evidence> {
      await quiet();
      for (const { chatId, answerId } of answers)
        await call(`/api/conversations/${chatId}/messages/${answerId}/wrong`, "PUT", {});
      const memories: Evidence["memories"] = [{ project: null, memories: await call("/api/memories") }];
      for (const [project, id] of projectIds) memories.push({ project, memories: await call(`/api/memories?projectId=${id}`) });
      return { reviews: await call("/api/wrong-answers"), memories };
    },

    /** Stops it and everything it started, and removes its data. */
    close,
  };
}
