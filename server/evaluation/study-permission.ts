import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { liveProviders, providerNames, supportsImageInput } from "../../shared/provider.ts";
import { MemoryError } from "../memory/index.ts";
import type { LiveProvider, PaidModels, Sending } from "./host.ts";
import { mayLeave } from "./outgoing.ts";
import type { Evidence, Outcome, Plan, StudyQuestion } from "./study.ts";

// What a study sends to a model, what the user is told of it, and the only way
// there. A permission is the user's own act on the study's page, for one planned
// run and with a limit in dollars. It is a file in the run's folder, so that it
// outlives the command. What is new in the prompt needs its place in `sends`.

/** Where an answer is cut, in tokens. What a model reasons counts too. As long as in a chat, where the agent sets it. */
export const longestAnswer = liveProviders.deepseek.limit.output;
/** The effort that a run records. A model is told none, so it has Relay's own. */
export const effort = "default";

const instructions = `Answer the question at the end for someone who will act on the answer.
- Use the sources where they help. They can be incomplete, doubtful or beside the point.
- Show in short how you calculated what you had to calculate.
- State the conditions under which a value holds.
- Mark each statement that you take from a source with the number of that source in your list, such as [1].
- When neither the sources nor what you know for certain settle the question, say that you cannot tell. Do not guess.
- End with a part that starts with the line "Sources:" and gives for each number the title and the page as the source names them. Write "Sources: none" when you used none.`;

/** All that a model gets with a question. It is the same but for the sources, and does not say who chose them. */
export function promptOf({ text }: Pick<StudyQuestion, "text">, evidence?: Evidence<unknown>): string {
  const { length } = evidence?.pictures ?? [];
  return `${instructions}\n\n<sources>\n${evidence ? JSON.stringify(evidence.data) : "There are none."}${length ? `\n${length === 1 ? "The attached picture belongs" : `The ${length} attached pictures belong`} to them.` : ""}\n</sources>\n\n<question>\n${text}\n</question>`;
}

/** What each request holds, in the words that the user is asked with. */
const sends = (app: string) => [
  "Answer A: your question, without any source.",
  `Answer B: your question, with the passages and pictures that ${app} returned for it, as they were captured.`,
  "Answer C: your question, with the verified passages and pictures that you confirmed.",
  "With each: the same instructions on how to answer, and what the agent program adds by itself, which is the model's name, the date, the kind of computer and the path of an empty folder.",
  "Not sent: what a right answer says, where it stands, your grades, the names A, B and C, and anything of your chats and memories.",
];

/** The state of Relay's code that a permission names. */
export interface Code { trees: string; uncommitted: boolean }

/** The code of this checkout, by the ids that Git has for all that a run uses of it. */
export function codeHere(): Code {
  const paths = ["server", "shared", "package-lock.json"];
  const git = (...args: string[]) => execFileSync("git", ["--no-optional-locks", "-C", import.meta.dirname, ...args], { encoding: "utf8" }).trim();
  return { trees: git("rev-parse", ...paths.map((path) => `HEAD:${path}`)).split("\n").join(" "), uncommitted: git("status", "--porcelain", "--", ...paths.map((path) => `:/${path}`)) !== "" };
}

const uncommitted = "server/, shared/ or package-lock.json has changes that are not committed, so no permission could name what runs. Commit them or undo them first.";
/** Refuses a paid run on code that has no name. */
export function committed(code: Code) {
  if (code.uncommitted) refuse(uncommitted);
}

/** The models that a study can ask. */
export interface StudyModels {
  paid: PaidModels;
  /** Scripted ones by name, which cost nothing and to which nothing leaves this computer. */
  free: Record<string, { provider: LiveProvider; connection: Sending }>;
}

/** What a planned run would send, as the user is asked. Holds no text of a question. */
export interface Asking {
  run: string;
  /** Names all of this and all that the run sends. An Allow must name it, and holds while it stays the same. */
  stamp: string;
  parts: Array<{ company: string; model: string; places: number; pictures: boolean }>;
  sends: string[];
  /** For the whole run, with each byte counted as a token: what is sent alone, and with the longest answers. */
  estimate: { inputUsd: number; atMostUsd: number };
  spentUsd: number;
}

/** Why a permission holds no more. "limit": the next request did not fit under it. "stopped": by the user. "unlisted": a request was not on the list of what may leave. "changed": the run is no longer what was allowed. "over": every place has a state. */
export type EndedBy = "limit" | "stopped" | "unlisted" | "changed" | "over";

export interface Given { at: string; maxUsd: number; ended?: { at: string; why: EndedBy } }

export interface RunPermission {
  /** Only "waiting", and "ended" by a limit, a stop, an unlisted request or a change, can be allowed. */
  state: "none needed" | "waiting" | "given" | "ended";
  why?: EndedBy;
  maxUsd?: number;
  spentUsd: number;
}

export interface StudyPermission {
  /** Refuses a run that cannot go on. */
  asking(models: StudyModels): Asking;
  /** The user's own act. Only the page calls this. Refuses another stamp, and a limit that is not above what is spent. */
  allow(models: StudyModels, given: { stamp: string; maxUsd: number }): void;
  /** Requests under way still end, since they are paid for. */
  stop(): void;
  permission(models: StudyModels): RunPermission;
  /** Every permission of this run, the first one first. */
  permissions(): Given[];
  /** Why the run cannot go on, whoever allows it. */
  obstacle(): string | undefined;
  /**
   * The only way to a model, for one request of one place. Checks the permission,
   * what the place holds and the form of the request, notes with the place the
   * most that it can cost before it goes, and then what it did cost. Undefined
   * when nothing was sent, or when no answer came; its answer is whole.
   */
  connect(models: StudyModels, place: string): { send(...request: Parameters<Sending["send"]>): Promise<Response | undefined> };
  /** The connection itself said that it does not reach the provider, so that asking on is of no use now. */
  unreachable(): boolean;
}

/** What it needs of the run, and where it is kept. */
interface Kept {
  plan: Plan;
  app: string;
  /** What has changed since the run was planned, in words. */
  changed(code: Code | undefined): string | undefined;
  /** What the model gets, by place. */
  prompts(): Map<string, { prompt: string; pictures: Buffer[] } | null>;
  outcomes(): Map<string, Outcome>;
  /** Notes with a place that its request goes now, or what is known of it since. Null: it never went. */
  note(place: string, known: Pick<Outcome, "usd" | "tokens" | "ms"> | null): void;
  load<T>(name: string): T | undefined;
  once(name: string, data: unknown): void;
}

const refuse = (message: string): never => { throw new MemoryError("conflict", message); };
/** What a provider reads. The rest is about the connection and the agent's own records, and stays here. */
const read = ["content-type", "accept", "anthropic-version", "anthropic-beta"];
/** What the agent adds to a prompt, in bytes, and some more. */
const around = 2000;

export function permissionFor({ plan, app, changed, prompts, outcomes, note, load, once }: Kept, code: () => Code): StudyPermission {
  const paid = plan.places.filter(({ model, content }) => content !== null && !plan.models[model].free);
  let purse: { of: number; budget: ReturnType<PaidModels["budget"]> } | undefined, unreachable = false;

  const spent = () => [...outcomes().values()].reduce((sum, { usd }) => sum + usd, 0);
  type Written = Omit<Given, "ended"> & { stamp: string; shown: Omit<Asking, "stamp" | "spentUsd"> };
  function all() {
    const given: Array<Written & Given> = [];
    for (let n = 1; ; n++) {
      const one = load<Written>(`permissions/${n}.json`);
      if (!one) return given;
      given.push({ ...one, ended: load<Given["ended"]>(`permissions/${n}-ended.json`) });
    }
  }
  function end(why: EndedBy) {
    const given = all();
    if (given.length && !given.at(-1)!.ended) once(`permissions/${given.length}-ended.json`, { at: new Date().toISOString(), why });
  }

  function obstacle(): string | undefined {
    const now = paid.length ? code() : undefined, what = changed(now);
    if (what) return `Run ${plan.id} cannot go on, because ${what} changed since it was planned. Plan a new run by naming the models.`;
    return now?.uncommitted ? uncommitted : undefined;
  }

  function shownNow(models: StudyModels): Asking {
    const all = prompts(), costs = paid.map((place) => {
      const { prompt: text, pictures } = all.get(place.id)!;
      return models.paid.atMost(place.model, Buffer.byteLength(JSON.stringify(text)) + around, pictures.length, longestAnswer);
    });
    const shown = {
      run: plan.id,
      parts: Object.keys(plan.models).filter((model) => paid.some((place) => place.model === model)).map((model) => {
        const { provider } = plan.models[model];
        return { company: providerNames[provider], model, places: paid.filter((place) => place.model === model).length, pictures: supportsImageInput(provider) };
      }),
      sends: sends(app),
      estimate: { inputUsd: costs.reduce((sum, { input }) => sum + input, 0), atMostUsd: costs.reduce((sum, { all }) => sum + all, 0) },
    };
    return { ...shown, stamp: createHash("sha256").update(JSON.stringify([plan, shown])).digest("hex"), spentUsd: spent() };
  }

  function asking(models: StudyModels): Asking {
    const why = obstacle();
    return why ? refuse(why) : shownNow(models);
  }

  function permission(models: StudyModels): RunPermission {
    const spentUsd = spent(), given = all(), last = given.at(-1);
    if (!paid.length) return { state: "none needed", spentUsd };
    const known = outcomes(), ended = (why: EndedBy): RunPermission => ({ state: "ended", why, maxUsd: last?.maxUsd, spentUsd });
    if (plan.places.every(({ id }) => known.get(id)!.state !== "not run")) return ended("over");
    if (last?.ended) return ended(last.ended.why);
    if (last && (obstacle() || shownNow(models).stamp !== last.stamp)) return ended("changed");
    return last ? { state: "given", maxUsd: last.maxUsd, spentUsd } : { state: "waiting", spentUsd };
  }

  /** What is left of the limit, for all requests of this process together. */
  function budget(models: StudyModels) {
    const given = all();
    if (purse?.of !== given.length) purse = { of: given.length, budget: models.paid.budget(given.at(-1)!.maxUsd - spent(), longestAnswer) };
    return purse.budget;
  }

  return {
    asking, permission, obstacle,
    permissions: () => all().map(({ at, maxUsd, ended }) => ({ at, maxUsd, ...ended ? { ended } : {} })),
    unreachable: () => unreachable,
    allow(models, { stamp, maxUsd }) {
      const { state, why } = permission(models), { stamp: now, spentUsd, ...shown } = asking(models);
      if (state === "none needed" || state === "given" || why === "over") refuse(state === "given" ? "This run is allowed already." : "This run needs no permission.");
      if (stamp !== now) refuse("What this run sends has changed since this page was loaded. Look at it again.");
      if (!Number.isFinite(maxUsd) || maxUsd <= spentUsd) refuse(`The limit must be more than the $${spentUsd.toFixed(4)} that this run has spent.`);
      once(`permissions/${all().length + 1}.json`, { at: new Date().toISOString(), stamp: now, maxUsd, shown } satisfies Written);
    },
    stop: () => end("stopped"),
    connect(models, id) {
      const place = plan.places.find((one) => one.id === id)!, { provider, free } = plan.models[place.model];
      let left = false;
      return { async send(_provider, path, { headers, body, signal }) {
        // The agent asks again by itself after a failure. Here nothing is asked twice.
        if (left || outcomes().get(id)!.state !== "not run" || (free ? obstacle() : permission(models).state !== "given")) return undefined;
        const sent = { path, headers: Object.fromEntries(Object.entries(headers).filter(([name]) => read.includes(name))), body: Buffer.from(body).toString() };
        if (!mayLeave(provider, place.model, sent, { pictures: true })) {
          end("unlisted");
          return undefined;
        }
        const began = performance.now(), leaving = (usd: number) => { left = true; note(id, { usd }); };
        const own = free ? { connection: models.free[place.model].connection, spent: () => 0, used: () => undefined } : budget(models).connect(leaving);
        if (free) leaving(0);
        const answer = await own.connection.send(provider, path, { method: "POST", headers: sent.headers, body, signal }), text = await answer.text();
        if (left) note(id, { usd: own.spent(), tokens: own.used(), ms: Math.round(performance.now() - began) });
        if (answer.ok) return new Response(text, { headers: { "content-type": answer.headers.get("content-type") ?? "application/json" } });
        if (!free && budget(models).stopped(provider)?.limit) end("limit");
        // In plain text it is the connection that answers, and not the provider.
        else if (answer.headers.get("content-type")?.startsWith("text/plain")) {
          unreachable = true;
          if (!own.spent()) note(id, null);
        }
        return undefined;
      } };
    },
  };
}
