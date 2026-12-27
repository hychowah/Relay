import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { type ManagerDescription, MemoryError } from "../memory/index.ts";
import type { CaseRow, Cases } from "./cases.ts";
import { type Check, type Expected, type Fact, fields, type Gone } from "./checks.ts";
import type { Flags } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";
import type { CaseInputs } from "./inputs.ts";
import { type Found, idsOf, type ReplayAnswer, type ReplayInputs, replays } from "./replay.ts";
import { rubric } from "./rubric.ts";
import { type Kept, type Known, result, score, type Scores, type Verdict } from "./score.ts";
import type { SeenValue, Unavailable, Usable } from "./usable.ts";
import { blocked } from "./view.ts";

/** One version of memory on trial. */
export interface Side {
  /** As the command was given it. */
  name: string;
  memory: Pick<ManagerDescription, "contract" | "stages" | "rest">;
}

/** Why a case is in no comparison. "disputed": no person has confirmed it. "excluded": a person took it out. "unseen": kept for a first use, which only its id asks for. */
type LeftOut = "incomplete" | "disputed" | "excluded" | "unavailable" | "unseen";

/** "ended": what it used changed while it ran, so its result was refused. "failed": the side did not manage it. */
type AttemptStatus = "waiting" | "running" | "done" | "failed" | "ended";

/** What a side did with one case. It holds no text but that of a `Found`. */
interface Outcome {
  ms: number;
  /** The values that the side was given, by their ids. */
  there: string[];
  /** `projectId`: where it was asked. `compared`: the other projects that it was to look into, and those that the question was in at a lookup. */
  answers: Array<ReplayAnswer & { projectId: string | null; compared: string[] }>;
  /**
   * What it was given of the user's records, so that what is forgotten or
   * deleted reaches it. Text of its own can say anything that it was given, so
   * then the messages that values quote are here too, and all else in `other`.
   */
  used: { values: string[]; messages: string[]; other: string[] };
}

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
  /** "stopped": it ended before every case was tried. */
  status: "running" | "done" | "stopped";
  sides: Array<Side & Record<"right" | "wrong" | "notThere" | "outOfReach" | "toReview" | "better", number>>;
  /** What differs between the sides: stages by their name, "rest" for memory's other code, "contract" for that of the whole. */
  differs: string[];
  /** The one stage that differs. Null when that is not so, and then nobody can tell what helped. */
  cause: string | null;
  cases: Array<{
    id: string;
    /** Why its results cannot be shown now. */
    unavailable?: Unavailable | LeftOut;
    chatSearch: boolean | null;
    /** Those that are left, each with the place of its side in `sides` above. */
    sides: Array<{ side: number; attempt: string; status: AttemptStatus; ms?: number; checks: ComparedCheck[]; judgements: number }>;
  }>;
  /** Checks that every side was tried on. Only they count. */
  counted: number;
  /** Results that nobody can tell without a person, who has not said yet. */
  unjudged: number;
  /** Checks with a result that does not hold any more. They must be scored again or, when their question has changed, compared again. */
  outdated: number;
  leftOut: Record<LeftOut, number>;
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
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
/** The scorer by the hash of its code. Read once: the files can change while this process runs on. */
const scorer = hash(["score.ts", "../word-search.ts"].map((file) => readFileSync(join(import.meta.dirname, file), "utf8")).join("\n"));
const invalid = (message: string) => new MemoryError("invalid", message);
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

  constructor(db: DatabaseSync, host: EvaluationHost, flags: Flags, cases: Cases, usable: Usable) {
    this.db = db;
    this.host = host;
    this.flags = flags;
    this.cases = cases;
    this.usable = usable;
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
    this.db.exec(`UPDATE case_comparisons SET status = CASE WHEN id IN (SELECT comparison_id FROM case_attempts WHERE status IN ('waiting', 'running')) THEN 'stopped' ELSE 'done' END WHERE status = 'running';
      UPDATE case_attempts SET status = 'ended', handed = NULL WHERE status IN ('waiting', 'running')`);
    const here = (messageId: string) => this.host.chatOf(messageId) !== undefined, reached = this.usable.reachedBefore();
    const gone = this.attempts("outcome IS NOT NULL").filter(({ outcome }) => !outcome.used.messages.every(here) ||
      // What was forgotten is not known here, so any text of a side may say it.
      reached && (own(outcome).length > 0 || outcome.used.messages.some((id) => reached.has(id)) || this.host.memory.values(outcome.used.values).length < outcome.used.values.length));
    this.remove(gone.map(({ id }) => id));
    if (gone.length) this.host.erased();
    this.db.exec("DELETE FROM case_comparisons WHERE id NOT IN (SELECT comparison_id FROM case_attempts)");
  }

  /** Called with what `usable` says that the forget reached, inside the change that makes it. What still runs can say the value in its result, whatever it was given, so it ends. */
  forget(versionIds: Set<string>, reached: Set<string>, says: (text: string) => boolean) {
    this.remove(this.attempts("outcome IS NOT NULL").filter(({ outcome }) => outcome.used.values.some((id) => versionIds.has(id)) ||
      [...outcome.used.messages, ...outcome.used.other].some((id) => reached.has(id)) || own(outcome).some(({ key, appliesTo = "", content }) => says(`${key} ${appliesTo} ${content}`))).map(({ id }) => id));
    this.db.exec("UPDATE case_attempts SET status = 'ended', handed = NULL WHERE status = 'running'");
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
  private open(row: CaseRow) {
    if (row.status !== "confirmed") return ({ preparing: "incomplete", candidate: "disputed", deferred: "disputed", dismissed: "excluded", withdrawn: "excluded" } as const)[row.status];
    if (blocked(this.host, this.flags, this.cases, row)) return "unavailable";
    const inputs = this.cases.latest(row.id, "inputs")!, expected = this.cases.latest(row.id, "expected")!;
    const replay = replays(this.host, this.usable, row, inputs.data, expected.data);
    if (replay.lacksRetrieval().length) return "incomplete";
    // A requirement that came later says nothing of an answer from before it.
    const day = new Date(inputs.data.cutoff!.at).toLocaleDateString("sv");
    const checks = expected.data.checks.filter(({ id, verified, from }) => verified && !replay.unusable.includes(id) && (!from || from <= day));
    const { inputs: handed, ...used } = replay.retrieval(checks);
    if (!handed.questions.length) return "incomplete";
    return { inputs, expected, handed, used, checks: checks.filter(({ id }) => handed.questions.some(({ check }) => check === id)) };
  }

  /** Makes a comparison of the confirmed cases, or of one that is named. */
  create(sides: Side[], caseId?: string): { id: string; attempts: Array<{ id: string; side: number; case: string }> } {
    const id = randomUUID(), leftOut: ComparisonView["leftOut"] = { incomplete: 0, disputed: 0, excluded: 0, unavailable: 0, unseen: 0 };
    const rows = caseId === undefined ? this.cases.all() : [this.cases.get(caseId) ?? []].flat();
    if (caseId !== undefined && !rows.length) throw new MemoryError("missing", "Test case not found.");
    const chosen = rows.filter((row) => {
      const open = this.open(row), why = typeof open === "string" ? open : caseId === undefined && this.cases.latest(row.id, "membership")?.data.set === "unseen" ? "unseen" : undefined;
      if (why) leftOut[why]++;
      return !why;
    });
    const attempts = chosen.flatMap((row) => sides.map((_, side) => ({ id: randomUUID(), side, case: row.id })));
    return this.host.transaction(() => {
      this.db.prepare("INSERT INTO case_comparisons (id, at, status, attempts, data) VALUES (?, ?, 'running', ?, ?)").run(id, this.now(), attempts.length, JSON.stringify({ sides, leftOut }));
      for (const attempt of attempts) this.db.prepare("INSERT INTO case_attempts (id, comparison_id, side, case_id, status) VALUES (?, ?, ?, ?, 'waiting')")
        .run(attempt.id, id, attempt.side, attempt.case);
      return { id, attempts };
    });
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
  private handedHash({ inputs, expected, handed, used }: { inputs: { data: CaseInputs }; expected: { data: Expected }; handed: ReplayInputs; used: object }) {
    const { source } = expected.data;
    return hash(JSON.stringify([handed, used, this.host.run(inputs.data.runId!)?.projectId ?? null, source && this.usable.message(source)]));
  }

  /** Hands out the inputs of an attempt, once. */
  startAttempt(id: string): ReplayInputs {
    const { caseId } = this.attempt(id, "waiting"), open = this.open(this.cases.get(caseId)!);
    if (typeof open === "string") {
      this.setStatus(id, "ended");
      throw conflict(changed);
    }
    this.db.prepare("UPDATE case_attempts SET status = 'running', inputs_revision = ?, expected_revision = ?, handed = ? WHERE id = ?")
      .run(open.inputs.revision, open.expected.revision, this.handedHash(open), id);
    return open.handed;
  }

  /** Takes the result of an attempt and scores it, unless anything that it was given is not the same any more. Then nothing of it stays. */
  finishAttempt(id: string, sent: unknown) {
    const { caseId, handed } = this.attempt(id, "running"), open = this.open(this.cases.get(caseId)!);
    if (typeof open === "string" || this.handedHash(open) !== handed) {
      this.setStatus(id, "ended");
      throw conflict(changed);
    }
    const body = fields(sent);
    if (body.failed === true) return this.setStatus(id, "failed");
    const there = new Map(open.handed.state.memories.flatMap(({ versions }) => versions.map(({ versionId }) => [versionId, true])));
    const text = (value: unknown, most: number) => {
      if (typeof value !== "string" || value.length > most) throw invalid("A value found has a name, a case and a content.");
      return value;
    };
    const found = (list: unknown): Found[] => {
      if (!Array.isArray(list) || list.length > 10_000) throw invalid("Send what was found as a list.");
      return list.map((item) => {
        const { versionId, projectId, key, content, appliesTo } = fields(item);
        return there.has(versionId) ? { versionId } : { key: text(key, 1000), content: text(content, 100_000),
          ...projectId === undefined ? {} : { projectId: projectId === null ? null : text(projectId, 100) }, ...appliesTo === undefined ? {} : { appliesTo: text(appliesTo, 1000) } };
      });
    };
    const answers = open.handed.questions.map(({ check, projectId, lookups }) => {
      const answer = Array.isArray(body.answers) && body.answers.map(fields).find((item) => item.check === check);
      if (!answer) throw invalid("Answer each question.");
      const compared = lookups.flatMap(({ tool, input, projectId }) => tool === "project_read" ? open.handed.state.projects.filter(({ name }) => name === input.project).map(({ id }) => id) : projectId ?? []);
      return { check, projectId, compared, retrieved: found(answer.retrieved), given: found(answer.given) };
    });
    const { messageIds, quotedIds, otherIds } = open.used, hasOwn = own({ answers }).length > 0, { source } = open.expected.data;
    const outcome: Outcome = {
      ms: Number.isFinite(body.ms) ? Math.round(body.ms) : 0, there: [...there.keys()], answers,
      used: {
        values: [...new Set([...there.keys(), ...idsOf(open.checks)])],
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
    const { id, caseId, outcome } = attempt, row = this.cases.get(caseId)!, open = this.open(row);
    if (typeof open === "string" || !outcome) return;
    const last = this.judgements(id).findLast(({ by }) => by === "relay"), rules = hash(JSON.stringify(rubric)), { revision, data } = open.expected;
    const keptOf = (ids: string[]): Kept[] => this.usable.values(ids).flatMap((value) => "unavailable" in value ? [] : value);
    // What there was in any project and of any bot, of which the side knows nothing: a value out of its reach is no fault of its search.
    const { memories } = this.usable.state(open.inputs.data.cutoff!.position, this.host.memory.values()), handed = new Set(outcome.there);
    const there = keptOf([...new Set([...handed, ...memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId))])]);
    const whole = (list: Found[]): Known[] => list.flatMap((item) => "content" in item ? item : there.filter(({ versionId }) => versionId === item.versionId));
    const checks: Judgement["data"]["checks"] = {};
    for (const check of open.checks) {
      const answer = this.answerTo(attempt, check, open.handed);
      if (!answer) continue;
      const within = [null, answer.projectId, ...answer.compared];
      const scores = score(check, { saved: null, there, retrieved: whole(answer.retrieved), given: whole(answer.given), answer: null, inReach: ({ versionId, projectId }) => handed.has(versionId!) && within.includes(projectId) },
        rubric, keptOf(idsOf([check])));
      checks[check.id] = { result: result(scores, rubric.decides.retrieval), scores };
    }
    const judged = { checks, chatSearch: this.chatSearch(row, data) };
    if (last?.expectedRevision === revision && last.scorer === scorer && last.rubric === rules && JSON.stringify(last.data) === JSON.stringify(judged)) return;
    this.addJudgement(id, { by: "relay", expectedRevision: revision, scorer, rubric: rules, data: judged });
  }

  /** What a side answered to a check. Undefined when it was asked something else, or in another project, than the check asks now. */
  private answerTo({ caseId, expectedRevision, outcome }: Attempt, { id, question }: Check, { questions }: ReplayInputs) {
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
    return { ...rest as Pick<ComparisonView, "at" | "status"> & { attempts: number }, ...JSON.parse(data as string) as { sides: Side[]; leftOut: ComparisonView["leftOut"] } };
  }

  /** What a side was found to do on the checks that count now. Undefined for one that has no result, `outdated` for the checks whose result does not hold. */
  private judged(attempt: Attempt, { checks, handed }: { checks: Check[]; handed: ReplayInputs }): { checks: ComparedCheck[]; outdated: string[]; chatSearch: boolean | null } | undefined {
    const { id, caseId, status } = attempt, all = this.judgements(id), last = all.findLast(({ by }) => by === "relay");
    if (status !== "done" || !last) return undefined;
    const then = this.checksAt(caseId, last.expectedRevision);
    const current = checks.filter((check) => last.data.checks[check.id] && this.answerTo(attempt, check, handed) && asks(then.get(check.id)!) === asks(check));
    return {
      outdated: checks.filter((check) => !current.includes(check)).map((check) => check.id), chatSearch: last.data.chatSearch ?? null,
      checks: current.map((check) => {
        const scored = last.data.checks[check.id];
        const said = all.findLast(({ by, expectedRevision, data }) => by === "user" && data.checks[check.id] && asks(this.checksAt(caseId, expectedRevision).get(check.id)!) === asks(check));
        return { id: check.id, role: check.role, result: said?.data.checks[check.id].result ?? scored.result, by: said ? "user" : "relay", scores: scored.scores! };
      }),
    };
  }

  /** A comparison as it can be shown now. `opened`: the cases already opened for another one, which takes most of the time. */
  view(id: string, opened = new Map<string, ReturnType<Comparisons["open"]>>()): ComparisonView {
    const { sides, leftOut, attempts: made, ...comparison } = this.comparison(id), attempts = this.attempts<Outcome | null>("comparison_id = ?", id);
    const totals = sides.map((side) => ({ ...side, right: 0, wrong: 0, notThere: 0, outOfReach: 0, toReview: 0, better: 0 }));
    let counted = 0, outdated = 0;
    const cases = [...new Set(attempts.map(({ caseId }) => caseId))].map((caseId): ComparisonView["cases"][number] => {
      const row = this.cases.get(caseId)!, open = opened.get(caseId) ?? this.open(row), own = attempts.filter((attempt) => attempt.caseId === caseId).sort((a, b) => a.side - b.side);
      opened.set(caseId, open);
      const found = own.map((attempt) => typeof open === "string" ? undefined : this.judged(attempt, open));
      if (found.length === sides.length && found.every((side) => side !== undefined)) {
        outdated += new Set(found.flatMap((side) => side.outdated)).size;
        for (const { id } of found[0].checks) {
          const results = found.map((side) => side.checks.find((check) => check.id === id)?.result);
          if (results.some((verdict) => !verdict || verdict === "not tested")) continue;
          counted++;
          results.forEach((verdict, side) => {
            totals[side][countedAs[verdict as Exclude<Verdict, "not tested">]]++;
            if (verdict === "right" && results.includes("wrong")) totals[side].better++;
          });
        }
      }
      return {
        id: caseId, ...typeof open === "string" ? { unavailable: blocked(this.host, this.flags, this.cases, row) ?? open } : {},
        chatSearch: found.find((side) => side)?.chatSearch ?? null,
        sides: own.map(({ id, side, status, outcome }, index) => ({ side, attempt: id, status, ...outcome ? { ms: outcome.ms } : {}, checks: found[index]?.checks ?? [], judgements: this.judgements(id).length })),
      };
    });
    const differs = differing(sides.map(({ memory }) => memory));
    return {
      id, ...comparison, sides: totals, differs, cause: differs.length === 1 && sides.some(({ memory }) => Object.hasOwn(memory.stages, differs[0])) ? differs[0] : null, cases,
      counted, unjudged: totals.reduce((sum, { toReview }) => sum + toReview, 0), outdated, leftOut, removed: made - attempts.length,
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
    const attempt = this.attempt(id, "done"), open = this.open(this.cases.get(attempt.caseId)!);
    if (typeof open === "string") throw conflict("This test case cannot be used now.");
    const { usable } = this, judged = this.judged(attempt, open)?.checks ?? [];
    const shown = (list: Array<Fact | Found>) => list.flatMap((item): Shown[] => "content" in item ? [item] : "versionId" in item ? usable.values([item.versionId]) : []);
    return open.checks.filter((check) => judged.some(({ id }) => id === check.id)).map((check) => {
      const { text, projectId } = open.handed.questions.find((question) => question.check === check.id)!, { retrieved, given } = this.answerTo(attempt, check, open.handed)!;
      return { id: check.id, question: { text, projectId }, expects: check.expects && shown([check.expects])[0], forbids: shown(check.forbids), retrieved: shown(retrieved), given: shown(given) };
    });
  }

  /** Over HTTP, for the command and the screens. A refusal is thrown. `off`: why there are no test cases here. */
  routes(off: () => string | null): Hono {
    const app = new Hono();
    app.post("/api/comparisons", async (c) => {
      const { sides, case: caseId } = fields(await c.req.json()), reason = off();
      if (reason) throw conflict(`${reason} It cannot hold comparisons.`);
      if (!Array.isArray(sides) || !sides.length || sides.length > 4) throw invalid("Compare at most four sides.");
      if (caseId !== undefined && typeof caseId !== "string") throw invalid("Name a test case by its id.");
      return c.json(this.create(sides.map(readSide), caseId), 201);
    });
    app.get("/api/comparisons", (c) => c.json(this.list()));
    app.get("/api/comparisons/:id", (c) => c.json(this.view(c.req.param("id"))));
    app.post("/api/comparisons/:id/end", (c) => {
      const id = c.req.param("id");
      if (this.comparison(id).status === "running") this.host.transaction(() => {
        const left = this.db.prepare("UPDATE case_attempts SET status = 'ended', handed = NULL WHERE comparison_id = ? AND status IN ('waiting', 'running')").run(id).changes;
        this.db.prepare("UPDATE case_comparisons SET status = ? WHERE id = ?").run(left ? "stopped" : "done", id);
      });
      return c.json(this.view(id));
    });
    app.post("/api/comparisons/:id/score", (c) => {
      const id = c.req.param("id");
      this.comparison(id);
      this.host.transaction(() => { for (const attempt of this.attempts("comparison_id = ? AND status = 'done'", id)) this.judge(attempt); });
      return c.json(this.view(id));
    });
    app.post("/api/attempts/:id/start", (c) => c.json(this.startAttempt(c.req.param("id"))));
    app.get("/api/attempts/:id/found", (c) => c.json(this.found(c.req.param("id"))));
    app.put("/api/attempts/:id", async (c) => {
      this.finishAttempt(c.req.param("id"), await c.req.json());
      return c.body(null, 204);
    });
    app.post("/api/attempts/:id/verdicts", async (c) => {
      const attempt = this.attempt(c.req.param("id"), "done"), { check, result: verdict } = fields(await c.req.json()), open = this.open(this.cases.get(attempt.caseId)!);
      if (typeof open === "string") throw conflict("This test case cannot be used now.");
      if (verdict !== "right" && verdict !== "wrong") throw invalid("Choose right or wrong.");
      if (!this.judged(attempt, open)?.checks.some(({ id }) => id === check)) throw invalid("Choose a check that was scored.");
      this.addJudgement(attempt.id, { by: "user", expectedRevision: open.expected.revision, scorer, rubric: hash(JSON.stringify(rubric)), data: { checks: { [check]: { result: verdict } } } });
      return c.json(this.view(attempt.comparisonId));
    });
    return app;
  }
}

/** The text that an outcome holds itself. */
const own = ({ answers }: Pick<Outcome, "answers">) => answers.flatMap(({ retrieved, given }) => [...retrieved, ...given]).filter((item) => "content" in item);

function readSide(sent: unknown): Side {
  const { name, memory } = fields(sent), { contract, stages, rest } = fields(memory);
  const isId = (id: unknown) => typeof id === "string" && id.length <= 100;
  if (typeof name !== "string" || name.length > 1000 || !Number.isInteger(contract) || !isId(rest) ||
    !Object.entries(fields(stages)).every(([stage, made]) => isId(stage) && (made === null || isId(made?.id) && Number.isInteger(made.contract))))
    throw invalid("A side has a name and the description of its memory.");
  return { name, memory: { contract, rest, stages: Object.fromEntries(Object.entries<{ id: string; contract: number } | null>(stages).map(([stage, made]) => [stage, made && { id: made.id, contract: made.contract }])) } };
}

/** What is not the same in every side. A stage that one side does not have differs too. */
function differing(sides: Array<Side["memory"]>): string[] {
  const differ = (of: (side: Side["memory"]) => unknown) => new Set(sides.map((side) => JSON.stringify(of(side) ?? null))).size > 1;
  return [...new Set(sides.flatMap(({ stages }) => Object.keys(stages)))].filter((stage) => differ(({ stages }) => stages[stage]))
    .concat(differ(({ rest }) => rest) ? ["rest"] : [], differ(({ contract }) => contract) ? ["contract"] : []);
}
