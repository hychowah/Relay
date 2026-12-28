// Gets one version of memory ready for a private comparison, and runs it.
// Whatever can be wrong with it is found here on an invented state and
// question, before Relay is asked for a case.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inCheckout, type Kind, type LiveProvider, type ManagerInputs, type ManagerResult, type ReplayAnswer, type ReplayInputs } from "../../server/evaluation/index.ts";
import type { ManagerDescription } from "../../server/memory/index.ts";
import { type Source, sourceIn } from "../../server/releases.ts";
import type { Answer, Request } from "./agent.ts";
import { scripted } from "./models.ts";
import type { Does, Given, Sent, Step } from "./replay.ts";

/** Why a side cannot take part, in a sentence with nothing private in it. */
export class Unavailable extends Error {}

/** Who answers a side: what the command does at each step, or a real model, which the side's own agent asks through `send`. */
export type Answers = ((step: Step) => Promise<Does>) | { provider: LiveProvider; model: string; send(request: Request): Promise<Answer> };

/** A version of memory as the command line names it: a build, and the parts taken from others. `model` and `times`: who answers, and how often. */
export interface SideName {
  name: string;
  model?: string;
  times: number;
  build: string;
  parts: Array<{ part: string; build: string }>;
}

export interface ReadySide {
  name: string;
  memory: ManagerDescription;
  /** Repeats what a case looked up. Throws when the side did not manage it, without a reason, since that could hold private text. */
  lookUp(inputs: ReplayInputs): Promise<{ answers: ReplayAnswer[] }>;
  /** Says the messages of a case again, with this model. Throws as `lookUp` does. */
  sayAgain(inputs: ManagerInputs, model: Answers): Promise<ManagerResult>;
}

const own = fileURLToPath(new URL("../..", import.meta.url));
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** `[model[:times]][@build][+memory=build][+stage=build]`, where a build is a folder or a release, and this checkout when there is none. A side names a model where messages are said again, and nowhere else. */
export function readSide(name: string, kind: Kind = "retrieval"): SideName {
  const [first, ...parts] = name.split(/\+(?=[a-z]+=)/).map((part) => part.trim());
  const [, model, times = "1", build = ""] = /^([^@:]+)?(?::([1-9]))?(?:@(.+))?$/.exec(first) ?? [];
  if (kind === "retrieval" && (model || first.startsWith(":")) || first && !model && !build) throw new Error(`${name} is not a side of a private comparison${kind === "retrieval" ? ", in which no model runs: write @build+stage=build" : ""}.`);
  if (kind === "manager" && !model) throw new Error(`${name} names no model: write model@build+stage=build.`);
  const read = parts.map((part) => ({ part: part.slice(0, part.indexOf("=")), build: part.slice(part.indexOf("=") + 1) }));
  if (read.some(({ build }) => !build)) throw new Error(`${name} names a part without a build.`);
  return { name, ...model ? { model } : {}, times: Number(times), build: build || own, parts: read };
}

/** An invented state and question, on which a side shows that it runs. */
const invented: ReplayInputs = {
  at: "2026-01-02T00:00:00.000Z", botId: null,
  state: {
    projects: [{ id: "lamp", name: "Lamp", createdAt: "2026-01-01T00:00:00.000Z", page: { version: 1, text: "A lamp." } }],
    memories: [{ id: "shade", botId: null, projectId: "lamp", key: "shade", appliesTo: "", createdAt: "2026-01-01T00:00:00.000Z",
      versions: [{ versionId: "green", content: "The shade is green.", origin: "stated", statedAt: "2026-01-01T00:00:00.000Z", savedAt: "2026-01-01T00:00:00.000Z" }] }],
    forgotten: [], gaps: [],
  },
  questions: [{ check: "shade", text: "Which colour is the shade?", projectId: "lamp", lookups: [{ tool: "memory_search", input: { query: "shade" }, projectId: "lamp" }] }],
};

/** The same said again, with a question after it. */
const inventedAgain: ManagerInputs = {
  at: invented.at, state: invented.state, effort: null, bots: [], events: [{ messageId: "said", chatId: "chat", after: 0, chosen: "lamp", begins: 0 }],
  chats: [{ id: "chat", botId: null, messages: [{ id: "said", role: "user", text: "The lamp is for the hall.", createdAt: invented.at }], runs: [] }],
  questions: [{ check: "shade", text: invented.questions[0].text, projectId: "lamp", botId: null, after: 60_000 }],
};

/** A made-up provider for that, with which a side shows that its agent runs. */
const noted: Answers = { provider: "deepseek", model: "deepseek-flash", async send({ path, body }) {
  const answer = await scripted(({ check }) => check ? '{"memories":[]}' : "Noted.").send("deepseek", path, { method: "POST", body: new TextEncoder().encode(body) });
  return { status: answer.status, type: answer.headers.get("content-type")!, body: await answer.text() };
} };

/**
 * Ends a program with the processes that it started itself. `bwrap` starts one,
 * with which the whole side ends. By itself that one ends with `bwrap` only
 * once it has asked for this, so an early stop would leave the side running.
 */
function stop(child: ChildProcess) {
  // One that is held starts nothing more, and what it started keeps its number. False when it has ended.
  if (!child.kill("SIGSTOP")) return;
  const about = `/proc/${child.pid}`;
  try {
    while (!/\) [TtZX] [^)]*$/.test(readFileSync(`${about}/stat`, "utf8")));
    for (const pid of readFileSync(`${about}/task/${child.pid}/children`, "utf8").split(" ").filter(Boolean)) process.kill(Number(pid), "SIGKILL");
  } finally {
    child.kill("SIGKILL");
  }
}

/** The files that run beside a side's own source. */
const runner = ["replay.ts", "agent.ts", "replay-host.ts", "again.ts", "schedule.ts"];

/** The sides of a comparison, with all that they have running and on disk. */
export class Sides {
  /** Gives the source of a release that Relay kept. */
  private release: (id: string) => Promise<Source | undefined>;
  private folders: string[] = [];
  private children = new Set<ChildProcess>();
  closed = false;

  private kind: Kind;

  constructor(release: (id: string) => Promise<Source | undefined>, kind: Kind = "retrieval") {
    this.release = release;
    this.kind = kind;
  }

  /** Stops what runs and removes the copies of the sources. */
  close() {
    this.closed = true;
    for (const child of this.children) stop(child);
    for (const folder of this.folders) rmSync(folder, { recursive: true, force: true });
  }

  /** Throws `Unavailable` when it cannot take part. `agent`: a real model is to answer it. */
  async ready({ name, build, parts }: Pick<SideName, "name" | "build" | "parts">, agent = false): Promise<ReadySide> {
    let files = await this.source(build);
    for (const { part, build } of parts.toSorted((a, b) => Number(b.part === "memory") - Number(a.part === "memory"))) {
      const from = await this.source(build);
      if (part === "memory") {
        // With the word search that it uses, which `rest` counts as part of it.
        const isMemory = (path: string) => path.startsWith("server/memory/") || path === "server/word-search.ts";
        files = Object.fromEntries([...Object.entries(files).filter(([path]) => !isMemory(path)), ...Object.entries(from).filter(([path]) => isMemory(path))]);
        continue;
      }
      const path = `server/memory/stages/${part}.ts`, [into, other] = [(await this.tried(files)).memory, (await this.tried(from)).memory].map(({ stages }) => stages[part]);
      if (!into || !other || !files[path] || !from[path]) throw new Unavailable(`there is no stage "${part}", or a build is older than the stages of memory.`);
      if (into.contract !== other.contract) throw new Unavailable(`the stage "${part}" has another contract there.`);
      files = { ...files, [path]: from[path] };
    }
    const side = { name, ...await this.tried(files) };
    if (agent) await side.sayAgain(inventedAgain, noted).catch((error) => { throw error instanceof Unavailable ? error : new Unavailable("its agent does not run where it is cut off from the network."); });
    return side;
  }

  private async source(build: string): Promise<Source> {
    if (existsSync(join(resolve(build), "server"))) {
      try { return sourceIn(resolve(build)); }
      catch { throw new Unavailable("its folder is no whole source of Relay."); }
    }
    if (!/^[0-9a-f]{8,64}$/.test(build)) throw new Unavailable("its folder is no source of Relay.");
    const files = await this.release(build);
    if (!files) throw new Unavailable("Relay has not kept the source of this release.");
    return files;
  }

  /** The packages of a lockfile: this checkout's when it has the same one, else those in a private cache, into which they are installed once. */
  private async packages(files: Source): Promise<string> {
    const lock = hash(files["package-lock.json"]);
    if (lock === hash(readFileSync(join(own, "package-lock.json"), "utf8"))) return realpathSync(join(own, "node_modules"));
    const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "relay", "modules"), kept = join(cache, lock);
    if (!existsSync(kept)) {
      mkdirSync(cache, { recursive: true, mode: 0o700 });
      // Named by its lockfile only when it is whole, so that one that was cut off is never used.
      const part = mkdtempSync(join(cache, "part-"));
      this.folders.push(part);
      try {
        for (const name of ["package.json", "package-lock.json"]) writeFileSync(join(part, name), files[name]);
        const npm = spawn("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: part, stdio: "ignore", timeout: 10 * 60_000 });
        this.children.add(npm);
        const [code] = await once(npm, "exit").finally(() => this.children.delete(npm));
        if (code !== 0) throw new Error("npm failed.");
        // The one package whose script a side needs: it puts the agent's program in its place.
        const agent = spawn("npm", ["rebuild", "@opencode/cli"], { cwd: part, stdio: "ignore", timeout: 60_000 });
        this.children.add(agent);
        await once(agent, "exit").finally(() => this.children.delete(agent));
        renameSync(part, kept);
      } catch {
        if (!existsSync(kept)) throw new Unavailable("its packages could not be installed.");
      } finally {
        rmSync(part, { recursive: true, force: true });
      }
    }
    return realpathSync(join(kept, "node_modules"));
  }

  /** Puts a source on disk with its packages, and tries it. */
  private async tried(files: Source): Promise<Omit<ReadySide, "name">> {
    if (!files["server/memory/index.ts"]) throw new Unavailable("it is older than the interface of memory.");
    const base = realpathSync(tmpdir());
    if (inCheckout(base)) throw new Unavailable("the folder for temporary files lies in a Git checkout.");
    const modules = await this.packages(files), folder = mkdtempSync(join(base, "relay-side-"));
    this.folders.push(folder);
    for (const [path, text] of Object.entries({ ...files, ...Object.fromEntries(runner.map((name) => [name, readFileSync(new URL(name, import.meta.url), "utf8")])) })) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
    writeFileSync(join(folder, "passwd"), `side:x:${process.getuid!()}:${process.getgid!()}::/work:/bin/sh\n`);
    symlinkSync(modules, join(folder, "node_modules"));
    const lookUp = (inputs: ReplayInputs) => this.replay<{ answers: ReplayAnswer[] }>({ folder, modules }, { retrieval: inputs });
    const sayAgain: ReadySide["sayAgain"] = (inputs, model) => this.replay<ManagerResult>({ folder, modules }, { manager: inputs }, model);
    const { memory, answers } = await (this.kind === "retrieval" ? lookUp(invented) : this.replay<ManagerResult>({ folder, modules }, { manager: inventedAgain }, async ({ check }) => ({ ms: 0, text: check ? '{"memories":[]}' : "Noted." }))).catch((error) => {
      throw error instanceof Unavailable ? error : new Unavailable("it does not run on an invented question. It may be older than the interface of memory.");
    });
    if (!memory.rest) throw new Unavailable("it is older than the interface of memory.");
    if (!answers?.[0]?.given?.some((value) => "versionId" in value && value.versionId === "green"))
      throw new Unavailable("it does not give the one memory there is to an invented question.");
    return { memory, lookUp, sayAgain };
  }

  /**
   * One run, in a process of its own: `unshare` gives it no network, or with a
   * real model one that reaches only itself, where its agent and it talk, and
   * `bwrap` a file system with only the side's files, its packages and the
   * computer's programs, all read-only, and an empty `/work` of 64 MB in
   * memory, or 256 MB with an agent, which goes with the process, so that nothing of a case reaches the
   * disk. Node's own permissions would not do, since `node:sqlite` opens files
   * past them. It ends when the command does.
   */
  private async replay<R>({ folder, modules }: { folder: string; modules: string }, inputs: { retrieval: ReplayInputs } | { manager: ManagerInputs }, answers?: Answers): Promise<R & { memory: ManagerDescription }> {
    if (this.closed) throw new Error("Stopped.");
    const model = typeof answers === "function" ? answers : undefined, real = typeof answers === "object" ? answers : undefined;
    const work = "/work", alone = ["--unshare-user", "--unshare-pid", "--unshare-ipc", "--die-with-parent", "--new-session"];
    const [program, ...options] = real
      // An agent looks for its user, its processes and a place for passing files. It finds those of the side alone.
      ? ["bwrap", ...alone, "--unshare-net", "--size", `${256 * 1024 * 1024}`, "--tmpfs", work, "--proc", "/proc", "--dev", "/dev", "--symlink", "work", "/tmp", "--ro-bind", join(folder, "passwd"), "/etc/passwd"]
      : ["unshare", "--user", "--map-current-user", "--net", "bwrap", ...alone, "--size", `${64 * 1024 * 1024}`, "--tmpfs", work];
    const child = spawn(program, [...options,
      ...["/bin", "/lib", "/lib64"].flatMap((path) => existsSync(path) ? ["--symlink", `usr${path}`, path] : []),
      ...["/usr", process.execPath, folder, modules].flatMap((path) => ["--ro-bind", path, path]), "--remount-ro", "/", "--chdir", work,
      process.execPath, join(folder, "replay.ts"), ...real ? ["agent"] : []],
    // What stands on a day is told by the days of this computer.
    { env: { PATH: process.env.PATH, TMPDIR: work, HOME: work, TZ: Intl.DateTimeFormat().resolvedOptions().timeZone }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    this.children.add(child);
    const late = setTimeout(() => stop(child), real ? 15 * 60_000 : 60_000);
    try {
      return await new Promise((done, fail) => {
        let ready = false;
        const together = "this computer cannot cut it off from the network and other files, for which it needs unshare and bwrap (bubblewrap) on Linux.";
        child.on("message", (sent: Sent) => {
          if (typeof sent !== "object" || !sent) fail(new Error("The side sent something else."));
          else if ("cutOff" in sent) {
            if (!sent.cutOff) return fail(new Unavailable(together));
            ready = true;
            child.send(real ? { ...inputs, real: { provider: real.provider, model: real.model } } : inputs, () => {});
          } else if ("failed" in sent) fail(new Error("The side failed."));
          else if ("step" in sent) {
            if (!model) return fail(new Error("The side sent something else."));
            model(sent.step).then((does) => { if (child.connected) child.send({ does, of: sent.of } satisfies Given, () => {}); }, () => fail(new Error("The model failed.")));
          } else if ("request" in sent) {
            if (!real) return fail(new Error("The side sent something else."));
            real.send(sent.request).then((answer) => { if (child.connected) child.send({ answer, of: sent.of } satisfies Given, () => {}); }, () => fail(new Error("The model failed.")));
          } else done(sent as unknown as R & { memory: ManagerDescription });
        });
        const ended = () => fail(ready ? new Error("The side stopped.") : new Unavailable(together));
        // Its "exit" can come before its last message has been read.
        child.on("error", ended).on("close", ended);
      });
    } finally {
      clearTimeout(late);
      stop(child);
      this.children.delete(child);
    }
  }
}
