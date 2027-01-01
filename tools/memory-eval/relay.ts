// One empty Relay of one checkout, in a process and a data folder of its own,
// used over the HTTP API as the clients use it. Its model is whatever
// `connection` answers; it holds no real pass and nothing of the user's Relay. An
// app that it is given answers with what that app holds.
import { execFileSync, fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { ReadableStream } from "node:stream/web";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type LiveMode, type ProviderConnection, refusal } from "../../server/provider-connection.ts";
import { startProviderGateway } from "../../server/provider-gateway.ts";
import type { AnswerReview } from "../../server/wrong-answers.ts";
import { liveProviders } from "../../shared/provider.ts";
import type { Bot, Conversation, Memory, Message, Project, Run, ToolRecord } from "../../shared/types.ts";

export interface RelayOptions {
  /** The folder of the version to run, with `npm ci` done. */
  checkout: string;
  provider: LiveMode;
  model: string;
  connection: ProviderConnection;
  /** The names of the projects it starts with. */
  projects: string[];
  /** The apps that its agent has beside the built-in Browser and Files. Without this it has no app at all. */
  apps?: Array<{ id: string; name: string; serverUrl: string }>;
  /** A reply that takes longer is stopped. */
  longestReplyMs?: number;
}

/** What stands when a chat begins. */
export interface Opening {
  /** One of the projects that the Relay started with. */
  project?: string;
  /** What the user has set by hand in that project. */
  decided?: { name: string; content: string };
  /** The app that the user looks at. */
  screen?: string;
  /** The only apps that the chat may use. */
  apps?: string[];
}

export interface Reply {
  /** The user's message, which a value saved from it names as its `sourceMessageId`. */
  questionId: string;
  /** The answer's message, which its review names as `messageId`. Missing when there was no answer. */
  answerId?: string;
  /** "cancelled" or "interrupted" only when it took too long. */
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

/** The version of Relay in a folder, or this one. Throws for a folder that holds none. */
export function versionIn(folder = fileURLToPath(new URL("../..", import.meta.url))) {
  const checkout = resolve(folder);
  if (!existsSync(join(checkout, "server/runtime.ts"))) throw new Error(`${checkout} is no checkout of Relay.`);
  const git = (...args: string[]) => execFileSync("git", ["--no-optional-locks", "-C", checkout, ...args], { encoding: "utf8" }).trim();
  return { checkout, commit: git("rev-parse", "--short", "HEAD"), uncommitted: git("status", "--porcelain") !== "" };
}

/** Whether the agent's folder, whose path every model is told, tells the name of the account. */
export const underHome = () => `${realpathSync(tmpdir())}${sep}`.startsWith(`${realpathSync(homedir())}${sep}`);

/** How long after the last provider request and the last reply Relay counts as quiet. A check after a reply starts well within it. */
const quietMs = 1000;
/** How long after a failed request it may be sent again: a check after a reply ends after 30 s, by `checkTime` of server/memory/stages/schedule.ts. */
const retryMs = 35_000;

export async function startRelay({ checkout, provider, model, connection, projects, apps, longestReplyMs = 120_000 }: RelayOptions) {
  let open = 0, lastChange = 0;
  /** When and why each request failed, by its body, until the same one is answered whole. */
  const failed = new Map<string, { at: number; reason: string }>();
  /** Why the connection sends nothing, once it has said that asking again cannot help. */
  let refused: string | undefined;
  const gateway = await startProviderGateway(provider, {
    ...connection,
    async send(mode, path, request) {
      open++;
      lastChange = Date.now();
      // The gateway aborts each request's signal once its answer has gone out or was cut off.
      request.signal!.addEventListener("abort", () => { open--; lastChange = Date.now(); }, { once: true });
      const body = Buffer.from(request.body!).toString();
      const fail = (reason: string) => {
        // Relay itself may have hung up, which is no failure of the provider's.
        if (!request.signal!.aborted) failed.set(body, { at: Date.now(), reason });
      };
      const answer = await connection.send(mode, path, request).catch((error) => {
        fail("The provider could not be reached.");
        throw error;
      });
      if (!answer.ok) {
        const refusing = await refusal(answer.clone());
        if (refusing && !refusing.retry) refused = refusing.reason;
        fail(refusing?.reason ?? `The provider failed with status ${answer.status}.`);
        return answer;
      }
      async function* whole() {
        try {
          if (answer.body) yield* answer.body;
          failed.delete(body);
        } catch (error) {
          fail("The provider's answer broke off.");
          throw error;
        }
      }
      return new Response(ReadableStream.from(whole()) as BodyInit, { headers: answer.headers });
    },
  });
  // The agent tells the model the path of its folder, which must not say to a chat with apps that it is a test.
  const dataDir = mkdtempSync(join(tmpdir(), apps ? "relay-" : "relay-memory-eval-")), appsFile = join(dataDir, "apps.json");
  mkdirSync(join(dataDir, "key-gate"));
  writeFileSync(join(dataDir, "key-gate", provider), gateway.token, { mode: 0o600 });
  if (apps) writeFileSync(appsFile, JSON.stringify(apps));
  const child = fork(fileURLToPath(new URL("serve.ts", import.meta.url)), [checkout, dataDir, new URL(gateway.url).origin], {
    env: { PATH: process.env.PATH, RELAY_PROVIDER: provider, [`${liveProviders[provider].envPrefix}_MODEL`]: model,
      // Whether NordVPN is connected here says nothing about a version, and no search leaves this computer.
      ...apps ? { RELAY_APPS_FILE: appsFile, RELAY_VPN_CHECK: "off" } : {} },
    // What a version logs of an app can hold what a private study says.
    execArgv: [], stdio: ["ignore", "ignore", apps ? "ignore" : "inherit", "ipc"],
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

  const chats = new Map<string, string>(), screens = new Map<string, string>();
  const answers: Array<{ chatId: string; answerId: string }> = [];
  let lastReplyEnded = 0;

  /** Waits until neither the agent nor a check after a reply asks its model anything. Throws when the provider or the connection failed for good: what Relay did then says nothing about the version. */
  async function quiet() {
    while (!refused && (open || Date.now() - Math.max(lastChange, lastReplyEnded) < quietMs || [...failed.values()].some(({ at }) => Date.now() - at < retryMs))) await delay(50);
    const reason = refused ?? [...failed.values()][0]?.reason;
    if (reason) throw new Error(reason);
  }

  return {
    /** Opens the chat called `chat` as this says, before anything is sent in it. */
    async open(chat: string, { project, decided, screen, apps }: Opening) {
      const projectId = projectIds.find(([name]) => name === project)?.[1];
      if (decided) await call("/api/memories", "POST", { projectId, key: decided.name, content: decided.content });
      // A bot is Relay's only way to keep an app from a chat. The model reads its words.
      const bot = apps && await call<Bot>("/api/bots", "POST", { name: "Assistant", objective: "Help the user with what they ask.", scope: "", appIds: apps });
      chats.set(chat, (await call<Conversation>("/api/conversations", "POST", { projectId, botId: bot?.id })).id);
      if (screen) screens.set(chat, screen);
    },

    /**
     * Sends `text` in the chat called `chat`, new the first time it is named,
     * and waits for the reply, not for the check after it. It is sent `after`
     * seconds after the last reply ended, or without `after` once Relay is quiet.
     * Throws, as `evidence` does, when the provider or the connection failed for good.
     */
    async say(chat: string, text: string, after?: number): Promise<Reply> {
      if (!chats.has(chat)) chats.set(chat, (await call<Conversation>("/api/conversations", "POST", {})).id);
      const chatId = chats.get(chat)!;
      if (after === undefined) await quiet();
      else await delay(Math.max(0, lastReplyEnded + after * 1000 - Date.now()));
      const { id } = await call<Run>(`/api/conversations/${chatId}/messages`, "POST", { text, deviceId: "memory-eval", tabId: "memory-eval", ...screens.has(chat) ? { appContext: { appId: screens.get(chat) } } : {} });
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
        if (refused) throw new Error(refused);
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

    quiet,

    /** Relay's own record of the chat called `chat` so far: its runs, its messages, and each tool that the agent called, in order, with the picture that came back. */
    async record(chat: string) {
      const at = `/api/conversations/${chats.get(chat)}`, { runs, messages, tools } = await call<{ runs: Run[]; messages: Message[]; tools: ToolRecord[] }>(at);
      const picture = async ({ id, output }: ToolRecord) => (output as { image?: unknown } | null)?.image ? { picture: Buffer.from(await (await fetch(`${address}${at}/tools/${id}/file`)).arrayBuffer()) } : {};
      return { runs, messages, tools: await Promise.all(tools.map(async (tool) => ({ ...tool, ...await picture(tool) }))) };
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
