import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { OperationResult } from "../../shared/types.ts";
import { MemoryError } from "../memory/index.ts";
import type { LiveProvider } from "./host.ts";
import { unsafeFolderOf } from "./private-folder.ts";
import { type AiGraded, aiGrading, type AiGrading, type Graded, sinceOf, type Support, type Verdict } from "./study-grading.ts";
import { effort, exactly, longestAnswer, permissionFor, type Rough, roughly, type StudyPermission } from "./study-permission.ts";
import { chatSends, promptOf, sends } from "./study-prompt.ts";

/** Material for a model. `data` has the shape in which the app itself answers, so that what the app chose and what a person verified look alike. */
export interface Evidence<Picture = string> { data: unknown; pictures: Picture[] }

/** One fact that a right answer states. */
export interface ExpectedFact {
  fact: string;
  value?: number;
  unit?: string;
  /** How far an answer may be from `value` either way, in `unit`. */
  tolerance?: number;
  /** Other answers that are right too. */
  also?: string[];
}

export interface StudyQuestion {
  id: string;
  kind: "lookup" | "calculation" | "table" | "figure" | "premise" | "missing";
  /** From a chapter that was kept out of all tuning. */
  heldOut: boolean;
  /** With everything that the task gives. */
  text: string;
  expects: ExpectedFact[];
  /** Where the answer stands, for the reviewer. No model gets it. */
  sources: Array<{ revision: string; title: string; page: string; picture?: string }>;
  /** What a person verified in the sources. A model gets it in place of what the app chose. */
  verified: Evidence;
}

/** A message in an ordinary chat, which shows whether the agent consults the app by itself. */
export interface ChatCheck {
  id: string;
  kind: "unnamed" | "named" | "rewrite" | "denied" | "decision" | "editions" | "note";
  text: string;
  /** The app that the user is looking at. */
  screen: string;
  /** The evidence app is not allowed in this chat. */
  without?: true;
  /** What was decided before, in the project of this chat. */
  decided?: { project: string; name: string; content: string };
  consults: "yes" | "no" | "either";
  expects: ExpectedFact[];
  /** As those of a question. Without them nothing is known of what else rests on the same page. */
  sources?: StudyQuestion["sources"];
}

type Values = Record<string, string | number | boolean | null>;
interface Call { operation: string; arguments: Record<string, unknown> }

/**
 * The app under test and how to get evidence from it. `when` picks the objects
 * of an answer that have these values. An argument "$question" is the question's
 * text, and for a picture any other "$x" is the field x of such an object or of
 * one around it.
 */
export interface EvidenceSource {
  app: { id: string; name: string; serverUrl: string };
  /** Lists what the app holds. `id` is the field that names one revision. */
  revisions: Call & { when: Values; id: string };
  /** `ranked` is the field of the answer with its passages, best first. */
  search: Call & { ranked: string };
  pictures: Call & { when: Values };
  /** The most that a model gets with one question: characters of `data` as JSON, and pictures. */
  budget: { characters: number; pictures: number };
}

export interface StudyContent { questions: StudyQuestion[]; chats: ChatCheck[]; source: EvidenceSource }

export type Decision = "confirmed" | "needs a change";

/** study.json as it is now. Its pictures have the names under which a freeze keeps them. */
export interface Draft extends StudyContent {
  /** What a freeze of it is known by. */
  fingerprint: string;
  /** By question and chat check. `stamp` changes with everything that belongs to it, pictures too. */
  reviews: Map<string, { stamp: string; decision: Decision | null }>;
  /** Questions whose verified material is more than a model gets. */
  overBudget: string[];
  pictures: Map<string, Buffer>;
  /** Once the study is frozen: whose expected facts differ from it, and why that is no correction that it can take. */
  differs?: { facts: string[]; refusal?: string };
}

export interface Frozen extends StudyContent { fingerprint: string; frozenAt: string }

/** What the app gave for one question. */
export type Taken<Picture = Buffer> = { id: string } & (
  | { state: "unavailable"; /** Revisions that the app does not have. */ missing: string[] }
  | {
    /** The app returned passages, or none. */
    state: "found" | "missed";
    search: Call;
    /** Its whole answer. */
    answer: Omit<OperationResult, "image">;
    pictures: Call[];
    /** What the app returned and the budget had no room for. */
    leftOut: { passages: number; pictures: number };
    evidence: Evidence<Picture>;
  });

/** What an app says of itself. */
export interface AppState { manifest: unknown; operations: unknown; revisions: string[] }

export interface Captured {
  /** Of the frozen study that it belongs to. */
  fingerprint: string;
  capturedAt: string;
  /** Hashes of the manifest and the operations, and the versions that nothing in the protocol tells. */
  app: { manifest: string; operations: string; revisions: string[]; extraction: string; index: string };
  /** In the order of the study. `hash` is that of the whole answer. */
  questions: Array<Taken<string> & { hash?: string }>;
}

/** What a question is answered with: A nothing, B what the app chose, C what a person verified. */
export type Arm = "A" | "B" | "C";
export const arms: readonly Arm[] = ["A", "B", "C"];

/** One planned answer. `id` says nothing of the rest. `content` is the hash of what the model gets, or null where the app no longer has the question's source. */
export interface Place { id: string; question: string; arm: Arm; model: string; content: string | null }
/** One planned chat. `question` is its chat check, and `side` its number in the plan's sides. */
export interface ChatPlace { id: string; question: string; side: number; model: string; content?: undefined }

/** A planned run, which never changes. */
interface Planned {
  id: string;
  /** Of the frozen study that it asks from. */
  fingerprint: string;
  plannedAt: string;
  /** The longest answer that the study lets each model give, in tokens. In a chat, an older version of Relay can ask for less. An older plan has one number for all of them. */
  longestAnswer: number | Record<string, number>;
  effort: string;
  models: Record<string, { provider: LiveProvider; free?: true }>;
  /** Of the checkout that asks, which counts the cost and checks what leaves. */
  code: string;
}
export interface Plan extends Planned {
  kind: "answers";
  /** In the order in which they are asked. */
  places: Place[];
}
/** A model on a version of Relay. */
export interface ChatSide { model: string; checkout: string; commit: string; code: string }
/** Something that the app under test can be asked for, in its own words. */
export interface AppOperation { name: string; description: string }
/** What the app under test lets an agent do. `hash` is that of its manifest and its operations. */
export interface Offered { hash: string; reads: AppOperation[] }
export interface ChatPlan extends Planned {
  kind: "chats";
  sides: ChatSide[];
  /** When the run was planned. */
  offered: Offered;
  places: ChatPlace[];
}

/** "cut short": at the longest answer. "broken off": the command ended while it was asked. "unavailable": the app no longer has the question's source. */
export const placeStates = ["not run", "answered", "cut short", "no text", "timed out", "failed", "broken off", "unavailable"] as const;
export type PlaceState = typeof placeStates[number];

/** What stood in the request that left: the evidence whole, or how many of its passages, and its pictures as they were or made smaller by the agent. */
export interface Delivered { text: "whole" | "partly" | "not"; passages: { sent: number; of: number }; pictures: { same: number; changed: number; of: number } }

/** One call of a tool in a chat, from Relay's own record. */
export interface Called<Picture = string> {
  tool: string;
  input: unknown;
  output: unknown;
  picture?: Picture;
  /** Whether its result stood in a request that was answered. */
  reached: Delivered;
}

export interface Outcome {
  state: PlaceState;
  /** When its first request left. */
  at?: string;
  /** What it cost, or the most that it can have cost where that is not known. */
  usd: number;
  tokens?: { input: number; output: number };
  ms?: number;
  text?: string;
  delivered?: Delivered;
  /** All that the agent called in a chat, in order. */
  calls?: Called[];
}
/** What ends a place. */
export type Ending = Pick<Outcome, "text" | "delivered" | "ms"> & { state: PlaceState; calls?: Called<Buffer>[] };

/** A planned run with what became of it. */
interface PlannedRun<Its extends Plan | ChatPlan> {
  readonly plan: Its;
  /** Every place, in the order of the plan. */
  outcomes(): Map<string, Outcome>;
  /** The places that this process is asking now. */
  readonly underWay: ReadonlySet<string>;
  /** Why it cannot go on, whoever allows it: what it was planned with is no longer so. */
  obstacle(): string | undefined;
  /** Ends a place that was asked, once. One whose request never left, or was turned away for the whole account, stays "not run". */
  finish(place: string, how: Ending): void;
  /** Keeps a person's verdict or, once they gave every answer one, what they say of its support. Each once for the expected facts as they are now. */
  grade(place: string, given: { verdict: Verdict } | { support: Support }): void;
  /** What a person said, by place, for the expected facts of a frozen version, the newest when left out. Places without text are not in it. */
  grades(version?: number): Map<string, Graded>;
  /** The same of what an AI said. Places of which it said nothing are not in it. */
  aiGrades(version?: number): Map<string, AiGraded>;
}
export interface StudyRun extends PlannedRun<Plan>, StudyPermission {
  /** What the model gets for a place, with the evidence in it. */
  given(place: Place): { prompt: string; pictures: Buffer[]; evidence?: Evidence };
}
export interface ChatRun extends PlannedRun<ChatPlan>, StudyPermission<Rough> {
  /** Tells the run what the app offers now, before the user is asked and before each chat. It goes on only while that is what it was planned with. */
  offers(now: Offered): void;
}

/** A private study in a folder of its own. A refusal is a MemoryError, with nothing in it that the study says. */
export interface Study {
  /** Lets no other command work on the study until it is let go, which the end of the process also does. */
  hold(): () => void;
  /** Whether another command holds it. */
  held(): boolean;
  /** Reads and checks study.json. */
  draft(): Draft;
  /** Keeps what the user decided on what has this stamp. A change to it makes the decision void, and no other. */
  review(id: string, stamp: string, decision: Decision): void;
  /** Freezes the draft with this fingerprint. All must be confirmed. A frozen study takes a new version in which only expected facts differ, and keeps the old one. */
  freeze(fingerprint: string): Frozen;
  /** What every later step works with. Nothing that happens to study.json afterwards changes it. The newest version. */
  frozen(): Frozen | undefined;
  /** All of them, the first one first. */
  versions(): Frozen[];
  /** Keeps the evidence for all questions, once. */
  keep(app: AppState, taken: Taken[]): void;
  captured(): Captured | undefined;
  /** The questions for which this is not what was captured. */
  differing(taken: Taken[]): string[];
  /** A picture of the frozen study or of the captured evidence, by its name there. */
  picture(name: string): Buffer;
  /** Plans a run, before anything of it is sent. */
  plan(models: Plan["models"], places: Array<Pick<Place, "question" | "arm" | "model">>): StudyRun;
  /** The same for chats. */
  planChats(models: ChatPlan["models"], sides: Array<Omit<ChatSide, "code">>, offered: Offered, places: Array<Pick<ChatPlace, "question" | "side">>): ChatRun;
  /** Every run of paired answers, the first one first. Runs of both kinds are numbered in one row. */
  runs(): StudyRun[];
  /** Every run of chats, the first one first. */
  chatRuns(): ChatRun[];
  /** The grading by an AI, which a person checks a part of. Without it a person grades all. */
  ai: AiGrading;
}

const refuse = (kind: MemoryError["kind"], message: string): never => { throw new MemoryError(kind, message); };
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const nameOf = (picture: Buffer) => `${hash(picture)}.png`;
/** The characters of evidence that count against the budget. */
export const charactersOf = (data: unknown): number => JSON.stringify(data).length;

/** The state of Relay's code that a permission names. */
interface Code { trees: string; uncommitted: boolean }

/** The code of a checkout, by the ids that Git has for all that a run uses of it. None once the checkout is gone. */
function codeOf(checkout = import.meta.dirname): Code {
  if (!existsSync(checkout)) return { trees: "", uncommitted: false };
  const paths = ["server", "shared", "package-lock.json"];
  const git = (...args: string[]) => execFileSync("git", ["--no-optional-locks", "-C", checkout, ...args], { encoding: "utf8" }).trim();
  return { trees: git("rev-parse", ...paths.map((path) => `HEAD:${path}`)).split("\n").join(" "), uncommitted: git("status", "--porcelain", "--", ...paths.map((path) => `:/${path}`)) !== "" };
}

const uncommitted = "server/, shared/ or package-lock.json has changes that are not committed, so no permission could name what runs. Commit them or undo them first.";

// How study.json is checked: each reader gives the value back or refuses it,
// naming the place and never the value.
type Read<T> = (value: unknown, at: string) => T;
const wrong = (at: string, needs: string): never => refuse("invalid", `study.json${at && `, ${at}`}: ${needs}.`);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text: Read<string> = (value, at) => typeof value === "string" && value.trim() ? value : wrong(at, "needs text");
const flag: Read<boolean> = (value, at) => typeof value === "boolean" ? value : wrong(at, "needs true or false");
const number: Read<number> = (value, at) => typeof value === "number" ? value : wrong(at, "needs a number");
const count: Read<number> = (value, at) => Number.isInteger(value) && value as number >= 0 ? value as number : wrong(at, "needs a whole number, 0 or more");
const json: Read<unknown> = (value, at) => value === undefined ? wrong(at, "is missing") : value;
const id: Read<string> = (value, at) => typeof value === "string" && /^[\w-]{1,40}$/.test(value) ? value : wrong(at, "needs an id of up to 40 letters without accents, digits, - or _");
const oneOf = <const T>(...choices: T[]): Read<T> => (value, at) => choices.includes(value as T) ? value as T : wrong(at, `needs one of: ${choices.join(", ")}`);
const maybe = <T>(read: Read<T>): Read<T | undefined> => (value, at) => value === undefined ? undefined : read(value, at);
const list = <T>(read: Read<T>, least = 0): Read<T[]> => (value, at) =>
  Array.isArray(value) && value.length >= least ? value.map((one, index) => read(one, `${at} ${index + 1}`)) : wrong(at, least ? "needs a list with at least one entry" : "needs a list");
const fields = <T>(readers: { [Name in keyof Required<T>]: Read<T[Name]> }): Read<T> => (value, at) => {
  if (!isObject(value)) return wrong(at, "needs an object");
  if (Object.keys(value).some((name) => !Object.hasOwn(readers, name))) return wrong(at, `has an unknown field. Known: ${Object.keys(readers).join(", ")}`);
  return Object.fromEntries(Object.entries<Read<unknown>>(readers).map(([name, read]) => [name, read(value[name], at ? `${at}, ${name}` : name)])) as T;
};
const named: Read<Record<string, unknown>> = (value, at) => isObject(value) ? value : wrong(at, "needs an object");
const values: Read<Values> = (value, at) => Object.values(named(value, at)).some((one) => typeof one === "object" && one !== null) ? wrong(at, "takes only text, numbers, true, false and null") : value as Values;
const address: Read<string> = (value, at) => typeof value === "string" && /^https?:$/.test(URL.parse(value)?.protocol ?? "") && URL.parse(value)!.href === `${URL.parse(value)!.origin}/` ? value : wrong(at, "needs an address such as http://127.0.0.1:3000, without a path");
/** One with an id, by which every message names it. */
const identified = <T extends { id: string }>(what: string, read: Read<T>): Read<T> => (value, at) => read(value, `${what} ${isObject(value) ? id(value.id, `${at}, id`) : wrong(at, "needs an object")}`);

const expected: Read<ExpectedFact> = (value, at) => {
  const one = fields<ExpectedFact>({ fact: text, value: maybe(number), unit: maybe(text), tolerance: maybe(number), also: maybe(list(text)) })(value, at);
  if (one.value === undefined && (one.unit !== undefined || one.tolerance !== undefined)) return wrong(at, "has a unit or a tolerance without a value");
  return (one.tolerance ?? 0) < 0 ? wrong(`${at}, tolerance`, "cannot be below 0") : one;
};
const call = { operation: text, arguments: named };
const asked: Read<Record<string, unknown>> = (value, at) => {
  const given = Object.values(named(value, at)).filter((one) => typeof one === "string" && one.startsWith("$"));
  return given.length && given.every((one) => one === "$question") ? value as Record<string, unknown> : wrong(at, 'needs "$question" as a value, and no other that starts with $');
};
const source = fields<EvidenceSource>({
  app: fields({ id: text, name: text, serverUrl: address }),
  revisions: fields({ ...call, when: values, id: text }),
  search: fields({ ...call, arguments: asked, ranked: text }),
  pictures: fields({ ...call, when: values }),
  budget: fields({ characters: count, pictures: count }),
});
const sources = (picture: Read<string>) => list(fields<StudyQuestion["sources"][number]>({ revision: text, title: text, page: text, picture: maybe(picture) }));
const chat = (picture: Read<string>) => identified("chat check", fields<ChatCheck>({
  id, kind: oneOf("unnamed", "named", "rewrite", "denied", "decision", "editions", "note"), text, screen: text, without: maybe(oneOf(true)),
  decided: maybe(fields({ project: text, name: text, content: text })), consults: oneOf("yes", "no", "either"), expects: list(expected, 1),
  sources: maybe(sources(picture)),
}));
const question = (picture: Read<string>) => identified("question", (value, at) => {
  const one = fields<StudyQuestion>({
    id, kind: oneOf("lookup", "calculation", "table", "figure", "premise", "missing"), heldOut: flag, text, expects: list(expected, 1),
    sources: sources(picture), verified: fields({ data: json, pictures: list(picture) }),
  })(value, at);
  return one.kind !== "missing" && !one.sources.length ? wrong(`${at}, sources`, "needs at least one entry") : one;
});

/**
 * Opens the private study in a folder that holds its study.json. Refuses a
 * folder that lies in a checkout or that other accounts can open. What is
 * frozen, captured, planned, allowed, answered or graded is written once.
 * `code` tells which code of Relay a paid run uses: this one, or that of a checkout.
 */
export function openStudy(folder: string, code: (checkout?: string) => Code = codeOf): Study {
  const file = (...name: string[]) => join(folder, ...name);
  if (!existsSync(file("study.json"))) refuse("missing", "There is no study.json in that folder.");
  const unsafe = unsafeFolderOf(file("study.json"), "the study's folder");
  if (unsafe) refuse("conflict", `${unsafe[0].toUpperCase()}${unsafe.slice(1)}`);
  const files = { reviews: file("reviews.json"), captured: file("captured.json"), lock: file("lock") };

  const load = <T>(name: string): T | undefined => existsSync(name) ? JSON.parse(readFileSync(name, "utf8")) as T : undefined;
  /** Writes a file whole or not at all. */
  function write(name: string, data: string | Buffer, put: (from: string, to: string) => void = renameSync) {
    const unfinished = `${name}.${randomUUID()}.new`;
    writeFileSync(unfinished, data, { mode: 0o600 });
    try { put(unfinished, name); } finally { rmSync(unfinished, { force: true }); }
  }
  const pretty = (data: unknown) => `${JSON.stringify(data, null, 2)}\n`;
  /** A link, unlike a rename, never takes the place of a file. */
  const once = (name: string, data: unknown) => write(name, pretty(data), linkSync);
  function keepPictures(pictures: Iterable<Buffer>) {
    mkdirSync(file("pictures-kept"), { recursive: true, mode: 0o700 });
    for (const picture of pictures) write(file("pictures-kept", nameOf(picture)), picture);
  }

  function draft(): Draft {
    const pictures = new Map<string, Buffer>(), inside = realpathSync(folder) + sep;
    const picture: Read<string> = (value, at) => {
      const name = text(value, at);
      const bytes = (() => {
        try {
          const path = realpathSync(file(name));
          return path.startsWith(inside) ? readFileSync(path) : undefined;
        } catch { return undefined; }
      })();
      if (bytes?.toString("latin1", 0, 8) !== "\x89PNG\r\n\x1a\n") return wrong(at, "needs the name of a PNG file in the study's folder");
      pictures.set(nameOf(bytes), bytes);
      return nameOf(bytes);
    };
    let written: unknown;
    try { written = JSON.parse(readFileSync(file("study.json"), "utf8")); }
    catch (error) {
      // Node's own message quotes the text.
      const [place] = /line \d+ column \d+/.exec((error as Error).message) ?? [];
      return refuse("invalid", `study.json is not valid JSON${place ? `: look at ${place}` : ""}.`);
    }
    const content = fields<StudyContent>({ questions: list(question(picture), 1), chats: list(chat(picture)), source })(written, "");
    const items = [...content.questions, ...content.chats], twice = items.find((one, index) => items.findIndex((other) => other.id === one.id) !== index);
    if (twice) return refuse("invalid", `study.json has the id ${twice.id} twice.`);
    const { id: evidence } = content.source.app, unseen = content.chats.find(({ screen, without }) => !["browser", "files", ...without ? [] : [evidence]].includes(screen));
    if (unseen) return refuse("invalid", `study.json, chat check ${unseen.id}, screen: needs browser, files or, where the chat may use it, the id of the app in source.`);
    const decided = load<Record<string, { stamp: string; decision: Decision }>>(files.reviews) ?? {}, { budget } = content.source, kept = frozen();
    return {
      ...content, pictures, ...kept ? { differs: differing(content, kept) } : {}, fingerprint: hash(JSON.stringify(content)),
      reviews: new Map(items.map((one) => {
        const stamp = hash(JSON.stringify(one));
        return [one.id, { stamp, decision: decided[one.id]?.stamp === stamp ? decided[one.id].decision : null }];
      })),
      overBudget: content.questions.filter(({ verified }) => charactersOf(verified.data) > budget.characters || verified.pictures.length > budget.pictures).map((one) => one.id),
    };
  }

  function versions(): Frozen[] {
    const all: Frozen[] = [];
    for (let kept: Frozen | undefined; (kept = load<Frozen>(file("frozen", `${all.length + 1}.json`))); all.push(kept)) {
      const { fingerprint, frozenAt: _, ...content } = kept;
      if (hash(JSON.stringify(content)) !== fingerprint) refuse("conflict", "The frozen study has been changed since the freeze, so nothing can use it.");
    }
    return all;
  }
  const frozen = () => versions().at(-1);

  /** Where a draft differs from what is frozen. */
  function differing(draft: StudyContent, kept: StudyContent): NonNullable<Draft["differs"]> {
    const facts: string[] = [], more = JSON.stringify(draft.source) === JSON.stringify(kept.source) ? [] : ["source"];
    const now = [...draft.questions, ...draft.chats], before = [...kept.questions, ...kept.chats], same = (one: object, other: object) => JSON.stringify(one) === JSON.stringify(other);
    if (!same(now.map(({ id }) => id), before.map(({ id }) => id))) more.push("which questions and chat checks there are");
    else now.forEach((one, index) => {
      if (!same({ ...one, expects: [] }, { ...before[index], expects: [] })) more.push(one.id);
      else if (!same(one.expects, before[index].expects)) facts.push(one.id);
    });
    const refusal = more.length ? `The study is frozen. Only what a right answer says can still be corrected, and study.json also differs in: ${more.join(", ")}. That needs a new study.`
      : facts.length ? undefined : "The study is frozen. To correct what a right answer says, change that in study.json first. Any other change needs a new study.";
    return { facts, ...refusal ? { refusal } : {} };
  }
  /** Once the study is frozen, a draft must be a correction. */
  function correctable({ differs }: Draft) {
    if (differs?.refusal) refuse("conflict", differs.refusal);
  }

  function captured(): Captured | undefined {
    const kept = load<Captured>(files.captured);
    return kept && !versions().some(({ fingerprint }) => fingerprint === kept.fingerprint) ? refuse("conflict", "The captured evidence belongs to another frozen study.") : kept;
  }

  const stored = (taken: Taken): Captured["questions"][number] => taken.state === "unavailable" ? taken
    : { ...taken, hash: hash(JSON.stringify(taken.answer)), evidence: { data: taken.evidence.data, pictures: taken.evidence.pictures.map(nameOf) } };

  function picture(name: string): Buffer {
    const kept = readFileSync(file("pictures-kept", name));
    return nameOf(kept) === name ? kept : refuse("conflict", "A kept picture has been changed, so nothing can use it.");
  }

  /** What the places are filled from, read once for as many as need it. */
  const material = () => ({ questions: new Map(frozen()!.questions.map((one) => [one.id, one])), taken: new Map(captured()!.questions.map((one) => [one.id, one])) });
  /** What the model gets for a place, or null where the app no longer has the question's source. */
  function given({ question: id, arm }: Pick<Place, "question" | "arm">, { questions, taken } = material()) {
    const question = questions.get(id)!, found = taken.get(id)!;
    if (arm === "B" && found.state === "unavailable") return null;
    const evidence = arm === "A" ? undefined : arm === "C" || found.state === "unavailable" ? question.verified : found.evidence;
    return { prompt: promptOf(question, evidence), pictures: (evidence?.pictures ?? []).map(picture), ...evidence ? { evidence } : {} };
  }
  /** Of its pictures the names, which are their hashes. */
  function contentOf(place: Pick<Place, "question" | "arm">, from: ReturnType<typeof material>) {
    const all = given(place, from);
    return all && hash(JSON.stringify([all.prompt, all.evidence?.pictures ?? []]));
  }

  /** All that a run of either kind does alike. `number` is the name of its folder. */
  function planned<Its extends Plan | ChatPlan>(plan: Its, number: string) {
    const at = (...name: string[]) => file("runs", number, ...name), underWay = new Set<string>();
    const place = (name: string) => at("places", `${name}.json`);
    type Noted = Omit<Outcome, "state"> & { state?: PlaceState };
    const outcome = ({ id, content }: Place | ChatPlace): Outcome => {
      const noted = load<Noted>(place(id));
      return noted ? { ...noted, state: noted.state ?? "broken off" } : { state: content === null ? "unavailable" : "not run", usd: 0 };
    };
    const outcomes = () => new Map(plan.places.map((one) => [one.id, outcome(one)]));

    const gradeFile = ({ id, question }: Place | ChatPlace, all: Frozen[], what: string) => at("grades", `${id}-${sinceOf(question, all)}-${what}.json`);
    function grades(version?: number) {
      const all = versions().slice(0, version);
      return new Map<string, Graded>(plan.places.filter((one) => outcome(one).text).map((one) =>
        [one.id, { ...load<Graded>(gradeFile(one, all, "verdict")), ...load<Graded>(gradeFile(one, all, "support")) }]));
    }

    /** Why the run cannot go on. `changed` names what else of it is no longer as planned. `codes`: each checkout that it uses, with its code when it was planned. */
    function blocked(changed: () => string | undefined, codes: Array<{ checkout?: string; code: string }>): string | undefined {
      const now = Object.values(plan.models).some(({ free }) => !free) ? codes.map((one) => ({ ...code(one.checkout), planned: one.code })) : [];
      const what = plan.fingerprint !== frozen()!.fingerprint ? "what a right answer says" : changed() ?? (now.some(({ trees, planned }) => trees !== planned) ? "Relay's code" : undefined);
      return what ? `Run ${plan.id} cannot go on, because ${what} changed since it was planned. Plan a new run by naming the models.` : now.some((one) => one.uncommitted) ? uncommitted : undefined;
    }

    const run = {
      plan, outcomes, underWay, grades, aiGrades: (version?: number) => of({ plan }, version),
      finish(name: string, { calls, ...how }: Ending) {
        underWay.delete(name);
        const noted = load<Noted>(place(name));
        if (!noted) return;
        if (noted.state) refuse("conflict", "This place has a result already.");
        if (calls) keepPictures(calls.flatMap(({ picture }) => picture ?? []));
        write(place(name), pretty({ ...noted, ...how, ...calls ? { calls: calls.map(({ picture, ...call }) => ({ ...call, ...picture ? { picture: nameOf(picture) } : {} })) } : {} } satisfies Noted));
      },
      grade(name: string, grade: { verdict: Verdict } | { support: Support }) {
        const now = grades(), one = plan.places.find(({ id }) => id === name), before = now.get(name);
        if (!one || !before) return refuse("missing", "There is no such answer.");
        if ("support" in grade && [...now.values()].some(({ verdict }) => !verdict)) refuse("conflict", "Every answer needs its verdict first.");
        if ("support" in grade ? before.support : before.verdict) refuse("conflict", "This was graded already, and a grade does not change.");
        once(gradeFile(one, versions(), "support" in grade ? "support" : "verdict"), grade);
      },
    };
    return {
      run, blocked,
      /** Where the run keeps its permissions and what its requests cost. */
      kept: {
        plan, outcomes, underWay,
        note(name: string, known: Pick<Outcome, "usd" | "tokens" | "ms"> | null) {
          if (!known) {
            underWay.delete(name);
            return rmSync(place(name));
          }
          const before = load<Noted>(place(name));
          if (!before) underWay.add(name);
          write(place(name), pretty({ at: new Date().toISOString(), ...before, ...known } satisfies Noted));
        },
        load: <T>(name: string) => load<T>(at(name)), once: (name: string, data: unknown) => once(at(name), data),
      },
    };
  }

  function openAnswers(plan: Plan, number = plan.id): StudyRun {
    const { run, kept, blocked } = planned(plan, number), obstacle = () => {
      const from = material();
      return blocked(() => plan.places.some((one) => contentOf(one, from) !== one.content) ? "what a model gets" : undefined, [plan]);
    };
    return { ...run, obstacle, given: (place) => given(place)!, ...permissionFor({
      ...kept, obstacle, sends: sends(frozen()!.source.app.name),
      estimate(models, paid) {
        const from = material();
        return exactly(models, paid.map((place) => ({ model: place.model, ...given(place as Place, from)! })));
      },
    }) };
  }

  function openChats(plan: ChatPlan, number = plan.id): ChatRun {
    let offered = plan.offered.hash;
    const { run, kept, blocked } = planned(plan, number), obstacle = () => blocked(() => offered === plan.offered.hash ? undefined : "what the app offers", [plan, ...plan.sides]);
    // A later run changes nothing of what this one is asked with.
    const before = plans().slice(0, Number(number) - 1).flatMap((one, index) => {
      const outcomes = one.kind === "chats" ? planned(one, String(index + 1)).run.outcomes() : new Map<string, Outcome>();
      return one.places.flatMap(({ id, model }) => outcomes.has(id) ? [{ model, ...outcomes.get(id)! }] : []);
    });
    return { ...run, obstacle, offers(now) { offered = now.hash; }, ...permissionFor({
      ...kept, obstacle, sends: chatSends(frozen()!.source.app.name), reads: plan.offered.reads,
      estimate: (models, paid) => roughly(models, paid.map(({ model }) => model), before),
    }) };
  }

  /** Of every run, the first one first, which is the one in folder 1. */
  function plans(): Array<Plan | ChatPlan> {
    const all: Array<Plan | ChatPlan> = [];
    for (let kept: Plan | ChatPlan | undefined; (kept = load(file("runs", String(all.length + 1), "run.json"))); all.push(kept));
    return all;
  }
  /** Writes a plan, which has the next number of all runs. */
  function keepPlan<Its extends Plan | ChatPlan>(models: Planned["models"], others: Code[], whole: (planned: Planned) => Its): Its {
    const now = code(), codes = [now, ...others];
    if (codes.some((one) => one.uncommitted) && Object.values(models).some(({ free }) => !free)) refuse("conflict", uncommitted);
    const id = String(plans().length + 1), longest = Object.fromEntries(Object.entries(models).map(([model, { provider }]) => [model, longestAnswer(provider)]));
    const plan = whole({ id, fingerprint: frozen()!.fingerprint, plannedAt: new Date().toISOString(), longestAnswer: longest, effort, models, code: now.trees });
    for (const name of ["places", "permissions", "grades"]) mkdirSync(file("runs", id, name), { recursive: true, mode: 0o700 });
    once(file("runs", id, "run.json"), plan);
    return plan;
  }
  const newId = () => randomBytes(8).toString("hex");

  /** The other process that a lock names, unless it has ended. */
  function holder(lock = files.lock): number | undefined {
    const pid = load<number>(lock);
    if (!pid || pid === process.pid) return undefined;
    try { process.kill(pid, 0); return pid; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM" ? pid : undefined; }
  }

  const runs = () => plans().flatMap((plan, index) => plan.kind === "answers" ? openAnswers(plan, String(index + 1)) : []);
  const chatRuns = () => plans().flatMap((plan, index) => plan.kind === "chats" ? openChats(plan, String(index + 1)) : []);
  const { of, ...ai } = aiGrading({ file, load, write: (name, data) => write(name, pretty(data)), once, versions, runs: () => [...runs(), ...chatRuns()] });

  return {
    draft, frozen, versions, captured, picture, runs, chatRuns, ai,
    held: () => holder() !== undefined,
    hold() {
      const busy = (pid: unknown) => refuse("conflict", `Another command (process ${pid}) is at work on this study. If there is none, delete the file named lock in the study's folder.`);
      const other = holder(), old = `${files.lock}.${randomUUID()}.new`;
      if (other) busy(other);
      if (existsSync(files.lock)) {
        // What an ended command left. Another command can have put its own there just now, which then goes back.
        renameSync(files.lock, old);
        const now = holder(old);
        if (now) linkSync(old, files.lock);
        rmSync(old);
        if (now) busy(now);
      }
      try { once(files.lock, process.pid); } catch { busy(load(files.lock)); }
      const release = () => { if (load(files.lock) === process.pid) rmSync(files.lock); };
      process.once("exit", release);
      return () => { process.off("exit", release); release(); };
    },
    plan(models, places) {
      const from = material();
      return openAnswers(keepPlan(models, [], (planned) => ({ ...planned, kind: "answers", places: places.map(({ question, arm, model }) => ({ id: newId(), question, arm, model, content: contentOf({ question, arm }, from) })) })));
    },
    planChats(models, sides, offered, places) {
      const codes = sides.map(({ checkout }) => code(checkout));
      return openChats(keepPlan(models, codes, (planned) => ({ ...planned, kind: "chats", sides: sides.map((side, index) => ({ ...side, code: codes[index].trees })), offered, places: places.map(({ question, side }) => ({ id: newId(), question, side, model: sides[side].model })) })));
    },
    review(id, stamp, decision) {
      const all = draft(), now = all.reviews.get(id);
      correctable(all);
      if (now?.stamp !== stamp) refuse("conflict", "study.json has changed since this page was loaded. Look at it again.");
      write(files.reviews, pretty({ ...load<object>(files.reviews), [id]: { stamp, decision } }));
    },
    freeze(fingerprint) {
      const all = draft(), { reviews, overBudget, pictures, questions, chats, source, fingerprint: now } = all;
      correctable(all);
      if (now !== fingerprint) refuse("conflict", "study.json has changed since this page was loaded. Look at it again.");
      if ([...reviews.values()].some(({ decision }) => decision !== "confirmed")) refuse("conflict", "Not everything is confirmed yet.");
      if (overBudget.length) refuse("conflict", `The verified material is over the budget in: ${overBudget.join(", ")}.`);
      keepPictures(pictures.values());
      mkdirSync(file("frozen"), { recursive: true, mode: 0o700 });
      const kept: Frozen = { fingerprint, frozenAt: new Date().toISOString(), questions, chats, source };
      once(file("frozen", `${versions().length + 1}.json`), kept);
      return kept;
    },
    keep(app, taken) {
      keepPictures(taken.flatMap((one) => one.state === "unavailable" ? [] : one.evidence.pictures));
      once(files.captured, {
        fingerprint: frozen()!.fingerprint, capturedAt: new Date().toISOString(),
        app: {
          manifest: hash(JSON.stringify(app.manifest)), operations: hash(JSON.stringify(app.operations)), revisions: app.revisions,
          extraction: "not reported by the app", index: "not reported by the app",
        },
        questions: taken.map(stored),
      } satisfies Captured);
    },
    differing(taken) {
      const before = new Map(captured()!.questions.map((one) => [one.id, JSON.stringify(one)]));
      return taken.filter((one) => JSON.stringify(stored(one)) !== before.get(one.id)).map((one) => one.id);
    },
  };
}
