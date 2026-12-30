import { createHash } from "node:crypto";
import { liveProviders, providerNames, supportsImageInput } from "../../shared/provider.ts";
import { MemoryError } from "../memory/index.ts";
import type { LiveProvider, PaidModels, Sending } from "./host.ts";
import { mayLeave } from "./outgoing.ts";
import type { AppOperation, ChatPlace, ChatPlan, Outcome, Place, Plan, PlaceState } from "./study.ts";

// Whether a planned run may send, what of it the user is asked, and the only way
// to a model. A permission is the user's own act on the study's page, for one planned
// run and with a limit in dollars. It is a file in the run's folder, so that it
// outlives the command.

/** The longest answer that a study lets a model give, in tokens. What a model reasons counts too. As long as the agent is told for a chat with the same provider. */
export const longestAnswer = (provider: LiveProvider) => liveProviders[provider].limit.output;
/** The effort that a run records. A model is told none, so it has Relay's own. */
export const effort = "default";

/** The models that a study can ask. */
export interface StudyModels {
  paid: PaidModels;
  /** Scripted ones by name, which cost nothing and to which nothing leaves this computer. */
  free: Record<string, { provider: LiveProvider; connection: Sending }>;
}

/** For the whole run, with each byte counted as a token: what is sent alone, and with the longest answers. */
export interface Exact { inputUsd: number; atMostUsd: number }
/** A guess, and on what it rests. */
export interface Rough { usd: number; assumes: string }

/** What a planned run would send, as the user is asked. Holds no text of a question. */
export interface Asking<Estimate = Exact> {
  run: string;
  /** Names all of this and all that the run sends. An Allow must name it, and holds while it stays the same. */
  stamp: string;
  parts: Array<{ company: string; model: string; places: number; pictures: boolean }>;
  sends: string[];
  /** All that the agent can ask the app under test for, in the app's words. Only of a run in which it can. */
  reads?: AppOperation[];
  estimate: Estimate;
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

/** The way to a model for one place. */
export interface Way {
  /**
   * Checks the permission, what the place holds and the form of the request, notes
   * with the place the most that it can cost before it goes, and then what it did
   * cost. Undefined when nothing was sent, or when no answer came; its answer is whole.
   */
  send(...request: Parameters<Sending["send"]>): Promise<Response | undefined>;
  /** Of a chat, whose every request goes this way: how it ends when a request has brought no answer, after which it gets no other. "failed" is the provider's own failure. */
  ended(): Extract<PlaceState, "broken off" | "failed"> | undefined;
}

export interface StudyPermission<Estimate = Exact> {
  /** Refuses a run that cannot go on. */
  asking(models: StudyModels): Asking<Estimate>;
  /** The user's own act. Only the page calls this. Refuses another stamp, and a limit that is not above what is spent. */
  allow(models: StudyModels, given: { stamp: string; maxUsd: number }): void;
  /** Requests under way still end, since they are paid for. */
  stop(): void;
  permission(models: StudyModels): RunPermission;
  /** Every permission of this run, the first one first. */
  permissions(): Given[];
  /**
   * The only way to a model: for one request of a paired answer, or for all of one
   * chat in the process that began it. A place counts as never asked when it was
   * turned away for the whole account before it had any answer.
   */
  connect(models: StudyModels, place: string): Way;
  /** Why asking on is of no use now, in fixed sentences: a provider was not reached, or it turned a request away for the whole account. */
  halted(): string | undefined;
}

/** What it needs of the run, and where it is kept. */
interface Kept<Estimate> {
  plan: Plan | ChatPlan;
  /** What each request holds, in the words that the user is asked with. */
  sends: string[];
  reads?: AppOperation[];
  /** What these places can cost, which may not change while the run is as it was planned. */
  estimate(models: StudyModels, paid: Array<Place | ChatPlace>): Estimate;
  /** Why the run cannot go on, whoever allows it. */
  obstacle(): string | undefined;
  outcomes(): Map<string, Outcome>;
  underWay: ReadonlySet<string>;
  /** Notes with a place that a request goes now, or what is known of it since. Null: it counts as never asked. */
  note(place: string, known: Pick<Outcome, "usd" | "tokens" | "ms"> | null): void;
  load<T>(name: string): T | undefined;
  once(name: string, data: unknown): void;
}

const refuse = (message: string): never => { throw new MemoryError("conflict", message); };
/** What a provider reads. The rest is about the connection and the agent's own records, and stays here. */
const read = ["content-type", "accept", "anthropic-version", "anthropic-beta"];
/**
 * What a provider answers when it takes no request of this account, whatever it
 * asks. No answer was given and nothing is charged. OpenAI and Claude also say
 * 429 for a used-up balance or spending limit. OpenAI says it as well for one
 * request that alone is over the limit per minute, and nothing tells that apart.
 * Looked up on 2026-12-30: https://api-docs.deepseek.com/quick_start/error_codes,
 * https://platform.claude.com/docs/en/api/errors,
 * https://developers.openai.com/api/docs/guides/error-codes and .../rate-limits
 */
const turnedAway: Record<number, string> = {
  401: "the key or the access was refused",
  402: "the account has no balance",
  403: "the key or the access was refused",
  429: "too many requests, or a spending limit or the balance is used up",
};
/** What the agent adds to a prompt, in bytes, and some more. */
const around = 2000;

/** What these prompts can cost, each asked once. */
export function exactly(models: StudyModels, asked: Array<{ model: string; prompt: string; pictures: Buffer[] }>): Exact {
  const costs = asked.map(({ model, prompt, pictures }) => models.paid.atMost(model, Buffer.byteLength(JSON.stringify(prompt)) + around, pictures.length, longestAnswer(models.paid.providerOf(model)!)));
  return { inputUsd: costs.reduce((sum, { input }) => sum + input, 0), atMostUsd: costs.reduce((sum, { all }) => sum + all, 0) };
}

/** A chat before any was measured: its requests, and the tokens in and out of each. */
const usualChat = { requests: 6, input: 15_000, output: 800 };

/** What one chat for each of `asked` may cost, by what whole chats with the same model did cost `before`. */
export function roughly(models: StudyModels, asked: string[], before: Array<Outcome & { model: string }>): Rough {
  const measured = new Map([...new Set(asked)].flatMap((model) => {
    const own = before.filter((one) => one.model === model && one.state === "answered");
    return own.length ? [[model, own.reduce((sum, { usd }) => sum + usd, 0) / own.length] as const] : [];
  }));
  const guessed = asked.some((model) => !measured.has(model)) ? `${measured.size ? "For the other models: " : ""}${usualChat.requests} requests in each chat, each with ${usualChat.input.toLocaleString("en-GB")} tokens in and ${usualChat.output} out, at the dearest price of its model, and nothing cheaper because it was sent before.` : "";
  return {
    usd: asked.reduce((sum, model) => sum + (measured.get(model) ?? usualChat.requests * models.paid.atMost(model, usualChat.input, 0, usualChat.output).all), 0),
    assumes: [measured.size ? `What a chat with ${[...measured.keys()].join(" and ")} did cost on average in the earlier runs of this study. DeepSeek costs up to twice as much in its peak hours.` : "", guessed].filter(Boolean).join(" "),
  };
}

export function permissionFor<Estimate>({ plan, sends, reads, estimate, obstacle, outcomes, underWay, note, load, once }: Kept<Estimate>): StudyPermission<Estimate> {
  const chats = plan.kind === "chats", places: Array<Place | ChatPlace> = plan.places;
  const paid = places.filter(({ model, content }) => content !== null && !plan.models[model].free);
  let purse: { of: number; budget: ReturnType<PaidModels["budget"]> } | undefined;
  const halted = new Set<string>();

  const spent = () => [...outcomes().values()].reduce((sum, { usd }) => sum + usd, 0);
  type Written = Omit<Given, "ended"> & { stamp: string; shown: Omit<Asking<Estimate>, "stamp" | "spentUsd"> };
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

  function shownNow(models: StudyModels): Asking<Estimate> {
    const shown = {
      run: plan.id,
      parts: Object.keys(plan.models).filter((model) => paid.some((place) => place.model === model)).map((model) => {
        const { provider } = plan.models[model];
        return { company: providerNames[provider], model, places: paid.filter((place) => place.model === model).length, pictures: supportsImageInput(provider, model) };
      }),
      sends, reads, estimate: estimate(models, paid),
    };
    return { ...shown, stamp: createHash("sha256").update(JSON.stringify([plan, shown])).digest("hex"), spentUsd: spent() };
  }

  function asking(models: StudyModels): Asking<Estimate> {
    const why = obstacle();
    return why ? refuse(why) : shownNow(models);
  }

  function permission(models: StudyModels): RunPermission {
    const spentUsd = spent(), given = all(), last = given.at(-1);
    if (!paid.length) return { state: "none needed", spentUsd };
    const known = outcomes(), ended = (why: EndedBy): RunPermission => ({ state: "ended", why, maxUsd: last?.maxUsd, spentUsd });
    // The last chat still asks.
    if (places.every(({ id }) => known.get(id)!.state !== "not run" && !(chats && underWay.has(id)))) return ended("over");
    if (last?.ended) return ended(last.ended.why);
    if (last && (obstacle() || shownNow(models).stamp !== last.stamp)) return ended("changed");
    return last ? { state: "given", maxUsd: last.maxUsd, spentUsd } : { state: "waiting", spentUsd };
  }

  /** What is left of the limit, for all requests of this process together. */
  function budget(models: StudyModels) {
    const given = all();
    if (purse?.of !== given.length) purse = { of: given.length, budget: models.paid.budget(given.at(-1)!.maxUsd - spent()) };
    return purse.budget;
  }

  return {
    asking, permission,
    permissions: () => all().map(({ at, maxUsd, ended }) => ({ at, maxUsd, ...ended ? { ended } : {} })),
    halted: () => [...halted].join(" ") || undefined,
    allow(models, { stamp, maxUsd }) {
      const { state, why } = permission(models), { stamp: now, spentUsd, ...shown } = asking(models);
      if (state === "none needed" || state === "given" || why === "over") refuse(state === "given" ? "This run is allowed already." : "This run needs no permission.");
      if (stamp !== now) refuse("What this run sends has changed since this page was loaded. Look at it again.");
      if (!Number.isFinite(maxUsd) || maxUsd <= spentUsd) refuse(`The limit must be more than the $${spentUsd.toFixed(4)} that this run has spent.`);
      once(`permissions/${all().length + 1}.json`, { at: new Date().toISOString(), stamp: now, maxUsd, shown } satisfies Written);
    },
    stop: () => end("stopped"),
    connect(models, id) {
      const place = places.find((one) => one.id === id)!, { provider, free } = plan.models[place.model];
      /** What each request that left did cost, or can have cost at most. */
      const costs: number[] = [], tokens = { input: 0, output: 0 };
      let began = 0, over: ReturnType<Way["ended"]>;
      const open = () => costs.length ? chats && !over && underWay.has(id) : outcomes().get(id)!.state === "not run";
      async function send(...[, path, { headers, body, signal }]: Parameters<Way["send"]>): Promise<Response | undefined> {
        // The agent asks again by itself after a failure. Here nothing is asked twice.
        if (!open() || (free ? obstacle() : permission(models).state !== "given")) return undefined;
        const sent = { path, headers: Object.fromEntries(Object.entries(headers).filter(([name]) => read.includes(name))), body: Buffer.from(body).toString() };
        if (!mayLeave(provider, place.model, sent, { pictures: true })) {
          end("unlisted");
          return undefined;
        }
        let left = false, nth = 0;
        const noted = (usd: number) => { costs[nth] = usd; return { usd: costs.reduce((sum, one) => sum + one, 0) }; };
        const leaving = (usd: number) => { left = true; nth = costs.length; began ||= performance.now(); note(id, noted(usd)); };
        const own = free ? { connection: models.free[place.model].connection, spent: () => 0, used: () => undefined, refused: () => undefined } : budget(models).connect(leaving, longestAnswer(provider));
        if (free) leaving(0);
        const answer = await own.connection.send(provider, path, { method: "POST", headers: sent.headers, body, signal }), text = await answer.text();
        const used = own.used();
        for (const way of ["input", "output"] as const) tokens[way] += used?.[way] ?? 0;
        if (left) note(id, { ...noted(own.spent()), ...tokens.input ? { tokens } : {}, ms: Math.round(performance.now() - began) });
        if (answer.ok) return new Response(text, { headers: { "content-type": answer.headers.get("content-type") ?? "application/json" } });
        // An error in plain text can still be the provider's, unless it says that nothing went out.
        const refused = own.refused(), away = refused && !refused.sent ? undefined : turnedAway[answer.status];
        if (!left) {
          if (budget(models).stopped(provider)?.limit) end("limit");
        } else if (refused || away) {
          halted.add(away ? `${providerNames[provider]} answered with ${answer.status}: ${away}.` : "Relay could not reach a provider: its key, the key service or the network.");
          // Of a chat that has had an answer, what was said and paid stays.
          if (costs.length === 1 && (away || !refused!.sent)) note(id, null);
        }
        over = left && !refused && !away ? "failed" : "broken off";
        return undefined;
      }
      return { ended: () => over, async send(...request) {
        try {
          const answer = await send(...request);
          if (!answer) over ??= "broken off";
          return answer;
        } catch (error) {
          over ??= "failed";
          throw error;
        }
      } };
    },
  };
}
