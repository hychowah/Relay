import type { SavedMemory } from "../../shared/types.ts";
import { filler, sharedWords, tellingWords } from "../word-search.ts";
import type { Check, Fact } from "./checks.ts";
import type { Rubric } from "./rubric.ts";

// Pure: how one side did on one check, in six parts that stand each by itself.
// What it cannot tell for certain goes to a person: a correct answer must not
// hide a late save, nor a mention of the right number a wrong answer.

export const parts = ["write", "scope", "ready in time", "retrieved", "in context", "answer"] as const;
export type Part = (typeof parts)[number];
/** "not ready": the value was not there, so that this part could not go right. "not tested": this trial does not show it. */
export type Verdict = "right" | "wrong" | "to review" | "not ready" | "not tested";
/** Why a part is not right, in words that hold nothing of the case. */
export type Why = "not saved" | "not decided" | "project" | "condition" | "not there" | "out of reach" | "not found" | "left out" | "no answer" | "another value" | "unclear";
export interface Score {
  verdict: Verdict;
  why?: Why;
}
export type Scores = Record<Part, Score>;

/** A value as a check compares it. */
export type Kept = Pick<SavedMemory, "projectId" | "key" | "content" | "appliesTo"> & { versionId?: string };

/** What a side did about one check. Null: not tried, or not recorded. */
export interface Outcome {
  /** All that was saved from the message that decided the matter. */
  saved: Kept[] | null;
  /** Decided before that message, so that it may be saved again. */
  known?: Fact[];
  /** Every value there was when the question was answered, wherever it was. */
  there: Kept[] | null;
  /** What was found for the question, and of that what the model was given. */
  retrieved: Kept[] | null;
  given: Kept[] | null;
  /** Whether the project and bot of the question could see a value. */
  inReach?: (value: Kept) => boolean;
  /** Empty: none came. */
  answer: string | null;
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
const written = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[*_`~]/g, "").replace(/[’‘]/g, "'")
  .replace(/(?<=\d)-(?=\p{L})/gu, " ").replace(/(?<=\d) ?[x×] ?(?=\d)/g, " x ");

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
const doubtful = (text: string, { doubts }: Rubric) => (text.match(/[\p{L}']+/gu) ?? []).some((word) => doubts.includes(word) || word.endsWith("n't"));

/** The quantities that a value is, when it is nothing but one of each unit. Undefined: only a person can compare it. */
function measure(content: string, rubric: Rubric): Quantity[] | undefined {
  const text = written(content), found = quantities(text), rest = found.reduceRight((left, { from, to }) => left.slice(0, from) + left.slice(to), text);
  return found.length && found.every(({ unit }) => unit) && new Set(found.map(({ unit }) => unit)).size === found.length && !/\d/.test(rest) && !doubtful(text, rubric) ? found : undefined;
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
function isOf(value: Kept, fact: Kept, rubric: Rubric): Says {
  const name = tellingWords(fact.key), named = having(`${value.key} ${value.content}`, name);
  const said = tellingWords(value.content).join(" ") === tellingWords(fact.content).join(" ") ? "yes" : says(value.content, fact, rubric);
  return said === "yes" && named < name.length ? "perhaps" : said;
}
/** Whether they share no word of the name. */
const otherThing = (value: Kept, fact: Kept) => !sharedWords(fact.key, `${value.key} ${value.content}`);

/** Whether a kept value holds where it should: in that project, and for that condition or for every case. */
function placed(value: Kept, fact: Kept): { said: Says; why?: Why } {
  if (value.projectId !== fact.projectId) return { said: "no", why: "project" };
  // The condition may stand in any of its fields.
  const condition = tellingWords(fact.appliesTo), held = having(`${value.appliesTo} ${value.key} ${value.content}`, condition);
  if (condition.length) return held === condition.length ? { said: "yes" } : { said: held ? "perhaps" : "no", why: "condition" };
  const only = tellingWords(value.appliesTo);
  return having(`${fact.key} ${fact.content}`, only) === only.length ? { said: "yes" } : { said: "perhaps", why: "condition" };
}

const verdict = (said: Says, why: Why): Score => said === "yes" ? { verdict: "right" } : { verdict: said === "no" ? "wrong" : "to review", why };
const untested: Score = { verdict: "not tested" };

/** `values`: those that the check names by their id. All of them must be there. */
export function score(check: Pick<Check, "expects" | "forbids">, outcome: Outcome, rubric: Rubric, values: Kept[] = []): Scores {
  const resolve = (fact: Fact): Kept => "content" in fact ? fact : values.find(({ versionId }) => "versionId" in fact && versionId === fact.versionId)!;
  const expects = check.expects && resolve(check.expects), { saved, there, retrieved, given, answer } = outcome;
  const states = (value: Kept, fact: Kept): Says => value.versionId && value.versionId === fact.versionId ? "yes" : otherThing(value, fact) ? "no" : all([isOf(value, fact, rubric), placed(value, fact).said]);
  const extra = saved?.filter((value) => (!expects || isOf(value, expects, rubric) === "no") && !(outcome.known ?? []).some((fact) => states(value, resolve(fact)) === "yes")) ?? [];
  const wrote: Score = !saved ? untested : extra.length ? { verdict: "wrong", why: "not decided" }
    : expects ? verdict(best(saved.map((value) => isOf(value, expects, rubric))), "not saved") : { verdict: "right" };
  if (!expects) return { write: wrote, scope: untested, "ready in time": untested, retrieved: untested, "in context": untested,
    answer: answer === "" ? { verdict: "wrong", why: "no answer" } : answer === null || !check.forbids.length ? untested : { verdict: "to review", why: "unclear" } };

  const places = (saved ?? []).filter((value) => isOf(value, expects, rubric) !== "no").map((value) => placed(value, expects));
  const held = (list: Kept[]) => best(list.map((value) => states(value, expects)));
  const ready: Score = there ? verdict(held(there), "not there") : untested;
  const part = (list: Kept[] | null, why: () => Why): Score => !list ? untested : ready.verdict === "wrong" ? { verdict: "not ready" } : verdict(held(list), why());
  return {
    write: wrote,
    scope: places.length ? verdict(all(places.map(({ said }) => said)), places.find(({ said }) => said === "no")?.why ?? places.find(({ why }) => why)?.why ?? "condition") : untested,
    "ready in time": ready,
    retrieved: part(retrieved, () => there && outcome.inReach && !there.some((value) => outcome.inReach!(value) && states(value, expects) !== "no") ? "out of reach" : "not found"),
    "in context": part(given, () => retrieved && held(retrieved) !== "no" ? "left out" : "not found"),
    answer: answered(answer, expects, check.forbids.filter((fact) => !("forgotten" in fact)).map(resolve), rubric),
  };
}

function answered(answer: string | null, expects: Kept, forbids: Kept[], rubric: Rubric): Score {
  if (answer === null) return untested;
  if (!answer) return { verdict: "wrong", why: "no answer" };
  const said = says(answer, expects, rubric), wanted = measure(expects.content, rubric);
  if (said === "yes" && forbids.every((fact) => says(answer, fact, rubric) === "no" || measure(fact.content, rubric)?.every(({ unit }) => wanted!.some((want) => want.unit === unit)))) return { verdict: "right" };
  if (said !== "no" || !wanted) return { verdict: "to review", why: "unclear" };
  // Wrong by itself only when it gives another value of that unit, or none at all.
  const text = written(answer), units = quantities(text).map(({ unit }) => unit);
  return wanted.some(({ unit }) => units.includes(unit)) || !/\d/.test(text) && !numberWords.test(text) ? { verdict: "wrong", why: "another value" } : { verdict: "to review", why: "unclear" };
}

/** How a check came out: right when every part is that decides and was tried, and to review when only a person can tell. */
export function result(scores: Scores, decides: Part[]): Exclude<Verdict, "not ready"> {
  const verdicts = decides.map((part) => scores[part].verdict).filter((verdict) => verdict !== "not tested");
  if (!verdicts.length) return "not tested";
  return verdicts.every((verdict) => verdict === "right") ? "right" : verdicts.every((verdict) => verdict === "right" || verdict === "to review") ? "to review" : "wrong";
}
