/** Text as searches and quote checks compare it: one form of each character, lowercase, straight quotes, single spaces. */
export const plain = (text: string) => text.normalize("NFKC").toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/**
 * The `items` that someone means by quoting them: those that are `words` or,
 * when none is, those that hold them. Only when nothing fits are marks such as
 * those of **bold** left out, as a quote often lacks them. None when nothing
 * fits even so. Undefined when different texts fit, so the quote does not tell
 * which is meant.
 */
export function quoting<T>(words: string, items: T[], textOf: (item: T) => string): T[] | undefined {
  for (const read of [plain, (text: string) => plain(text.replace(/[*_`]/g, ""))]) {
    const quote = read(words), holding = quote ? items.filter((item) => read(textOf(item)).includes(quote)) : [];
    const exact = holding.filter((item) => read(textOf(item)) === quote), fits = exact.length ? exact : holding;
    if (fits.length) return new Set(fits.map((item) => plain(textOf(item)))).size > 1 ? undefined : fits;
  }
  return [];
}

/** Chinese and Japanese, which are written without spaces between words. */
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu;
const edges = /^[.,;:!?()[\]{}"'`。、「」『』]+|[.,;:!?()[\]{}"'`。、「」『』]+$/g;

/**
 * What a query looks for: each word whole, so part numbers, units and code
 * names stay as written, and each run of Chinese or Japanese as its
 * overlapping pairs of characters, so it matches text that spaces it another way.
 */
export function searchTerms(query: string): string[] {
  const text = plain(query);
  const words = text.replace(unspaced, " ").split(" ").map((word) => word.replace(edges, ""));
  const pairs = (text.match(unspaced) ?? []).flatMap((run) => {
    const characters = [...run];
    return characters.length < 3 ? [run] : characters.slice(1).map((character, index) => characters[index] + character);
  });
  return [...new Set([...words, ...pairs])].filter(Boolean);
}

/** Words too common to tell what a line is about. */
const filler = new Set("a an and are at be by do for from in is it not of on or the to use used we with".split(" "));
/**
 * The words of `text` apart from any marks, with a number and its unit as one
 * word: "**Housing:** 18 mm" is housing and 18mm, and M3 stays m3.
 */
const tellingWords = (text: string) => {
  const joined = plain(text).replace(/(?<![\p{L}\d])(\d+(?:[.,/-]\d+)*) (\p{L}{1,3})(?![\p{L}\d])/gu,
    (all, number, unit) => filler.has(unit) ? all : number + unit);
  const words = joined.match(/\d+(?:[.,/-]\d+)*[\p{Script=Latin}\p{Script=Greek}]*|\p{Script=Latin}+\d*|\p{L}+/gu) ?? [];
  return searchTerms(words.join(" ")).filter((word) => !filler.has(word));
};

/** How many telling words two texts share. */
export function sharedWords(a: string, b: string): number {
  const words = new Set(tellingWords(a));
  return tellingWords(b).filter((word) => words.has(word)).length;
}

/** Words without any marks, as they are written. */
const bare = (text: string) => ` ${text.replace(/[^\p{L}\d]+/gu, " ").trim()} `;

/** One spelling of numbers, for a value and a text that may say it: "Ø18 mm" as 18 mm, "1,200" as 1200, ".05" as 0.05, "4 x M4" as 4×M4. Lines stay. */
const spelled = (text: string) => text.normalize("NFKC")
  .replace(/(?<!\p{L})[ØøΦφ⌀∅] ?(?=\.?\d)/gu, " ")
  .replace(/(?<![\p{L}\d.,])[1-9]\d{0,2}(?:,\d{3})+(?!,?\d)/gu, (number) => number.replaceAll(",", ""))
  .replace(/(?<![\p{L}\d.])\.(?=\d)/gu, "0.")
  .replace(/(?<=\d) ?(?:%|percent\b)/giu, " pct ")
  .replace(/(?<=\d) ?°(?! ?[cf]\b)/giu, " deg ")
  .replace(/(?<=\d)(?: [x×] |[x×] ?)(?=\d|\p{L}+-?\d)/giu, "×");
/** A number, or a time, a fraction or a decimal comma as one. */
const numeral = /\d+(?::\d+)+|\d[,/]\d+(?!\d|[.,/]\d)|\d+(?:\.\d+)*/u.source;
/** The parts of a spelled text in order, a number apart from its unit: 18mm is 18 and mm, M3 is m3, 7075-T6 is 7075 and t6, 1/2, 2,5 and 10:30 are one. */
const part = new RegExp(`${numeral}|\\p{Script=Latin}+(?:\\d+(?:\\.\\d+)*)?|[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー]|\\p{L}+`, "gu");
const parts = (text: string): string[] => plain(text).match(part) ?? [];
const telling = (text: string) => parts(text).filter((part) => !filler.has(part));
const row = (words: string[]) => ` ${words.join(" ")} `;

/**
 * What of a value tells it anywhere, each as its parts: a number with its unit,
 * a part number such as M3, or as a whole AB-1234, 7075-T6 and M4x10, a date,
 * a time or 20x18, and without a unit a fraction, a version such as 2.1.3 and a
 * number from 100 on. A year is none, nor are "2nd" and "3D".
 */
function quantitiesOf(content: string, amount = false): string[][] {
  const unit = /^[ -]?(\p{L}{1,3})(?![\p{L}\d])/u, ends = (rest: string) => !/[\p{L}\d]/u.test(rest);
  // "5 A" and "3 in" are quantities too, but not the 5 of "5 in the box".
  const unitIn = (rest: string) => { const [all, name] = unit.exec(rest) ?? []; return name && (!filler.has(name.toLowerCase()) || name === "A" || ends(rest.slice(all!.length))) ? name : undefined; };
  const measured = [...content.matchAll(new RegExp(`(?<![\\p{Script=Latin}\\d.]|\\d:)(?:${numeral})`, "gu"))].flatMap(({ 0: number, index }) => {
    const name = unitIn(content.slice(index + number.length));
    return name ? [`${number} ${name}`] : [];
  });
  const named = [...content.matchAll(/[\p{Script=Latin}\p{Script=Greek}\d]+(?:(?:[.×-]|(?<=\d)[,:/](?=\d))[\p{Script=Latin}\p{Script=Greek}\d]+)*/gu)].flatMap(({ 0: chunk, index }) => {
    // The M4 of "4x M4" and the IP67 of "IP67-rated".
    const core = chunk.replace(/(?:-\p{L}+)*-\p{L}{4,}$/u, "").replace(/^\d+×(?=\p{L})/u, "");
    if (/\p{L}/u.test(core)) return /\d/.test(core) ? [core] : [];
    return /\d-\d+-\d|\d[:×]\d/.test(core) || /^(\d{3,}(\.\d+)?|\d+\.\d{3,}|\d+(\.\d+){2,}|\d\/\d+)$/.test(core) && (amount || !/^(19|20)\d\d$/.test(core)) && !unitIn(content.slice(index + chunk.length)) ? [core] : [];
  });
  return [...measured, ...named].filter((name) => !/^(\d+ ?(st|nd|rd|th)|[23] ?d)$/i.test(name)).map(parts);
}

/**
 * Whether a text of any length says what a value says of its name: one of its
 * quantities, such as 18 mm, all of its words in a row, a line that plainly
 * says it or, without a quantity, a line with most of its words that the name
 * lacks. It would rather take one that does not: 118 mm is another quantity,
 * but the 18 mm of another thing counts. A value that is only a number below
 * 100, or only common words such as "on" and not all in capitals, must stand in
 * a line with a word of the name, or with `unnamed` anywhere.
 */
export const mentions = (text: string, value: { key: string; content: string }, unnamed = false): boolean => says(spelled(text), spelledValue(value), unnamed);

/** `amount`: a number such as 2000 in it was written as $2000 or 2,000, so it is no year. */
interface Spelled { key: string; content: string; words?: string; amount: boolean }
const spelledValue = ({ key, content, words }: { key: string; content: string; words?: string }): Spelled =>
  ({ key: spelled(key), content: spelled(content), words: words && spelled(words), amount: /[$€£¥] ?\d|\d,\d{3}/.test(content) });

function says(text: string, { key, content, amount }: Spelled, unnamed = false): boolean {
  const valued = telling(content), quantities = quantitiesOf(content, amount), lines = text.split("\n");
  if (!valued.length && !quantities.length) return bare(content).trim() !== "" && lines.some((line) => bare(line).includes(bare(content)) &&
    (/\p{Lu}/u.test(content) && content === content.toUpperCase() || sharedWords(line, key) > 0));
  const unlisted = (line: string) => line.replace(/^[\s#>*+-]*\d+[.)]\s/, "");
  if (!unnamed && quantities.every((quantity) => quantity.length === 1) && valued.length === 1 && /^(\d\d?(?:[.,/]\d+)?|[^\p{Script=Latin}\d])$/u.test(valued[0]))
    return lines.some((line) => parts(unlisted(line)).includes(valued[0]) && sharedWords(line, key) > 0);
  const said = row(parts(text));
  if (quantities.some((quantity) => said.includes(row(quantity))) ||
    (valued.length > 1 || !quantities.length) && row(telling(text)).includes(row(valued))) return true;
  const named = tellingWords(key), own = tellingWords(content).filter((word) => !named.includes(word));
  const subject = new Set(telling(`${key} ${content}`).filter((part) => !/^\d/.test(part)));
  return lines.some((line) => {
    const held = parts(unlisted(line)), numbers = held.filter((part) => /^\d/.test(part));
    if (!held.some((part) => subject.has(part))) return false;
    // A line with other numbers than the value's is about something else.
    if ((!numbers.length || numbers.some((number) => valued.includes(number))) && lineSays(line, key, content)) return true;
    const words = quantities.length ? [] : tellingWords(line).filter((word) => own.includes(word));
    return words.length * 2 > own.length && words.some((word) => /\D/.test(word));
  });
}

/**
 * The same for many texts and several values, and also for the `words` the user
 * said each in, when three or more of them stand there in a row. Words that
 * name nothing of the value, such as "yes, go with that", do not count. Most
 * texts have none of the parts, which this sees first.
 */
export function mentioning(given: Array<{ key: string; content: string; words?: string }>): (text: string) => boolean {
  const values = given.map(spelledValue), hints = values.map((value) => ({ value, valued: telling(value.content) }));
  const quotes = values.filter(({ key, content, words }) => words && sharedWords(words, `${key} ${content}`) > 0)
    .map(({ words }) => telling(words!)).filter((quote) => quote.length > 2);
  return (written) => {
    const text = spelled(written), said = plain(text);
    return quotes.some((quote) => quote.every((part) => said.includes(part)) && row(telling(text)).includes(row(quote))) ||
      hints.some(({ value, valued }) => (!valued.length || valued.some((part) => said.includes(part))) && says(text, value));
  };
}

/** Words a project's name can hold that do not tell which project is meant. */
const nameless = new Set("my our your this that new old test work project projects".split(" "));
/**
 * Whether `text` has `name`, or a word of it that none of the `others` has. A
 * word that starts with a number is no such word: "2 options" does not name
 * "Gearbox 2", nor "30 mm" "Arm 30 mm". A name of only common words, such as
 * "IT", must stand there with the same capitals.
 */
export function namesOne(text: string, name: string, others: string[]): boolean {
  const said = new Set(tellingWords(text)), taken = new Set(others.flatMap(tellingWords)), words = tellingWords(name);
  if (!words.length) return bare(name).trim() !== "" && bare(text).includes(bare(name));
  return words.every((word) => said.has(word)) ||
    words.some((word) => said.has(word) && !taken.has(word) && !nameless.has(word) && !/^\d/.test(word));
}

/**
 * Whether `line` plainly says what `value` says of `name`: it has one of the
 * value's numbers, in the same unit, and another of its words, or has no number
 * and most words of the shorter of the two. It does not see the same thing said
 * in other words. The number of a list item or heading is not the line's own.
 */
export function lineSays(line: string, name: string, value: string): boolean {
  const isNumber = (word: string) => /\d/.test(word);
  const named = tellingWords(name), valued = tellingWords(value), numbers = valued.filter(isNumber);
  const held = tellingWords(line.replace(/^[\s#>*+-]*\d+[.)]\s/, ""));
  const said = new Set([...named, ...valued]), shared = held.filter((word) => said.has(word));
  if (shared.some((word) => numbers.includes(word))) return shared.length > 1;
  // "Filament: PLA" says "PLA, 1.75 mm" too, but only where it names the filament.
  if (numbers.length && (held.some(isNumber) || !shared.some((word) => named.includes(word)))) return false;
  const own = valued.filter((word) => !isNumber(word) && !named.includes(word));
  return shared.some((word) => (own.length ? own : valued).includes(word)) && (shared.length > 1 || valued.length === 1) &&
    shared.length > Math.min(held.length, said.size - numbers.length) / 2;
}

/**
 * The `items` that hold any word of `query`, best first: those with the whole
 * query as written, then by how many of its words they hold. A word counts for
 * more the fewer items hold it, so "the" does not outweigh "housing". Equals
 * keep the order given. `term` is what to show the item at.
 */
export function searchWords<T>(query: string, items: Iterable<T>, textOf: (item: T) => string): Array<{ item: T; term: string }> {
  const phrase = plain(query).replace(edges, "");
  const terms = searchTerms(query);
  const holders = terms.map(() => 0);
  const found: Array<{ item: T; whole: boolean; held: number[] }> = [];
  let total = 0;
  for (const item of items) {
    total++;
    const text = plain(textOf(item));
    const held = terms.flatMap((term, index) => text.includes(term) ? [index] : []);
    for (const index of held) holders[index]++;
    if (held.length) found.push({ item, whole: text.includes(phrase), held });
  }
  const weights = holders.map((count) => Math.log(1 + total / Math.max(1, count)));
  const score = (held: number[]) => held.reduce((sum, index) => sum + weights[index], 0);
  return found.map(({ item, whole, held }) => ({
    item, term: whole ? phrase : terms[held.reduce((best, index) => weights[index] > weights[best] ? index : best)],
    whole, score: score(held),
  })).sort((a, b) => Number(b.whole) - Number(a.whole) || b.score - a.score)
    .map(({ item, term }) => ({ item, term }));
}
