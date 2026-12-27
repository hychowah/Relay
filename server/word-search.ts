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
export const filler = new Set("a an and are at be by do for from in is it not of on or the to use used we with".split(" "));
/**
 * The words of `text` apart from any marks, with a number and its unit as one
 * word: "**Housing:** 18 mm" is housing and 18mm, and M3 stays m3.
 */
export const tellingWords = (text: string) => {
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
export const bare = (text: string) => ` ${text.replace(/[^\p{L}\d]+/gu, " ").trim()} `;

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

const phraseOf = (query: string) => plain(query).replace(edges, "");

/** The items that a query found among `total`: whether each holds the whole query as written, and which words of it. */
export interface WordMatches<T> {
  matches: Array<{ item: T; whole: boolean; held: string[] }>;
  total: number;
}

/** The `items` that hold any word of `query`, in the order given. */
export function matchWords<T>(query: string, items: Iterable<T>, textOf: (item: T) => string): WordMatches<T> {
  const phrase = phraseOf(query), terms = searchTerms(query), matches: WordMatches<T>["matches"] = [];
  let total = 0;
  for (const item of items) {
    total++;
    const text = plain(textOf(item)), held = terms.filter((term) => text.includes(term));
    if (held.length) matches.push({ item, whole: text.includes(phrase), held });
  }
  return { matches, total };
}

/**
 * Best first: those with the whole query as written, then by how many of its
 * words they hold. A word counts for more the fewer items hold it, so "the"
 * does not outweigh "housing". Equals keep the order given. `term` is what to
 * show the item at.
 */
export function rankMatches<T>(query: string, { matches, total }: WordMatches<T>): Array<{ item: T; term: string }> {
  const phrase = phraseOf(query), holders = new Map<string, number>();
  for (const { held } of matches) for (const term of held) holders.set(term, (holders.get(term) ?? 0) + 1);
  const weights = new Map([...holders].map(([term, count]) => [term, Math.log(1 + total / count)]));
  const weight = (term: string) => weights.get(term)!;
  return matches.map(({ item, whole, held }) => ({
    item, term: whole ? phrase : held.reduce((best, term) => weight(term) > weight(best) ? term : best),
    whole, score: held.reduce((sum, term) => sum + weight(term), 0),
  })).sort((a, b) => Number(b.whole) - Number(a.whole) || b.score - a.score)
    .map(({ item, term }) => ({ item, term }));
}

/** The `items` that hold any word of `query`, best first. */
export const searchWords = <T>(query: string, items: Iterable<T>, textOf: (item: T) => string) => rankMatches(query, matchWords(query, items, textOf));
