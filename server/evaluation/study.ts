import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { OperationResult } from "../../shared/types.ts";
import { MemoryError } from "../memory/index.ts";
import { unsafeFolderOf } from "./private-folder.ts";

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

/** A private study in a folder of its own. A refusal is a MemoryError, with nothing in it that the study says. */
export interface Study {
  /** Reads and checks study.json. */
  draft(): Draft;
  /** Keeps what the user decided on what has this stamp. A change to it makes the decision void, and no other. */
  review(id: string, stamp: string, decision: Decision): void;
  /** Freezes the draft with this fingerprint, once. All must be confirmed. */
  freeze(fingerprint: string): Frozen;
  /** What every later step works with. Nothing that happens to study.json afterwards changes it. */
  frozen(): Frozen | undefined;
  /** Keeps the evidence for all questions, once. */
  keep(app: AppState, taken: Taken[]): void;
  captured(): Captured | undefined;
  /** The questions for which this is not what was captured. */
  differing(taken: Taken[]): string[];
  /** A picture of the frozen study or of the captured evidence, by its name there. */
  picture(name: string): Buffer;
}

const refuse = (kind: MemoryError["kind"], message: string): never => { throw new MemoryError(kind, message); };
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const nameOf = (picture: Buffer) => `${hash(picture)}.png`;
/** The characters of evidence that count against the budget. */
export const charactersOf = (data: unknown): number => JSON.stringify(data).length;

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
const chat = identified("chat check", fields<ChatCheck>({
  id, kind: oneOf("unnamed", "named", "rewrite", "denied", "decision", "editions", "note"), text, screen: text, without: maybe(oneOf(true)),
  decided: maybe(fields({ project: text, name: text, content: text })), consults: oneOf("yes", "no", "either"), expects: list(expected, 1),
}));
const question = (picture: Read<string>) => identified("question", (value, at) => {
  const one = fields<StudyQuestion>({
    id, kind: oneOf("lookup", "calculation", "table", "figure", "premise", "missing"), heldOut: flag, text, expects: list(expected, 1),
    sources: list(fields({ revision: text, title: text, page: text, picture: maybe(picture) })), verified: fields({ data: json, pictures: list(picture) }),
  })(value, at);
  return one.kind !== "missing" && !one.sources.length ? wrong(`${at}, sources`, "needs at least one entry") : one;
});

/**
 * Opens the private study in a folder that holds its study.json. Refuses a
 * folder that lies in a checkout or that other accounts can open. What is
 * frozen or captured is written once.
 */
export function openStudy(folder: string): Study {
  const file = (...name: string[]) => join(folder, ...name);
  if (!existsSync(file("study.json"))) refuse("missing", "There is no study.json in that folder.");
  const unsafe = unsafeFolderOf(file("study.json"), "the study's folder");
  if (unsafe) refuse("conflict", `${unsafe[0].toUpperCase()}${unsafe.slice(1)}`);
  const files = { reviews: file("reviews.json"), frozen: file("frozen", "1.json"), captured: file("captured.json") };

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
    const content = fields<StudyContent>({ questions: list(question(picture), 1), chats: list(chat), source })(written, "");
    const items = [...content.questions, ...content.chats], twice = items.find((one, index) => items.findIndex((other) => other.id === one.id) !== index);
    if (twice) return refuse("invalid", `study.json has the id ${twice.id} twice.`);
    const decided = load<Record<string, { stamp: string; decision: Decision }>>(files.reviews) ?? {}, { budget } = content.source;
    return {
      ...content, pictures, fingerprint: hash(JSON.stringify(content)),
      reviews: new Map(items.map((one) => {
        const stamp = hash(JSON.stringify(one));
        return [one.id, { stamp, decision: decided[one.id]?.stamp === stamp ? decided[one.id].decision : null }];
      })),
      overBudget: content.questions.filter(({ verified }) => charactersOf(verified.data) > budget.characters || verified.pictures.length > budget.pictures).map((one) => one.id),
    };
  }

  function frozen(): Frozen | undefined {
    const kept = load<Frozen>(files.frozen);
    if (!kept) return undefined;
    const { fingerprint, frozenAt: _, ...content } = kept;
    return hash(JSON.stringify(content)) === fingerprint ? kept : refuse("conflict", "The frozen study has been changed since the freeze, so nothing can use it.");
  }

  function captured(): Captured | undefined {
    const kept = load<Captured>(files.captured);
    return kept && kept.fingerprint !== frozen()?.fingerprint ? refuse("conflict", "The captured evidence belongs to another frozen study.") : kept;
  }

  const stored = (taken: Taken): Captured["questions"][number] => taken.state === "unavailable" ? taken
    : { ...taken, hash: hash(JSON.stringify(taken.answer)), evidence: { data: taken.evidence.data, pictures: taken.evidence.pictures.map(nameOf) } };

  return {
    draft, frozen, captured,
    review(id, stamp, decision) {
      if (frozen()) refuse("conflict", "The study is frozen.");
      const now = draft().reviews.get(id);
      if (now?.stamp !== stamp) refuse("conflict", "study.json has changed since this page was loaded. Look at it again.");
      write(files.reviews, pretty({ ...load<object>(files.reviews), [id]: { stamp, decision } }));
    },
    freeze(fingerprint) {
      const { reviews, overBudget, pictures, questions, chats, source, fingerprint: now } = draft();
      if (now !== fingerprint) refuse("conflict", "study.json has changed since this page was loaded. Look at it again.");
      if ([...reviews.values()].some(({ decision }) => decision !== "confirmed")) refuse("conflict", "Not everything is confirmed yet.");
      if (overBudget.length) refuse("conflict", `The verified material is over the budget in: ${overBudget.join(", ")}.`);
      if (existsSync(files.frozen)) refuse("conflict", "The study is frozen already.");
      keepPictures(pictures.values());
      mkdirSync(file("frozen"), { recursive: true, mode: 0o700 });
      const kept: Frozen = { fingerprint, frozenAt: new Date().toISOString(), questions, chats, source };
      once(files.frozen, kept);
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
    picture(name) {
      const kept = readFileSync(file("pictures-kept", name));
      return nameOf(kept) === name ? kept : refuse("conflict", "A kept picture has been changed, so nothing can use it.");
    },
  };
}
