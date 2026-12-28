import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { type ManagerDescription, MemoryError } from "../memory/index.ts";
import type { CaseRow, Cases } from "./cases.ts";
import { type Check, type Expected, type Fact, fields, type Gone } from "./checks.ts";
import type { Flags } from "./flags.ts";
import type { EvaluationHost, LiveProvider, PaidModels } from "./host.ts";
import type { CaseInputs } from "./inputs.ts";
import { manager, type ManagerOutcome } from "./manager.ts";
import { mayLeave } from "./outgoing.ts";
import { type Ended, type Paid, type Permission, permissionOf, Permissions } from "./permission.ts";
import type { Recorded } from "./recording.ts";
import { type Found, idsOf, type ManagerAnswer, type ManagerInputs, type Missing, type ReplayInputs, replays } from "./replay.ts";
import { retrieval } from "./retrieval.ts";
import { rubric } from "./rubric.ts";
import { result, score, type Scores, type Verdict } from "./score.ts";
import { type Answer, type Given, type Handed, invalid, type Outcome, textsOf, type Timing, type Trial } from "./trial.ts";
import type { SeenValue, Unavailable, Usable } from "./usable.ts";
import { blocked } from "./view.ts";

/** How a case is tried again. "retrieval": what an answer looked up, on the state of memory that it had. "manager": the messages from the one that decided the matter, from the state before it. */
export type Kind = "retrieval" | "manager";
/** The name of the model that plays back what the original one did. */
const recorded = "recorded";
/** What the sides of a comparison try a case with. `recording`: one of them needs what the model did then. */
interface Way { kind: Kind; recording: boolean }

/** One version of memory on trial. */
export interface Side {
  /** As the command was given it. */
  name: string;
  /** The model that answers, by the name that the command knows it by. Only where messages are said again. */
  model?: string;
  /** How often it tries each case. */
  times: number;
  /** The provider of its model, where that is a real one. Relay says so, not the command. */
  provider?: LiveProvider;
  memory: Pick<ManagerDescription, "contract" | "stages" | "rest">;
}

/** Why a case is in no comparison. "disputed": no person has confirmed it. "excluded": a person took it out. "unseen": kept for a first use, which only its id asks for. */
type LeftOut = "incomplete" | "disputed" | "excluded" | "unavailable" | "unseen";

/** "ended": what it used changed while it ran, so its result was refused. "failed": the side did not manage it. */
type AttemptStatus = "waiting" | "running" | "done" | "failed" | "ended";

interface Attempt {
  id: string;
  comparisonId: string;
  side: number;
  caseId: string;
  status: AttemptStatus;
  /** The revisions of the case that it was given. */
  inputsRevision: number | null;
  expectedRevision: number | null;
  /** The hash of what it was given, while it runs. */
  handed: string | null;
  outcome: Outcome | null;
}

interface Judgement {
  at: string;
  /** "relay": the scorer. */
  by: "relay" | "user";
  expectedRevision: number;
  scorer: string;
  rubric: string;
  data: {
    checks: Record<string, { result: Verdict; scores?: Scores }>;
    timing?: Timing;
    /** Whether a search of the chats, as they were then, finds the message that decided the matter by the words of the question. Null: nobody has named it. */
    chatSearch?: boolean | null;
  };
}

export interface ComparedCheck {
  id: string;
  role: Check["role"];
  result: Verdict;
  /** Who said so: a person's verdict stands over the scorer's until the check changes. */
  by: Judgement["by"];
  scores: Scores;
}

export interface ComparisonView {
  id: string;
  at: string;
  kind: Kind;
  /** "stopped": it ended before every case was tried. */
  status: "running" | "done" | "stopped";
  /**
   * With the results of their checks, one for each time that a side tried the
   * case. `better`: the checks where this side was right and another was not:
   * it was wrong, or did not have the value there and then. Where they tried more
   * than once, those where it was right more of the times. A check is left out
   * where the original calls stand beside a model and only the model's answer was judged.
   */
  sides: Array<Side & Record<"right" | "wrong" | "notThere" | "outOfReach" | "toReview" | "better", number>>;
  /** What differs between the sides: stages by their name, "rest" for memory's other code, "contract" for that of the whole, "model" for the model that answered. */
  differs: string[];
  /** The one of them that differs, if it is a stage or the model. Null when that is not so, and then nobody can tell what helped, when `chance` is true, or when the original calls stand beside a model, whose answers alone are judged. */
  cause: string | null;
  /** A real model tried each case only once on some side, so that what differs in the results can be chance. */
  chance: boolean;
  /** Only where a real model answers. */
  permission?: Permission;
  cases: Array<{
    id: string;
    /** Why its results cannot be shown now. */
    unavailable?: Unavailable | LeftOut;
    chatSearch: boolean | null;
    /** Those that are left, each with the place of its side in `sides` above, which is there once for each time that it tried. `ms`: how long the command took. `usd`: what a real model has cost for it. */
    sides: Array<{ side: number; attempt: string; status: AttemptStatus; ms?: number; usd?: number; checks: ComparedCheck[]; timing?: Timing; judgements: number }>;
  }>;
  /** Checks that every side was tried on. Only they count. */
  counted: number;
  /** Results that nobody can tell without a person, who has not said yet. */
  unjudged: number;
  /** Checks with a result that does not hold any more. They must be scored again or, when their question has changed, compared again. */
  outdated: number;
  leftOut: Record<LeftOut, number>;
  /** Of the incomplete ones, how many lack what. A case can lack more than one thing, or nothing by itself when none of its checks can be tried. */
  lacks: Partial<Record<Missing, number>>;
  /** Attempts that are gone since, with a case, a chat or a forgotten value. */
  removed: number;
}

/** A comparison in the list of them: its totals, and of its cases only how many there are. */
type ListedComparison = Omit<ComparisonView, "cases"> & { cases: number };

/** A value as a person reads it: one of memory's with its source, or the text of one that Relay does not know. */
type Shown = SeenValue | Exclude<Fact, Gone | { versionId: string }> | Exclude<Found, { versionId: string }>;

/** One result of a side beside what was asked and expected, from which a person can say whether it is right. */
export interface FoundForCheck extends Record<"retrieved" | "given" | "forbids", Shown[]> {
  /** The check. */
  id: string;
  question: { text: string; projectId: string | null };
  expects: Shown | null;
  /** What the side saved from the message that decided the matter, and its reply. Only where messages were said again; the reply is null when no model answered. */
  saved?: Shown[];
  reply?: string | null;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
/** The scorer by the hash of its code. Read once: the files can change while this process runs on. */
const scorer = hash(["score.ts", "manager.ts", "retrieval.ts", "../word-search.ts"].map((file) => readFileSync(join(import.meta.dirname, file), "utf8")).join("\n"));
const conflict = (message: string) => new MemoryError("conflict", message);
const changed = "What this attempt used has changed.";
const countedAs = { right: "right", wrong: "wrong", "to review": "toReview", "not ready": "notThere", "out of reach": "outOfReach" } as const;
/** What must be the same for a verdict to stay true. */
const asks = ({ question, expects, forbids }: Check) => JSON.stringify([question, expects, forbids]);

/**
 * Comparisons of versions of memory on the confirmed cases. A command runs the
 * sides (`tools/memory-eval/private.ts`). Here a case is handed out, the result
 * is taken and scored, and both are kept by an id. Every judgement stays: a new
 * one is added. What a side was given is checked when it is handed out, again
 * when its result comes, and when that is shown.
 */
export class Comparisons {
  private db: DatabaseSync;
  private host: EvaluationHost;
  private flags: Flags;
  private cases: Cases;
  private usable: Usable;
  private trials: Record<Kind, Trial>;
  private permissions: Permissions;

  constructor(db: DatabaseSync, host: EvaluationHost, flags: Flags, cases: Cases, usable: Usable) {
    this.db = db;
    this.host = host;
    this.flags = flags;
    this.cases = cases;
    this.usable = usable;
    this.trials = { retrieval: retrieval(host, usable), manager: manager(usable) };
    this.permissions = new Permissions((id, change) => {
      const { paid } = this.comparison(id);
      if (paid) host.transaction(() => { change(paid); db.prepare("UPDATE case_comparisons SET data = json_set(data, '$.paid', json(?)) WHERE id = ?").run(JSON.stringify(paid), id); });
    }, (id) => this.end(id, "idle"), host.clock);
    db.exec(`CREATE TABLE IF NOT EXISTS case_comparisons (
        id TEXT PRIMARY KEY, at TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS case_attempts (
        id TEXT PRIMARY KEY, comparison_id TEXT NOT NULL REFERENCES case_comparisons(id) ON DELETE CASCADE, side INTEGER NOT NULL,
        case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE, status TEXT NOT NULL, inputs_revision INTEGER, expected_revision INTEGER,
        handed TEXT, outcome TEXT
      );
      CREATE INDEX IF NOT EXISTS case_attempts_comparison ON case_attempts(comparison_id);
      CREATE INDEX IF NOT EXISTS case_attempts_case ON case_attempts(case_id);
      CREATE TABLE IF NOT EXISTS case_judgements (
        id INTEGER PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES case_attempts(id) ON DELETE CASCADE, at TEXT NOT NULL, by TEXT NOT NULL,
        expected_revision INTEGER NOT NULL, scorer TEXT NOT NULL, rubric TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS case_judgements_attempt ON case_judgements(attempt_id)`);
  }

  /** Ends what a stop left under way, and takes out what an older release deleted or forgot without knowing these tables. */
  start() {
    this.db.exec(`UPDATE case_comparisons SET data = json_set(data, '$.paid.allowed.ended', 'restart') WHERE status = 'running' AND json_extract(data, '$.paid.allowed') IS NOT NULL AND json_extract(data, '$.paid.allowed.ended') IS NULL;
      UPDATE case_comparisons SET status = CASE WHEN id IN (SELECT comparison_id FROM case_attempts WHERE status IN ('waiting', 'running')) THEN 'stopped' ELSE 'done' END WHERE status = 'running';
      UPDATE case_attempts SET status = 'ended', handed = NULL WHERE status IN ('waiting', 'running')`);
    const here = (messageId: string) => this.host.chatOf(messageId) !== undefined, reached = this.usable.reachedBefore();
    const gone = this.attempts("outcome IS NOT NULL").filter(({ outcome }) => !outcome.used.messages.every(here) ||
      // What was forgotten is not known here, so any text of a side may say it.
      reached && (textsOf(outcome).length > 0 || outcome.used.messages.some((id) => reached.has(id)) || this.host.memory.values(outcome.used.values).length < outcome.used.values.length));
    this.remove(gone.map(({ id }) => id));
    if (gone.length) this.host.erased();
    this.db.exec("DELETE FROM case_comparisons WHERE id NOT IN (SELECT comparison_id FROM case_attempts)");
  }

  /** Called with what `usable` says that the forget reached, inside the change that makes it. What still runs can say the value in its result, whatever it was given, so it ends, and so does each permission. */
  forget(versionIds: Set<string>, reached: Set<string>, says: (text: string) => boolean) {
    this.remove(this.attempts("outcome IS NOT NULL").filter(({ outcome }) => outcome.used.values.some((id) => versionIds.has(id)) ||
      [...outcome.used.messages, ...outcome.used.other].some((id) => reached.has(id)) || textsOf(outcome).some(says)).map(({ id }) => id));
    this.db.exec("UPDATE case_attempts SET status = 'ended', handed = NULL WHERE status = 'running'");
    this.permissions.endAll("forgotten");
  }

  /** Those of its cases go with these. */
  chatDeleted(chatId: string) {
    this.remove(this.attempts("outcome IS NOT NULL").filter(({ outcome }) => outcome.used.messages.some((id) => this.host.chatOf(id) === chatId)).map(({ id }) => id));
  }

  private remove(ids: string[]) {
    this.db.prepare("DELETE FROM case_attempts WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(ids));
  }

  private attempts<O = Outcome>(where: string, ...values: string[]): Array<Attempt & { outcome: O }> {
    return this.db.prepare(`SELECT id, comparison_id AS comparisonId, side, case_id AS caseId, status, inputs_revision AS inputsRevision, expected_revision AS expectedRevision,
      handed, outcome FROM case_attempts WHERE ${where} ORDER BY rowid`).all(...values)
      .map((row) => ({ ...row, outcome: row.outcome && JSON.parse(row.outcome as string) }) as unknown as Attempt & { outcome: O });
  }

  private judgements(attemptId: string): Judgement[] {
    return this.db.prepare("SELECT at, by, expected_revision AS expectedRevision, scorer, rubric, data FROM case_judgements WHERE attempt_id = ? ORDER BY id").all(attemptId)
      .map((row) => ({ ...row, data: JSON.parse(row.data as string) }) as unknown as Judgement);
  }

  private now = () => new Date(this.host.clock.now()).toISOString();

  /** The parts of a case that can be used now, or why it can have no part in a comparison. */
  private open(row: CaseRow, { kind, recording }: Way) {
    if (row.status !== "confirmed") return ({ preparing: "incomplete", candidate: "disputed", deferred: "disputed", dismissed: "excluded", withdrawn: "excluded" } as const)[row.status];
    if (blocked(this.host, this.flags, this.cases, row)) return "unavailable";
    const inputs = this.cases.latest(row.id, "inputs")!, expected = this.cases.latest(row.id, "expected")!;
    const replay = replays(this.host, this.usable, row, inputs.data, expected.data);
    // Without its step, nobody knows when it was answered.
    if (!inputs.data.cutoff) return "incomplete";
    // A requirement that came later says nothing of an answer from before it.
    const day = new Date(inputs.data.cutoff.at).toLocaleDateString("sv");
    const checks = expected.data.checks.filter(({ id, verified, from }) => verified && !replay.unusable.includes(id) && (!from || from <= day));
    const given = this.trials[kind].hand(replay, checks) as Handed | undefined, played = given && recording ? replay.recording() : undefined;
    if (!given?.inputs.questions.length || recording && !played) return "incomplete";
    const { inputs: handed, ...used } = { ...given, ...played ? { recording: played } : {} };
    return { inputs, expected, replay, handed, used, checks: checks.filter(({ id }) => handed.questions.some(({ check }) => check === id)) };
  }

  /** Makes a comparison of the confirmed cases, or of one that is named. */
  create(kind: Kind, sides: Side[], caseId?: string): { id: string; attempts: Array<{ id: string; side: number; case: string }> } {
    const id = randomUUID(), leftOut: ComparisonView["leftOut"] = { incomplete: 0, disputed: 0, excluded: 0, unavailable: 0, unseen: 0 }, lacks: ComparisonView["lacks"] = {};
    const rows = caseId === undefined ? this.cases.all() : [this.cases.get(caseId) ?? []].flat();
    if (caseId !== undefined && !rows.length) throw new MemoryError("missing", "Test case not found.");
    const way = wayOf(kind, sides), chosen = rows.filter((row) => {
      const open = this.open(row, way), why = typeof open === "string" ? open : caseId === undefined && this.cases.latest(row.id, "membership")?.data.set === "unseen" ? "unseen" : undefined;
      if (why) leftOut[why]++;
      if (why === "incomplete" && row.status === "confirmed") for (const missing of this.lacking(row, way)) lacks[missing] = (lacks[missing] ?? 0) + 1;
      return !why;
    });
    const provider = sides.find((side) => side.provider)?.provider, attempts = chosen.flatMap((row) => sides.flatMap(({ times }, side) => Array.from({ length: times }, () => ({ id: randomUUID(), side, case: row.id }))));
    return this.host.transaction(() => {
      this.db.prepare("INSERT INTO case_comparisons (id, at, status, attempts, data) VALUES (?, ?, 'running', ?, ?)").run(id, this.now(), attempts.length, JSON.stringify({ kind, sides, leftOut, lacks, ...provider && attempts.length ? { paid: { provider, costs: {} } satisfies Paid } : {} }));
      for (const attempt of attempts) this.db.prepare("INSERT INTO case_attempts (id, comparison_id, side, case_id, status) VALUES (?, ?, ?, ?, 'waiting')")
        .run(attempt.id, id, attempt.side, attempt.case);
      return { id, attempts };
    });
  }

  private lacking(row: CaseRow, { kind, recording }: Way): Missing[] {
    const replay = replays(this.host, this.usable, row, this.cases.latest(row.id, "inputs")!.data, this.cases.latest(row.id, "expected")?.data);
    if (kind === "retrieval") return replay.lacksRetrieval();
    const lacks = replay.lacksManager();
    return !lacks.length && recording && !replay.recording() ? ["calls"] : lacks;
  }

  private attempt(id: string, status: AttemptStatus) {
    const [attempt] = this.attempts<Outcome | null>("id = ?", id);
    if (!attempt) throw new MemoryError("missing", "Attempt not found.");
    if (attempt.status !== status) throw conflict(`This attempt is not ${status}.`);
    return attempt;
  }

  private setStatus(id: string, status: AttemptStatus) {
    this.db.prepare("UPDATE case_attempts SET status = ?, handed = NULL WHERE id = ?").run(status, id);
  }

  /** What must still be the same when the result comes: all that was handed out, the project that the question is in now, and the message that decided the matter. */
  private handedHash({ inputs, expected, handed, used }: { inputs: { data: CaseInputs }; expected: { data: Expected }; handed: Given; used: object }) {
    const { source } = expected.data;
    return hash(JSON.stringify([handed, used, this.host.run(inputs.data.runId!)?.projectId ?? null, source && this.usable.message(source)]));
  }

  /** Hands out the inputs of an attempt, once. */
  startAttempt(id: string): ReplayInputs | ManagerInputs & { recording?: Recorded[] } {
    const { caseId, comparisonId, side } = this.attempt(id, "waiting"), { sides, paid } = this.comparison(comparisonId);
    if (paid && !this.permissions.covers(comparisonId, caseId, paid)) throw conflict("The user has not allowed this, or not any more.");
    const open = this.open(this.cases.get(caseId)!, this.wayOf(comparisonId));
    if (typeof open === "string") {
      this.setStatus(id, "ended");
      throw conflict(changed);
    }
    this.db.prepare("UPDATE case_attempts SET status = 'running', inputs_revision = ?, expected_revision = ?, handed = ? WHERE id = ?")
      .run(open.inputs.revision, open.expected.revision, this.handedHash(open), id);
    const { recording } = open.used;
    return { ...open.handed as ReplayInputs | ManagerInputs, ...recording && sides[side].model === recorded ? { recording } : {} };
  }

  /** An attempt that runs, with its case. One ends here when anything that it was given is not the same any more. */
  private underWay(id: string) {
    const { handed, ...attempt } = this.attempt(id, "running"), way = this.wayOf(attempt.comparisonId), open = this.open(this.cases.get(attempt.caseId)!, way);
    if (typeof open !== "string" && this.handedHash(open) === handed) return { ...attempt, way, open };
    this.setStatus(id, "ended");
    throw conflict(changed);
  }

  /** Sends one request of an attempt to its real model. One that gets no answer for want of permission says nothing of the side, so it ends. */
  private async ask(id: string, sent: Record<string, any>, signal: AbortSignal) {
    const { comparisonId, side } = this.underWay(id), { model, provider } = this.comparison(comparisonId).sides[side];
    if (!provider) throw invalid("This side has no real model.");
    let answer: Awaited<ReturnType<Permissions["send"]>>;
    if (mayLeave(provider, model!, sent)) answer = await this.permissions.send(comparisonId, id, provider, sent, signal);
    else this.permissions.end(comparisonId, "unlisted");
    // While it answered, a chat can have been deleted.
    this.underWay(id);
    if (answer) return answer;
    this.setStatus(id, "ended");
    throw conflict("The permission for this comparison has ended.");
  }

  /** Takes the result of an attempt and scores it, unless anything that it was given is not the same any more. Then nothing of it stays. */
  finishAttempt(id: string, sent: unknown) {
    const { caseId, comparisonId, way, open } = this.underWay(id), body = fields(sent);
    this.permissions.stir(comparisonId);
    if (body.failed === true) return this.setStatus(id, "failed");
    const taken = this.trials[way.kind].take(open.handed, body) as Pick<Outcome, "answers">, there = open.handed.state.memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId));
    const { messageIds, quotedIds, otherIds } = open.used, hasOwn = textsOf(taken).length > 0, { source } = open.expected.data;
    const outcome: Outcome = {
      ms: Number.isFinite(body.ms) ? Math.round(body.ms) : 0, there, ...taken,
      used: {
        values: [...new Set([...there, ...idsOf(open.checks)])],
        messages: [...new Set([...messageIds, ...source && this.host.chatOf(source) ? [source] : [], ...hasOwn ? quotedIds : []])], other: hasOwn ? otherIds : [],
      },
    };
    this.host.transaction(() => {
      this.db.prepare("UPDATE case_attempts SET status = 'done', handed = NULL, outcome = ? WHERE id = ?").run(JSON.stringify(outcome), id);
      this.judge(this.attempt(id, "done"));
      // Used once, it is unseen no more.
      if (this.cases.latest(caseId, "membership")?.data.set === "unseen") this.cases.revise(caseId, "membership", "relay", this.now(), { set: "regression" });
    });
  }

  /** Scores an attempt against the checks and the rubric as they are now, unless that gives the last judgement again. */
  private judge(attempt: Attempt) {
    const { id, caseId, comparisonId, outcome } = attempt, row = this.cases.get(caseId)!, way = this.wayOf(comparisonId), trial = this.trials[way.kind], open = this.open(row, way);
    if (typeof open === "string" || !outcome) return;
    const last = this.judgements(id).findLast(({ by }) => by === "relay"), rules = hash(JSON.stringify(rubric)), { revision, data } = open.expected;
    const tried = trial.tried(outcome, { inputs: open.inputs.data, expected: data, checks: open.checks });
    const checks: Judgement["data"]["checks"] = {};
    for (const check of open.checks) {
      const answer = this.answerTo(attempt, check, open.handed);
      if (!answer) continue;
      const scores = score(check, tried(answer, check), rubric, this.usable.kept(idsOf([check])));
      checks[check.id] = { result: result(scores, rubric.decides[trial.decides]), scores };
    }
    const timing = trial.timing?.(outcome, { expected: data, checks: open.checks, replay: open.replay });
    const judged = { checks, ...timing ? { timing } : {}, chatSearch: this.chatSearch(row, data) };
    if (last?.expectedRevision === revision && last.scorer === scorer && last.rubric === rules && JSON.stringify(last.data) === JSON.stringify(judged)) return;
    this.addJudgement(id, { by: "relay", expectedRevision: revision, scorer, rubric: rules, data: judged });
  }

  /** What a side answered to a check. Undefined when it was asked something else, or in another project, than the check asks now. */
  private answerTo({ caseId, expectedRevision, outcome }: Attempt, { id, question }: Check, { questions }: Given) {
    const then = this.checksAt(caseId, expectedRevision!).get(id), now = questions.find(({ check }) => check === id);
    return outcome?.answers.find(({ check, projectId }) => check === id && projectId === now?.projectId && JSON.stringify(then?.question) === JSON.stringify(question));
  }

  private addJudgement(attemptId: string, { by, expectedRevision, scorer, rubric, data }: Omit<Judgement, "at">) {
    this.db.prepare("INSERT INTO case_judgements (attempt_id, at, by, expected_revision, scorer, rubric, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(attemptId, this.now(), by, expectedRevision, scorer, rubric, JSON.stringify(data));
  }

  /** The way to the evidence that is no memory: the user's own message, in the chats that the question could read. */
  private chatSearch({ id, chatId }: CaseRow, { source }: Expected): boolean | null {
    const { questionId, project } = this.cases.latest(id, "inputs")!.data, question = this.usable.message(questionId!);
    if (!source || !("text" in question) || "unavailable" in this.usable.message(source)) return null;
    return this.host.searchHistory({ conversationId: chatId, projectId: project!.id }, question.text, questionId!).some(({ message }) => message.id === source);
  }

  private checksAt(caseId: string, revision: number): Map<string, Check> {
    return new Map(this.cases.revisions(caseId, "expected").find((item) => item.revision === revision)?.data.checks.map((check) => [check.id, check]));
  }

  private comparison(id: string) {
    const row = this.db.prepare("SELECT at, status, attempts, data FROM case_comparisons WHERE id = ?").get(id);
    if (!row) throw new MemoryError("missing", "Comparison not found.");
    const { data, ...rest } = row;
    return { ...rest as Pick<ComparisonView, "at" | "status"> & { attempts: number }, ...{ kind: "retrieval" as const, lacks: {}, ...JSON.parse(data as string) as { sides: Array<Omit<Side, "times"> & Partial<Side>> } & Pick<ComparisonView, "leftOut"> & Partial<Pick<ComparisonView, "kind" | "lacks">> & { paid?: Paid } } };
  }

  private wayOf(id: string): Way {
    const { kind, sides } = this.comparison(id);
    return wayOf(kind, sides);
  }

  /** What a side was found to do on the checks that count now. Undefined for one that has no result, `outdated` for the checks whose result does not hold. */
  private judged(attempt: Attempt, { checks, handed }: { checks: Check[]; handed: Given }): { checks: ComparedCheck[]; timing?: Timing; outdated: string[]; chatSearch: boolean | null } | undefined {
    const { id, caseId, status } = attempt, all = this.judgements(id), last = all.findLast(({ by }) => by === "relay");
    if (status !== "done" || !last) return undefined;
    const then = this.checksAt(caseId, last.expectedRevision);
    const current = checks.filter((check) => last.data.checks[check.id] && this.answerTo(attempt, check, handed) && asks(then.get(check.id)!) === asks(check));
    return {
      outdated: checks.filter((check) => !current.includes(check)).map((check) => check.id), timing: current.some(({ id }) => id === last.data.timing?.check) ? last.data.timing : undefined, chatSearch: last.data.chatSearch ?? null,
      checks: current.map((check) => {
        const scored = last.data.checks[check.id];
        const said = all.findLast(({ by, expectedRevision, data }) => by === "user" && data.checks[check.id] && asks(this.checksAt(caseId, expectedRevision).get(check.id)!) === asks(check));
        return { id: check.id, role: check.role, result: said?.data.checks[check.id].result ?? scored.result, by: said ? "user" : "relay", scores: scored.scores! };
      }),
    };
  }

  /** A comparison as it can be shown now. `opened`: the cases already opened for another one of its kind, which takes most of the time. */
  view(id: string, opened = new Map<string, ReturnType<Comparisons["open"]>>()): ComparisonView {
    const { sides, leftOut, lacks, attempts: made, paid, ...comparison } = this.comparison(id), attempts = this.attempts<Outcome | null>("comparison_id = ?", id);
    const totals = sides.map((side) => ({ ...side, times: side.times ?? 1, right: 0, wrong: 0, notThere: 0, outOfReach: 0, toReview: 0, better: 0 }));
    const mixed = new Set(sides.map(({ model }) => model === recorded)).size > 1;
    let counted = 0, outdated = 0;
    const cases = [...new Set(attempts.map(({ caseId }) => caseId))].map((caseId): ComparisonView["cases"][number] => {
      const row = this.cases.get(caseId)!, way = wayOf(comparison.kind, sides), key = `${JSON.stringify(way)} ${caseId}`, open = opened.get(key) ?? this.open(row, way), own = attempts.filter((attempt) => attempt.caseId === caseId).sort((a, b) => a.side - b.side);
      opened.set(key, open);
      const found = own.map((attempt) => typeof open === "string" ? undefined : this.judged(attempt, open));
      if (found.length === totals.reduce((sum, { times }) => sum + times, 0) && found.every((tried) => tried !== undefined)) {
        outdated += new Set(found.flatMap((tried) => tried.outdated)).size;
        for (const { id } of found[0].checks) {
          const results = found.map((tried) => tried.checks.find((check) => check.id === id)?.result);
          if (results.some((verdict) => !verdict || verdict === "not tested")) continue;
          counted++;
          results.forEach((verdict, index) => { totals[own[index].side][countedAs[verdict as Exclude<Verdict, "not tested">]]++; });
          if (mixed && new Set(found.map((tried) => tried.checks.find((check) => check.id === id)!.scores.answer.verdict === "not tested")).size > 1) continue;
          const of = totals.map((_, side) => results.filter((_, index) => own[index].side === side)), share = (side: Array<Verdict | undefined>) => side.filter((verdict) => verdict === "right").length / side.length;
          of.forEach((mine, side) => { if (of.some((other) => share(mine) > share(other) && !other.includes("to review"))) totals[side].better++; });
        }
      }
      return {
        id: caseId, ...typeof open === "string" ? { unavailable: blocked(this.host, this.flags, this.cases, row) ?? open } : {},
        chatSearch: found.find((tried) => tried)?.chatSearch ?? null,
        sides: own.map(({ id, side, status, outcome }, index) => ({ side, attempt: id, status, ...outcome ? { ms: outcome.ms } : {}, ...sides[side].provider ? { usd: paid?.costs[id] ?? 0 } : {}, checks: found[index]?.checks ?? [], ...found[index]?.timing ? { timing: found[index].timing } : {}, judgements: this.judgements(id).length })),
      };
    });
    const differs = [...differing(sides.map(({ memory }) => memory)), ...new Set(sides.map(({ model }) => model)).size > 1 ? ["model"] : []], chance = totals.some(({ provider, times }) => provider && times === 1);
    return {
      id, ...comparison, sides: totals, differs, chance, cause: !chance && differs.length === 1 && (differs[0] === "model" ? !mixed : sides.some(({ memory }) => Object.hasOwn(memory.stages, differs[0]))) ? differs[0] : null, cases,
      counted, unjudged: totals.reduce((sum, { toReview }) => sum + toReview, 0), outdated, leftOut, lacks, removed: made - attempts.length,
      ...paid ? { permission: permissionOf(paid, { models: [...new Set(sides.flatMap(({ model, provider }) => provider ? model! : []))], cases: cases.length, over: comparison.status !== "running" }) } : {},
    };
  }

  /** All of them, the newest first. */
  list(): ListedComparison[] {
    const opened: Parameters<Comparisons["view"]>[1] = new Map();
    return this.db.prepare("SELECT id FROM case_comparisons ORDER BY rowid DESC").all().map(({ id }) => {
      const { cases, ...rest } = this.view(id as string, opened);
      return { ...rest, cases: cases.length };
    });
  }

  /** What an attempt found, for each check whose result holds. Nothing else of a comparison has text of a case. */
  found(id: string): FoundForCheck[] {
    const attempt = this.attempt(id, "done"), open = this.open(this.cases.get(attempt.caseId)!, this.wayOf(attempt.comparisonId));
    if (typeof open === "string") throw conflict("This test case cannot be used now.");
    const { usable } = this, judged = this.judged(attempt, open)?.checks ?? [];
    const shown = (list: Array<Fact | Found>) => list.flatMap((item): Shown[] => "content" in item ? [item] : "versionId" in item ? usable.values([item.versionId]) : []);
    return open.checks.filter((check) => judged.some(({ id }) => id === check.id)).map((check) => {
      const { text, projectId } = open.handed.questions.find((question) => question.check === check.id)!, answer: Partial<ManagerAnswer> & Answer = this.answerTo(attempt, check, open.handed)!, { retrieved, given } = answer;
      const { saves } = attempt.outcome as Partial<ManagerOutcome>, again = saves && { saved: shown(saves.filter(({ from }) => from === open.expected.data.source).map(({ value }) => value)), reply: answer.text };
      return { id: check.id, question: { text, projectId }, expects: check.expects && shown([check.expects])[0], forbids: shown(check.forbids), retrieved: shown(retrieved), given: shown(given), ...again };
    });
  }

  /** Ends a comparison that still runs, with what is left of it. */
  private end(id: string, why: Ended) {
    if (this.comparison(id).status === "running") this.host.transaction(() => {
      this.permissions.end(id, why);
      const left = this.db.prepare("UPDATE case_attempts SET status = 'ended', handed = NULL WHERE comparison_id = ? AND status IN ('waiting', 'running')").run(id).changes;
      this.db.prepare("UPDATE case_comparisons SET status = ? WHERE id = ?").run(left ? "stopped" : "done", id);
    });
  }

  /** Over HTTP, for the command and the screens. A refusal is thrown. `off`: why there are no test cases here. `models`: the real ones there are. */
  routes(off: () => string | null, models?: PaidModels): Hono {
    const app = new Hono();
    app.post("/api/comparisons", async (c) => {
      const { kind = "retrieval", sides, case: caseId } = fields(await c.req.json()), reason = off();
      if (reason) throw conflict(`${reason} It cannot hold comparisons.`);
      if (!Array.isArray(sides) || !sides.length || sides.length > 4) throw invalid("Compare at most four sides.");
      if (caseId !== undefined && typeof caseId !== "string") throw invalid("Name a test case by its id.");
      if (kind !== "retrieval" && kind !== "manager") throw invalid("Compare retrieval or manager.");
      const read = sides.map(readSide).map((side): Side => ({ ...side, provider: models?.providerOf(side.model ?? "") })), providers = new Set(read.flatMap(({ provider }) => provider ?? []));
      if (providers.size > 1) throw invalid("The models of one comparison are of one provider, so that one permission says who gets the text.");
      if (read.some(({ model }) => (model === undefined) !== (kind === "retrieval"))) throw invalid("A side names a model where messages are said again, and nowhere else.");
      return c.json(this.create(kind, read, caseId), 201);
    });
    app.get("/api/comparisons", (c) => c.json(this.list()));
    app.get("/api/comparisons/:id", (c) => c.json(this.view(c.req.param("id"))));
    app.post("/api/comparisons/:id/allow", async (c) => {
      const id = c.req.param("id"), { provider, cases, maxUsd } = fields(await c.req.json()), { status, paid } = this.comparison(id);
      if (status !== "running" || !paid || paid.allowed) throw conflict("This comparison does not wait for a permission.");
      if (provider !== paid.provider || !Number.isInteger(cases) || cases < 1 || !Number.isFinite(maxUsd) || maxUsd <= 0) throw invalid("Name the provider, the number of cases and the most to spend.");
      this.permissions.give(id, models!.budget(maxUsd), { at: this.now(), cases, maxUsd, used: 0 });
      return c.json(this.view(id));
    });
    app.post("/api/comparisons/:id/end", (c) => {
      const id = c.req.param("id");
      this.end(id, "over");
      return c.json(this.view(id));
    });
    app.post("/api/comparisons/:id/score", (c) => {
      const id = c.req.param("id");
      this.comparison(id);
      this.host.transaction(() => { for (const attempt of this.attempts("comparison_id = ? AND status = 'done'", id)) this.judge(attempt); });
      return c.json(this.view(id));
    });
    app.post("/api/attempts/:id/start", (c) => c.json(this.startAttempt(c.req.param("id"))));
    app.post("/api/attempts/:id/model", async (c) => c.json(await this.ask(c.req.param("id"), fields(await c.req.json()), c.req.raw.signal)));
    app.get("/api/attempts/:id/found", (c) => c.json(this.found(c.req.param("id"))));
    app.put("/api/attempts/:id", async (c) => {
      this.finishAttempt(c.req.param("id"), await c.req.json());
      return c.body(null, 204);
    });
    app.post("/api/attempts/:id/verdicts", async (c) => {
      const attempt = this.attempt(c.req.param("id"), "done"), { check, result: verdict } = fields(await c.req.json()), open = this.open(this.cases.get(attempt.caseId)!, this.wayOf(attempt.comparisonId));
      if (typeof open === "string") throw conflict("This test case cannot be used now.");
      if (verdict !== "right" && verdict !== "wrong") throw invalid("Choose right or wrong.");
      if (!this.judged(attempt, open)?.checks.some(({ id }) => id === check)) throw invalid("Choose a check that was scored.");
      this.addJudgement(attempt.id, { by: "user", expectedRevision: open.expected.revision, scorer, rubric: hash(JSON.stringify(rubric)), data: { checks: { [check]: { result: verdict } } } });
      return c.json(this.view(attempt.comparisonId));
    });
    return app;
  }
}

function readSide(sent: unknown): Side {
  const { name, model, times = 1, memory } = fields(sent), { contract, stages, rest } = fields(memory);
  const isId = (id: unknown) => typeof id === "string" && id.length <= 100;
  if (typeof name !== "string" || name.length > 1000 || model !== undefined && !isId(model) || !Number.isInteger(times) || times < 1 || times > 9 || !Number.isInteger(contract) || !isId(rest) ||
    !Object.entries(fields(stages)).every(([stage, made]) => isId(stage) && (made === null || isId(made?.id) && Number.isInteger(made.contract))))
    throw invalid("A side has a name and the description of its memory.");
  return { name, ...model === undefined ? {} : { model }, times, memory: { contract, rest, stages: Object.fromEntries(Object.entries<{ id: string; contract: number } | null>(stages).map(([stage, made]) => [stage, made && { id: made.id, contract: made.contract }])) } };
}

const wayOf = (kind: Kind, sides: Array<Pick<Side, "model">>): Way => ({ kind, recording: sides.some(({ model }) => model === recorded) });

/** What is not the same in every side. A stage that one side does not have differs too. */
function differing(sides: Array<Side["memory"]>): string[] {
  const differ = (of: (side: Side["memory"]) => unknown) => new Set(sides.map((side) => JSON.stringify(of(side) ?? null))).size > 1;
  return [...new Set(sides.flatMap(({ stages }) => Object.keys(stages)))].filter((stage) => differ(({ stages }) => stages[stage]))
    .concat(differ(({ rest }) => rest) ? ["rest"] : [], differ(({ contract }) => contract) ? ["contract"] : []);
}
