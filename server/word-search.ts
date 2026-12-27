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

/**
 * Whether a text of any length says what a value says of its name: one of its
 * quantities, such as 18 mm, all of its words in a row, a line that plainly
 * says it or, without a quantity, a line with most of its words that the name
 * lacks. It would rather take one that does not: 118 mm is another quantity,
 * but the 18 mm of another thing counts. A value of only common words, such as
 * "on", must stand in a line with a word of the name, unless it is all capitals.
 */
export function mentions(text: string, { key, content }: { key: string; content: string }): boolean {
  const valued = tellingWords(content), named = tellingWords(key), own = valued.filter((word) => !named.includes(word));
  if (!valued.length) return bare(content).trim() !== "" && text.split("\n").some((line) => bare(line).includes(bare(content)) &&
    (/\p{Lu}/u.test(content) && content === content.toUpperCase() || sharedWords(line, key) > 0));
  const quantities = valued.filter((word) => /\d/.test(word) && /\p{L}/u.test(word)), said = tellingWords(text);
  const row = (words: string[]) => ` ${words.join(" ")} `;
  return quantities.some((word) => said.includes(word)) || row(said).includes(row(valued)) || text.split("\n").some((line) => {
    if (lineSays(line, key, content)) return true;
    const held = quantities.length ? [] : tellingWords(line).filter((word) => own.includes(word));
    return held.length * 2 > own.length && held.some((word) => /\D/.test(word));
  });
}

/**
 * The same for many texts and several values, and also for the `words` the user
 * said each in, when three or more of them stand there in a row. Most texts
 * have none of the words, which this sees first.
 */
export function mentioning(values: Array<{ key: string; content: string; words?: string }>): (text: string) => boolean {
  const quotes = values.map(({ words }) => tellingWords(words ?? "")).filter((words) => words.length > 2).map((words) => ` ${words.join(" ")} `);
  const hints = values.map((value) => ({ value, words: tellingWords(value.content).map((word) => word.match(/\d+/)?.[0] ?? word) }));
  return (text) => {
    const said = plain(text);
    return quotes.length > 0 && quotes.some((quote) => ` ${tellingWords(text).join(" ")} `.includes(quote)) || hints.some(({ value, words }) => (!words.length || words.some((word) => said.includes(word))) && mentions(text, value));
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
