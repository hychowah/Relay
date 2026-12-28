import { providerNames } from "../../shared/provider.ts";
import type { EvaluationHost, LiveProvider, PaidModels } from "./host.ts";
import { type Outgoing, sends } from "./outgoing.ts";

/** Why a permission holds no more. "limit": the next request did not fit under it. "refused": Relay's connection does not reach the provider. "forgotten": something was forgotten. "restart": Relay was started again. "over": the comparison has ended. "unlisted": a side sent what is not on the list of what may leave. "idle": the command that ran the comparison is gone. */
export type Ended = "limit" | "refused" | "forgotten" | "restart" | "over" | "unlisted" | "idle";

/** What Relay keeps with a comparison about a real model, which holds no text of a case. */
export interface Paid {
  provider: LiveProvider;
  /** Once the user allowed it. `used`: how many cases it was used for. */
  allowed?: { at: string; cases: number; maxUsd: number; used: number; ended?: Ended };
  /** What each attempt has cost in US dollars, by its id. A request under way counts at the most that it can cost. */
  costs: Record<string, number>;
}

/** A real model in a comparison as a person sees it: what would leave this computer, or what did. */
export interface Permission {
  /** The name of the company that gets it. */
  provider: string;
  models: string[];
  /** How many cases would be sent. */
  cases: number;
  /** What of each case is sent, in the words to show. */
  sends: string[];
  /** "waiting": nothing was sent, and nothing is until the user allows it. */
  state: "waiting" | "given" | "ended";
  /** Why it ended. Null also when it ended before anyone allowed it. */
  ended: Ended | null;
  allowed: { at: string; cases: number; maxUsd: number; used: number } | null;
  spentUsd: number;
}

type Purse = ReturnType<PaidModels["budget"]>;
interface Live { purse: Purse; cases: Set<string>; attempts: Map<string, ReturnType<Purse["connect"]>> }

/** How long a comparison that was allowed goes on in which nothing is started, asked or finished. A side takes 15 minutes at most (`tools/memory-eval/sides.ts`), so then its command is gone. */
const quietFor = 20 * 60_000;

/**
 * The permissions that hold now. They are in memory alone, so that no restart
 * brings one back. `note` keeps with a comparison what a person must still
 * know after that. `abandoned` ends a comparison whose command is gone.
 */
export class Permissions {
  private live = new Map<string, Live>();
  /** Stops the wait for the next sign of a command. A comparison has one from its permission to its own end, also when the permission ends before that. */
  private quiet = new Map<string, AbortController>();
  private note: (comparisonId: string, change: (paid: Paid) => void) => void;
  private abandoned: (comparisonId: string) => void;
  private clock: EvaluationHost["clock"];

  constructor(note: Permissions["note"], abandoned: Permissions["abandoned"], clock: Permissions["clock"]) {
    this.note = note;
    this.abandoned = abandoned;
    this.clock = clock;
  }

  /** Something was started, asked or finished, or the permission given: its time without that begins anew. */
  stir(comparisonId: string) {
    const before = this.quiet.get(comparisonId), quiet = new AbortController();
    if (!before) return;
    before.abort();
    this.quiet.set(comparisonId, quiet);
    this.clock.after(quietFor, quiet.signal).then(() => this.abandoned(comparisonId), () => {});
  }

  give(comparisonId: string, purse: Purse, allowed: Paid["allowed"]) {
    this.live.set(comparisonId, { purse, cases: new Set(), attempts: new Map() });
    this.quiet.set(comparisonId, new AbortController());
    this.stir(comparisonId);
    this.note(comparisonId, (paid) => { paid.allowed = allowed; });
  }

  end(comparisonId: string, why: Ended) {
    if (this.live.delete(comparisonId)) this.note(comparisonId, ({ allowed }) => { allowed!.ended = why; });
  }

  /** The comparison itself ends. A permission that ended before that keeps its reason. */
  close(comparisonId: string, why: Ended) {
    this.end(comparisonId, why);
    this.quiet.get(comparisonId)?.abort();
    this.quiet.delete(comparisonId);
  }

  endAll(why: Ended) {
    for (const id of [...this.live.keys()]) this.end(id, why);
  }

  /** Whether the permission covers this case, which then counts as one that it was used for. */
  covers(comparisonId: string, caseId: string, { allowed }: Paid): boolean {
    const live = this.live.get(comparisonId);
    if (!live || !live.cases.has(caseId) && live.cases.size >= allowed!.cases) return false;
    live.cases.add(caseId);
    this.stir(comparisonId);
    this.note(comparisonId, ({ allowed }) => { allowed!.used = live.cases.size; });
    return true;
  }

  /** Sends one request of an attempt, or gives undefined where the permission has ended or ends with it. Its answer is whole, and a failure comes without the provider's words. */
  async send(comparisonId: string, attemptId: string, provider: LiveProvider, { path, headers, body }: Outgoing, signal: AbortSignal): Promise<{ status: number; type: string; body: string } | undefined> {
    const live = this.live.get(comparisonId);
    if (!live) return undefined;
    const own = live.attempts.get(attemptId) ?? live.purse.connect();
    live.attempts.set(attemptId, own);
    this.stir(comparisonId);
    const count = () => this.note(comparisonId, ({ costs }) => { costs[attemptId] = own.spent(); });
    try {
      const sending = own.connection.send(provider, path, { method: "POST", headers, body: new TextEncoder().encode(body), signal });
      // Held back before it goes, so that a stop on the way leaves it counted.
      count();
      const answer = await sending, text = await answer.text(), stopped = live.purse.stopped(provider);
      if (stopped) this.end(comparisonId, stopped.limit ? "limit" : "refused");
      if (!this.live.has(comparisonId)) return undefined;
      return answer.ok ? { status: answer.status, type: answer.headers.get("content-type") ?? "application/json", body: text }
        : { status: answer.status, type: "application/json", body: JSON.stringify({ type: "error", error: { type: "api_error", message: "The provider failed." } }) };
    } finally {
      count();
      this.stir(comparisonId);
    }
  }
}

/** A comparison's real model for a person. `over`: the comparison has ended. */
export function permissionOf({ provider, allowed, costs }: Paid, { models, cases, over }: { models: string[]; cases: number; over: boolean }): Permission {
  const { ended, ...rest } = allowed ?? { ended: undefined }, state = ended || over ? "ended" : allowed ? "given" : "waiting";
  return {
    provider: providerNames[provider], models, cases, sends, state, ended: ended ?? (over && allowed ? "over" : null), allowed: allowed ? rest as Permission["allowed"] : null,
    spentUsd: Object.values(costs).reduce((sum, usd) => sum + usd, 0),
  };
}
