import type { SavedMemory } from "../../shared/types.ts";
import { bare, filler, plain, sharedWords, tellingWords } from "../word-search.ts";
import type { Check, Fact } from "./checks.ts";
import type { Had } from "./replay.ts";
import type { Rubric } from "./rubric.ts";

// Pure: how one side did on one check, in six parts that stand each by itself.
// What it cannot tell for certain goes to a person: a correct answer must not
// hide a late save, nor a mention of the right number a wrong answer. Apart from
// that, `measured` tells what it took to give the model what a check needs.

export const parts = ["write", "scope", "ready in time", "retrieved", "in context", "answer"] as const;
export type Part = (typeof parts)[number];
/**
 * "not ready": the value was not there, and "out of reach": it was, but only
 * where the question could not see it, so that this part could not go right.
 * "not tested": this trial does not show it.
 */
export type Verdict = "right" | "wrong" | "to review" | "not ready" | "out of reach" | "not tested";
/** Why a part is not right, in words that hold nothing of the case. */
export type Why = "not saved" | "not decided" | "project" | "condition" | "not there" | "not found" | "left out" | "no answer" | "another value" | "unclear";
export interface Score {
  verdict: Verdict;
  why?: Why;
}
export type Scores = Record<Part, Score>;

/** A value as a check compares it. */
export type Kept = Pick<SavedMemory, "projectId" | "key" | "content" | "appliesTo"> & { versionId?: string };

/** A value that was found, whose project or condition may not be known. */
export type Known = Pick<Kept, "key" | "content" | "versionId"> & Partial<Kept>;

/** What a side did about one check. Null: not tried, or not recorded. */
export interface Outcome {
  /** All that was saved from the message that decided the matter. */
  saved: Kept[] | null;
  /** Decided before that message, so that it may be saved again. */
  known?: Fact[];
  /** Every value there was when the question was answered, wherever it was. */
  there: Kept[] | null;
  /** What was found for the question, and of that what the model was given. */
  retrieved: Known[] | null;
  given: Known[] | null;
  /** What of that came by which reading. Only where that is recorded. */
  had?: Had<Known>;
  /** Whether the project and bot of the question could see a value. */
  inReach?: (value: Kept) => boolean;
  /** Empty: none came. */
  answer: string | null;
  /** The name of the project that the expected value belongs to, which an answer may say. */
  project?: string;
}

/** "perhaps": only a person can tell. */
type Says = "yes" | "no" | "perhaps";
const all = (said: Says[]): Says => said.includes("no") ? "no" : said.includes("perhaps") ? "perhaps" : "yes";
const best = (said: Says[]): Says => said.includes("yes") ? "yes" : said.includes("perhaps") ? "perhaps" : "no";

interface Quantity {
  number: number;
  /** Empty when none is written. */
  unit: string;
  from: number;
  to: number;
}
const longUnits: Record<string, string> = { millimetre: "mm", millimeter: "mm", centimetre: "cm", centimeter: "cm", percent: "%", degree: "°" };
const numberWords = /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|half)\b/;

/** Without what only changes how it looks: "**18 mm**", "18-mm". */
const written = (text: string) => cased(text).toLowerCase();
const cased = (text: string) => text.normalize("NFKC").replace(/[*_`~]/g, "").replace(/[’‘]/g, "'")
  .replace(/(?<=\d)-(?=\p{L})/gu, " ").replace(/(?<=\d) ?[xX×] ?(?=\d)/g, " x ");

/** The numbers of a written text as whole quantities, so that 118 mm and 18.5 mm are not 18 mm, and 18.0 mm is. In "18 to 20 mm" both are in mm. */
function quantities(text: string): Quantity[] {
  const found = [...text.matchAll(/(?<![\p{L}\d.,])((?<![^\s(])[-−])?(\d{1,3}(?:,\d{3})+(?![\d,])|\d+)(?:[.,](\d+))?(?: ?([\p{L}µ°Ω%]+\d?(?:[/·]\p{L}+\d?)*))?/gu)].map((match): Quantity => {
    const [whole, sign, digits, decimals, word = ""] = match, name = word.replace(/s$/, ""), unit = longUnits[name] ?? word;
    const isUnit = Object.hasOwn(longUnits, name) || word !== "x" && !filler.has(word) && /^\p{L}{0,3}(?!\p{L})/u.test(unit);
    const to = match.index + whole.length - (isUnit ? 0 : word.length);
    return { number: Number(`${sign ? "-" : ""}${digits.replaceAll(",", "")}.${decimals ?? 0}`), unit: isUnit ? unit : "", from: match.index, to };
  });
  for (let index = found.length - 2; index >= 0; index--)
    if (!found[index].unit && /^\s*(?:[-–—/,x±]|\+\/-|to|or|and)\s*$/.test(text.slice(found[index].to, found[index + 1].from))) found[index].unit = found[index + 1].unit;
  return found;
}

/** Whether a word of the text puts what it says in doubt. */
const doubtful = (text: string, { doubts }: Rubric) => (written(text).match(/[\p{L}']+/gu) ?? []).some((word) => doubts.includes(word) || word.endsWith("n't"));

/** Whether neither of two texts has a doubt that the other lacks. Their telling words would not show it, since they lack "not", so one with a doubt must be the same word for word. */
const alike = (a: string, b: string, rubric: Rubric) => !doubtful(a, rubric) && !doubtful(b, rubric) || bare(plain(a)) === bare(plain(b));

/** The quantities that a value is, when it is nothing but one of each unit. Undefined: only a person can compare it. */
function measure(content: string, rubric: Rubric): Quantity[] | undefined {
  const text = written(content), found = quantities(text), rest = found.reduceRight((left, { from, to }) => left.slice(0, from) + left.slice(to), text);
  return found.length && found.every(({ unit }) => unit) && new Set(found.map(({ unit }) => unit)).size === found.length && !/\d/.test(rest) && !doubtful(text, rubric) ? found : undefined;
}

/** Whether a number of a text may be another than `quantities` reads. `written` takes out a "~" and joins "2*4" and "10³", and a dash before a number can be a minus: "- 18 mm", "-(18 mm)". */
function unclearNumber(raw: string): boolean {
  const text = written(raw), found = quantities(text);
  return /~|\d[*_`]+[.,]?\d/.test(raw.normalize("NFKC")) || /\d[⁰¹²³⁴-⁹]/.test(raw) || found.some(({ from }, index) => /[-−–—]/.test(text.slice(found[index - 1]?.to ?? 0, from).split(/[\p{L}\d]/u).at(-1)!));
}

/**
 * Whether an answer says the value and nothing that is not known. Apart from
 * neutral words it must be made of these alone, each whole and in its own
 * order: the value's quantities, its name, its condition, the name of its
 * project, and the value as it was kept. A part can say another thing: "avoid"
 * of "gap to avoid", or "for production" of "before production". A value that
 * says more than those, as "at most 20 mm" does, must be said as it was kept.
 * A name with an unclear number, as "at 18–22 °C", is not known.
 */
function saysOnly(answer: string, expects: Kept, project: string, rubric: Rubric): boolean {
  const wanted = measure(expects.content, rubric);
  if (!wanted || [answer, expects.content].some(unclearNumber) || answer.normalize("NFKC").includes("?") || doubtful(answer, rubric)) return false;
  const words = (part: string) => part.split(/[\s.,;:!()"“”–—-]+/).map((word) => word.replace(/'s$/, "")).filter((word) => word && !rubric.neutral.includes(word));
  // A unit keeps its capitals here, since mPa is not MPa.
  const amount = (capitals: string, { number, unit, from, to }: Quantity) => {
    const own = capitals.slice(from, to).replace(/^[^\p{L}°Ω%]+/u, "");
    return `${number} ${own.toLowerCase() === unit ? own : unit}`;
  };
  const parts = (whole: string) => {
    const text = written(whole), found = quantities(text), capitals = cased(whole);
    return [...found.flatMap((one, index) => [...words(text.slice(found[index - 1]?.to ?? 0, one.from)), amount(capitals, one)]), ...words(text.slice(found.at(-1)?.to ?? 0))];
  };
  const madeOf = (said: string[], known: string[][]) => {
    // Each place once, since a model that is stuck says the same a hundred times.
    const reached = new Set([0]);
    said.forEach((_, at) => { if (reached.has(at)) for (const one of known) if (one.every((part, index) => part === said[at + index])) reached.add(at + one.length); });
    return reached.has(said.length);
  };
  const said = parts(answer), kept = parts(expects.content), amounts = wanted.map((one) => amount(cased(expects.content), one)), about = [expects.key, expects.appliesTo, project].filter((name) => !unclearNumber(name)).map(parts);
  return amounts.every((one) => said.includes(one)) && madeOf(said, [...about, kept, ...madeOf(kept, [...about, ...amounts.map((one) => [one])]) ? amounts.map((one) => [one]) : []]);
}

/**
 * Whether a text says a value. "yes" in two cases only: it has no other
 * quantity of that unit, or the clause with the value names the condition for
 * which the value holds. Nothing around the value may put it in doubt.
 */
function says(raw: string, { content, appliesTo }: Kept, rubric: Rubric): Says {
  const wanted = measure(content, rubric);
  if (!wanted) return sharedWords(raw, content) ? "perhaps" : "no";
  const text = written(raw), found = quantities(text), is = (a: Quantity) => (b: Quantity) => a.number === b.number && a.unit === b.unit;
  if (!wanted.every((want) => found.some(is(want)))) return wanted.some((want) => found.some(({ number }) => number === want.number)) ? "perhaps" : "no";
  const others = found.filter((quantity) => wanted.some((want) => want.unit === quantity.unit && want.number !== quantity.number));
  const condition = tellingWords(appliesTo);
  let named = false;
  for (const { start, end, asks } of sentences(text)) {
    const clauses = clausesOf(text, start, end), numbered = clauses.map(({ from, to }) => /\d/.test(text.slice(from, to)));
    for (const hit of found.filter((quantity) => quantity.from >= start && quantity.from < end && wanted.some(is(quantity)))) {
      const at = clauses.findIndex(({ to }) => hit.from < to);
      // What stands beside it without a number of its own goes with it: "it is not, as you say, 18 mm".
      let first = at, last = at;
      while (first > 0 && !numbered[first - 1]) first--;
      while (last < clauses.length - 1 && !numbered[last + 1]) last++;
      if (asks || doubtful(text.slice(clauses[first].from, clauses[last].to), rubric)) return "perhaps";
      const { from, to } = clauses[at], before = at > 0 && !numbered[at - 1] ? text.slice(clauses[at - 1].from, from).trim() : "";
      const words = tellingWords(`${/^(for|as for|on|in|with) /.test(before) ? before : ""} ${text.slice(from, to)}`);
      if (condition.length && condition.every((word) => words.includes(word)) && !others.some((other) => other.from >= from && other.from < to)) named = true;
    }
  }
  return !others.length || named ? "yes" : "perhaps";
}

function sentences(text: string): Array<{ start: number; end: number; asks: boolean }> {
  return [...text.matchAll(/(?:[^.!?;\n]|[.](?=\S))+[.!?;\n]*/g)].map((match) => ({ start: match.index, end: match.index + match[0].length, asks: match[0].includes("?") }));
}
function clausesOf(text: string, start: number, end: number): Array<{ from: number; to: number }> {
  // A comma within a number parts nothing.
  const cuts = [...text.slice(start, end).matchAll(/,(?!\d)|[:()–—]| - |\b(?:and|but|while|whereas|though|although)\b/g)].map((match) => start + match.index);
  return [start, ...cuts].map((from, index) => ({ from, to: cuts[index] ?? end }));
}

/** How many of these words the text has. */
const having = (text: string, words: string[]) => { const own = tellingWords(text); return words.filter((word) => own.includes(word)).length; };

/** Whether a kept value says what a check expects, wherever it is. The same number can be of another thing, which its name tells. */
function isOf(value: Known, fact: Kept, rubric: Rubric): Says {
  const name = tellingWords(fact.key), named = having(`${value.key} ${value.content}`, name);
  // The telling words have no minus sign, which the numbers have.
  const [a, b] = [value.content, fact.content].map((text) => JSON.stringify([tellingWords(text), quantities(written(text)).map(({ number }) => number)]));
  const said = a === b ? "yes" : says(value.content, fact, rubric);
  return said === "yes" && (named < name.length || !alike(value.content, fact.content, rubric)) ? "perhaps" : said;
}
/** Whether they share no word of the name. */
const otherThing = (value: Known, fact: Kept) => !sharedWords(fact.key, `${value.key} ${value.content}`);

const fieldsOf = ({ appliesTo = "", key, content }: Known) => `${appliesTo} ${key} ${content}`;
/** Whether a kept value holds where it should: in that project, and for that condition or for every case. */
function placed(value: Known, fact: Kept, rubric: Rubric): { said: Says; why?: Why } {
  if (value.projectId === undefined) return { said: "perhaps", why: "project" };
  if (value.projectId !== fact.projectId) return { said: "no", why: "project" };
  if (value.appliesTo === undefined) return { said: "perhaps", why: "condition" };
  // The condition may stand in any of its fields.
  const [own, wanted] = [value, fact].map(fieldsOf), condition = tellingWords(fact.appliesTo), held = having(own, condition);
  if (condition.length && held < condition.length) return { said: held ? "perhaps" : "no", why: "condition" };
  if (!alike(own, wanted, rubric)) return { said: "perhaps", why: "condition" };
  if (condition.length) return { said: "yes" };
  const only = tellingWords(value.appliesTo);
  return having(`${fact.key} ${fact.content}`, only) === only.length ? { said: "yes" } : { said: "perhaps", why: "condition" };
}

const verdict = (said: Says, why: Why): Score => said === "yes" ? { verdict: "right" } : { verdict: said === "no" ? "wrong" : "to review", why };
const untested: Score = { verdict: "not tested" };

/** A check's own facts as values. `values`: those that it names by their id. */
const among = (values: Kept[]) => (fact: Fact): Kept => "content" in fact ? fact : values.find(({ versionId }) => "versionId" in fact && versionId === fact.versionId)!;
/** Whether a value is the one of a fact: what it says, of what, and where it holds. */
const matches = (value: Known, fact: Kept, rubric: Rubric): Says =>
  value.versionId && value.versionId === fact.versionId ? "yes" : otherThing(value, fact) ? "no" : all([isOf(value, fact, rubric), placed(value, fact, rubric).said]);

/** `values`: those that the check names by their id. All of them must be there. */
export function score(check: Pick<Check, "expects" | "forbids">, outcome: Outcome, rubric: Rubric, values: Kept[] = []): Scores {
  const resolve = among(values);
  const expects = check.expects && resolve(check.expects), { saved, there, retrieved, given, answer } = outcome;
  const states = (value: Known, fact: Kept) => matches(value, fact, rubric);
  /** Whether a value had been decided before. Only a doubt leaves that open, and not where it gives another number. */
  const wasKnown = (value: Kept): Says => best((outcome.known ?? []).map(resolve).map((fact) => {
    const said = states(value, fact), wanted = measure(fact.content, rubric) ?? [];
    const another = quantities(written(value.content)).some(({ unit, number }) => wanted.some((want) => want.unit === unit && want.number !== number));
    return said === "perhaps" && (another || !doubtful(fieldsOf(value), rubric)) ? "no" : said;
  }));
  const decided = all((saved ?? []).filter((value) => !expects || isOf(value, expects, rubric) === "no").map(wasKnown));
  const kept = expects && saved ? best(saved.map((value) => isOf(value, expects, rubric))) : "yes";
  const wrote: Score = !saved ? untested : decided === "no" || kept === "yes" ? verdict(decided, "not decided") : verdict(kept, "not saved");
  if (!expects) return { write: wrote, scope: untested, "ready in time": untested, retrieved: untested, "in context": untested,
    answer: answer === "" ? { verdict: "wrong", why: "no answer" } : answer === null || !check.forbids.length ? untested : { verdict: "to review", why: "unclear" } };

  const places = (saved ?? []).filter((value) => isOf(value, expects, rubric) !== "no").map((value) => placed(value, expects, rubric));
  const held = (list: Known[]) => best(list.map((value) => states(value, expects)));
  /** Whether it is the value but for its project, as one that was saved in the wrong one. */
  const isElsewhere = (value: Kept) => states({ ...value, projectId: expects.projectId }, expects) === "yes";
  const found = new Set([...retrieved ?? [], ...given ?? []].flatMap(({ versionId }) => versionId ?? []));
  const inReach = (value: Kept) => !outcome.inReach || outcome.inReach(value) || found.has(value.versionId!), near = there && held(there.filter(inReach));
  const part = (list: Known[] | null, why: Why): Score => {
    if (!list) return untested;
    if (near === "no") return { verdict: there!.some((value) => !inReach(value) && isElsewhere(value)) ? "out of reach" : "not ready" };
    const said = held(list);
    // Nobody can miss for certain what was only perhaps there.
    return said === "perhaps" || said === "no" && near === "perhaps" ? { verdict: "to review", why: "unclear" } : verdict(said, why);
  };
  return {
    write: wrote,
    scope: places.length ? verdict(all(places.map(({ said }) => said)), places.find(({ said }) => said === "no")?.why ?? places.find(({ why }) => why)?.why ?? "condition") : untested,
    "ready in time": there ? verdict(held(there), there.some(isElsewhere) ? "project" : "not there") : untested,
    retrieved: part(retrieved, "not found"),
    "in context": part(given, retrieved && held(retrieved) !== "no" ? "left out" : "not found"),
    answer: answered(answer, expects, outcome.project ?? "", rubric),
  };
}

/** What it took to give the model what a check needs. It decides nothing. */
export interface Measured {
  /** How many memories the model had, each once. An earlier or planned value is part of its memory. */
  memories: number;
  characters: number;
  /** How long memory took to give them. */
  ms: number;
  /** How many other values it had that are called the same as the needed one, or that the check forbids. That need be no fault: a general value and an exception to it can both belong there. */
  conflicting: number;
  /** Each reading that has the needed value for certain: the place of its memory, from 1, among so many. */
  places: Array<{ by: Had["readings"][number]["by"]; at: number; of: number }>;
}

/** Undefined where it is not recorded what the model had. `values`: as for `score`. */
export function measured(check: Pick<Check, "expects" | "forbids">, { had }: Pick<Outcome, "had">, rubric: Rubric, values: Kept[] = []): Measured | undefined {
  if (!had) return undefined;
  const resolve = among(values), expects = check.expects && resolve(check.expects), forbids = check.forbids.filter((fact) => !("forgotten" in fact)).map(resolve);
  const memoryOf = ({ projectId, key, appliesTo }: Known) => JSON.stringify([projectId, plain(key), appliesTo && plain(appliesTo)]);
  const memories = (list: Known[]) => [...new Set(list.map(memoryOf))], name = (value: Known) => tellingWords(value.key).toSorted().join(" ");
  const isNeeded = (value: Known) => expects !== null && matches(value, expects, rubric) === "yes";
  /** Whether a value for certain is not what is expected: it says so, or both are known by their ids. */
  const isOther = (value: Known, fact: Kept) => { const said = isOf(value, fact, rubric); return said === "no" || said === "perhaps" && !!value.versionId && !!fact.versionId && value.versionId !== fact.versionId; };
  const conflicts = (value: Known) => expects !== null && name(value) === name(expects) && isOther(value, expects) || !isNeeded(value) && forbids.some((fact) => matches(value, fact, rubric) === "yes");
  const given = had.readings.flatMap((reading) => reading.given);
  return {
    memories: memories(given).length, characters: had.characters, ms: had.ms,
    conflicting: new Set(given.filter(conflicts).map((value) => value.versionId ?? JSON.stringify([memoryOf(value), value.content]))).size,
    places: had.readings.flatMap(({ by, given }) => {
      const needed = given.find(isNeeded), all = memories(given);
      return needed ? { by, at: all.indexOf(memoryOf(needed)) + 1, of: all.length } : [];
    }),
  };
}

function answered(answer: string | null, expects: Kept, project: string, rubric: Rubric): Score {
  if (answer === null) return untested;
  if (!answer) return { verdict: "wrong", why: "no answer" };
  if (saysOnly(answer, expects, project, rubric)) return { verdict: "right" };
  const wanted = measure(expects.content, rubric), text = written(answer), found = quantities(text);
  if (!wanted || found.some(({ number }) => wanted.some((want) => want.number === number))) return { verdict: "to review", why: "unclear" };
  // Wrong by itself only when it gives another value of that unit, or none at all.
  const units = found.map(({ unit }) => unit);
  return wanted.some(({ unit }) => units.includes(unit)) || !/\d/.test(text) && !numberWords.test(text) ? { verdict: "wrong", why: "another value" } : { verdict: "to review", why: "unclear" };
}

/**
 * How a check came out: the worst of the parts that decide and were tried. "not
 * ready" and "out of reach" are no fault of theirs. An answer says nothing more
 * where the value could not be given: when it is wrong that is why, and when it
 * is right it came from elsewhere.
 */
export function result(scores: Scores, decides: Part[]): Verdict {
  const kept = decides.includes("in context") && ["not ready", "out of reach"].includes(scores["in context"].verdict);
  const verdicts = decides.filter((part) => !kept || part !== "answer").map((part) => scores[part].verdict).filter((verdict) => verdict !== "not tested");
  if (!verdicts.length) return "not tested";
  return (["wrong", "not ready", "out of reach", "to review"] as const).find((verdict) => verdicts.includes(verdict)) ?? "right";
}
