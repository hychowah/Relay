import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { TabSearchUnavailable, type Embedder, type EmbedderStatus, type PageVectors } from "./tab-search.ts";

/**
 * The models the tab search can use. `related` is the cosine from which a
 * page counts as related; it differs by model, so each is calibrated on the
 * evaluation set (docs/development.md#tab-search-evaluation). Add a model with
 * its pinned revision and the name of its query prompt from its model card.
 */
const tabSearchModels: Record<string, TabSearchModel> = {
  "qwen3-embedding-0.6b": {
    id: "Qwen/Qwen3-Embedding-0.6B",
    revision: "97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3",
    queryPrompt: "query",
    related: 0.335,
  },
  "harrier-oss-v1-270m": {
    id: "microsoft/harrier-oss-v1-270m",
    revision: "31de22b673913c7d658c0f03f792d77c2dcf8ebd",
    queryPrompt: "web_search_query",
    related: 0.355,
  },
};
export const defaultTabSearchModel = "qwen3-embedding-0.6b";

interface TabSearchModel {
  /** The Hugging Face repository. */
  id: string;
  revision: string;
  queryPrompt: string;
  related: number;
}

export type TabSearchEngine = Embedder & { close(): Promise<void> };

/**
 * The tab search's embedder for this server: the local engine
 * (embedder/engine.py) when `RELAY_TAB_SEARCH_PYTHON` names the Python of its
 * venv, running `RELAY_TAB_SEARCH_MODEL` or the default; otherwise one that
 * is absent, so the tab search matches words only. Whether the engine is
 * turned on is kept in [dataDir]'s tab-search.json; it is on until turned off.
 */
export function tabSearchEngine(dataDir: string, env: NodeJS.ProcessEnv = process.env): TabSearchEngine {
  const python = env.RELAY_TAB_SEARCH_PYTHON;
  if (!python) return absentEmbedder();
  const name = env.RELAY_TAB_SEARCH_MODEL || defaultTabSearchModel;
  const model = tabSearchModels[name];
  if (!model)
    throw new Error(`RELAY_TAB_SEARCH_MODEL must name a known model (${Object.keys(tabSearchModels).join(", ")}).`);
  const file = join(dataDir, "tab-search.json");
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const engine = startEmbedder(
    [python, "-I", enginePath, "--model", model.id, "--revision", model.revision, "--query-prompt", model.queryPrompt],
    { name, revision: model.revision, related: model.related },
    { on: saved.meaning !== false },
  );
  return {
    ...engine,
    turn(on) {
      // Saved first, so a failed save changes nothing.
      const temporary = `${file}.tmp`;
      writeFileSync(temporary, JSON.stringify({ meaning: on }) + "\n");
      renameSync(temporary, file);
      engine.turn(on);
    },
  };
}

const enginePath = fileURLToPath(new URL("../embedder/engine.py", import.meta.url));

/**
 * Runs [command], an engine that speaks embedder/engine.py's protocol, as a
 * child while turned [on], and answers through it. Every reply is checked
 * here; a reply that breaks the protocol, a reply later than [timeoutMs], or
 * the child stopping is a fault: the child is stopped, every waiting call
 * fails, and a new child starts after [retryMs], doubling with each fault in
 * a row up to five minutes. Calls never start a child; turning on does.
 * Turning off stops the child and fails every waiting call.
 */
export function startEmbedder(
  command: string[],
  model: { name: string; revision: string; related: number },
  { on = true, retryMs = 5_000, timeoutMs = 30_000 } = {},
): TabSearchEngine {
  let status: EmbedderStatus = { state: "off", model: model.name, revision: model.revision };
  let child: ChildProcess | undefined;
  let nextId = 0, faults = 0, closed = false;
  let restart: NodeJS.Timeout | undefined, startup: NodeJS.Timeout | undefined;
  const waiting = new Map<number, Call>();

  function start() {
    restart = undefined;
    status = { ...status, state: "starting" };
    const started = spawn(command[0], command.slice(1), {
      cwd: dirname(enginePath),
      // Only what the engine needs; none of the service's credentials.
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child = started;
    // The engine's own warnings; drained, never logged, as they could name a page's input.
    started.stderr.resume();
    started.stdin.on("error", () => {});
    started.once("error", (error) => fault(started, `The engine could not start (${error.message}).`));
    started.once("exit", () => fault(started, "The engine stopped."));
    startup = setTimeout(() => fault(started, "The engine took too long to load."), 180_000);
    createInterface({ input: started.stdout }).on("line", (line) => {
      try {
        read(started, JSON.parse(line));
      } catch {
        fault(started, "The engine sent a reply Relay could not read.");
      }
    });
  }

  function read(from: ChildProcess, message: Record<string, unknown>) {
    if (from !== child) return;
    if (message.ready && status.state === "starting") {
      clearTimeout(startup);
      const ready = message.ready as Record<string, unknown>;
      if (!(Number.isInteger(ready.dimensions) && (ready.dimensions as number) > 0)) throw new Error("dimensions");
      status = {
        ...status, state: "ready", error: undefined,
        device: String(ready.device), runtime: String(ready.runtime),
        dimensions: ready.dimensions as number, memoryMB: Number(ready.memoryMB), loadMs: Number(ready.loadMs),
      };
      faults = 0;
      console.log(`Tab search: ${model.name} is ready on ${status.device} after ${status.loadMs} ms.`);
      return;
    }
    if (typeof message.failed === "string" && status.state === "starting") {
      fault(from, message.failed);
      return;
    }
    const call = waiting.get(message.id as number);
    if (!call) throw new Error("unknown reply");
    waiting.delete(call.id);
    clearTimeout(call.timer);
    if (typeof message.error === "string") {
      call.reject(new TabSearchUnavailable(message.error === "out of memory"
        ? "Matching words only: the GPU ran out of memory."
        : "Matching words only: the meaning model failed on this search."));
      return;
    }
    call.resolve(message);
  }

  function fault(from: ChildProcess, reason: string) {
    if (from !== child || closed) return;
    const delay = Math.min(retryMs * 2 ** faults++, 5 * 60_000);
    status = { ...status, state: "failed", error: reason };
    console.warn(`Tab search: the engine failed: ${reason} Trying again in ${Math.round(delay / 1000)} s.`);
    stop(unavailable().message);
    restart = setTimeout(start, delay);
    restart.unref();
  }

  /** Stops the child and any start waiting to run, and fails every waiting call with [message]. */
  function stop(message: string) {
    clearTimeout(restart);
    clearTimeout(startup);
    for (const call of waiting.values()) {
      clearTimeout(call.timer);
      call.reject(new TabSearchUnavailable(message));
    }
    waiting.clear();
    child?.kill("SIGKILL");
    child = undefined;
  }

  function unavailable() {
    if (status.state === "off") return new TabSearchUnavailable(turnedOff);
    return new TabSearchUnavailable(status.state === "starting"
      ? "Matching words only: the meaning model is loading."
      : `Matching words only: the meaning model is not running (${brief(status.error)}). Relay tries again on its own.`);
  }

  /** Sends [request] and resolves with its reply as [parse] reads it; a reply [parse] refuses is a fault. */
  function call<T>(request: Record<string, unknown>, parse: (reply: Record<string, unknown>, dimensions: number) => T) {
    const running = child;
    if (status.state !== "ready" || !running) return Promise.reject(unavailable());
    const dimensions = status.dimensions!;
    const id = ++nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => fault(running, "The engine took too long to answer."), timeoutMs);
      waiting.set(id, {
        id, timer, reject,
        resolve: (reply) => {
          try {
            resolve(parse(reply, dimensions));
          } catch {
            fault(running, "The engine sent a vector Relay could not use.");
            reject(unavailable());
          }
        },
      });
      running.stdin!.write(`${JSON.stringify({ id, ...request })}\n`);
    });
  }

  if (on) start();
  return {
    related: model.related,
    async query(text) {
      const started = performance.now();
      const result = await call({ query: text }, (reply, dimensions) => vector(reply.vector, dimensions));
      status = { ...status, queryMs: Math.round((performance.now() - started) * 10) / 10 };
      return result;
    },
    page: (title, text) => call({ page: { title, text } }, (reply, dimensions): PageVectors => {
      if (!Array.isArray(reply.vectors) || typeof reply.truncated !== "boolean") throw new Error("page");
      return { vectors: reply.vectors.map((v) => vector(v, dimensions)), truncated: reply.truncated };
    }),
    status: () => status,
    turn(on) {
      if (closed || on === (status.state !== "off")) return;
      if (on) {
        faults = 0;
        start();
      } else {
        stop(turnedOff);
        status = { state: "off", model: model.name, revision: model.revision };
      }
    },
    async close() {
      closed = true;
      stop("Matching words only: Relay is stopping.");
    },
  };
}

const turnedOff = "Matching words only: meaning search is turned off.";

interface Call {
  id: number;
  timer: NodeJS.Timeout;
  resolve: (reply: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

/**
 * A base64 vector of [dimensions] finite little-endian float32 values, scaled
 * to unit length, or a throw. The model normalizes in bfloat16, so a length
 * within 1% of one is accepted.
 */
function vector(encoded: unknown, dimensions: number) {
  if (typeof encoded !== "string") throw new Error("vector");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length !== dimensions * 4) throw new Error("dimensions");
  const values = new Float32Array(dimensions);
  let squares = 0;
  for (let i = 0; i < dimensions; i++) {
    values[i] = bytes.readFloatLE(i * 4);
    squares += values[i] * values[i];
  }
  const norm = Math.sqrt(squares);
  if (!Number.isFinite(norm) || Math.abs(norm - 1) > 0.01) throw new Error("unit");
  for (let i = 0; i < dimensions; i++) values[i] /= norm;
  return values;
}

function brief(reason = "") {
  return reason.length > 160 ? `${reason.slice(0, 157)}...` : reason.replace(/\.$/, "");
}

function absentEmbedder(): TabSearchEngine {
  const unavailable = () =>
    Promise.reject(new TabSearchUnavailable("Matching words only: meaning search is not set up on this Relay."));
  return {
    related: 1,
    query: unavailable,
    page: unavailable,
    status: () => ({ state: "absent" }),
    turn: () => {},
    close: async () => {},
  };
}
