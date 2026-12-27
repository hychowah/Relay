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

/** One spelling of sizes and amounts for a forget: "Ø18 mm" is 18 mm, "1,200" is 1200, ".05" is 0.05, "M4x10" is M4 x 10, "PA12" is PA 12, "28th" is 28. */
const spelled = (text: string) => text.normalize("NFKC")
  .replace(/(?<=\d) ?[x×] ?(?=\p{L}?\d)/giu, " x ")
  .replace(/(?<=\p{L}{2}|\bv)(?=\d)/giu, " ").replace(/(?<=\d)(?:st|nd|rd|th)\b/gi, "")
  .replace(/(?<!\p{L})[Øø⌀∅] ?(?=\.?\d)/gu, " ")
  .replace(/(?<![\p{L}\d.,])\d{1,3}(?:,\d{3})+(?!\d)/gu, (number) => number.replaceAll(",", ""))
  .replace(/(?<![\p{L}\d])\.(?=\d)/gu, "0.")
  .replace(/%/g, " percent ")
  .replace(/(?<=\d)[ -]?(?:(?:°|deg(?:ree)?s?\b)(?: ?[CF]\b)?|[CF]\b)/gi, " degrees ");
/** The parts of a text in order, a number apart from its unit: 18mm is 18 and mm, M3 is m3, 7075-T6 is 7075 and t6. */
const parts = (text: string): string[] => plain(text)
  .match(/\d+(?:[.:]\d+)*|\p{Script=Latin}+\d*|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]|\p{L}+/gu) ?? [];
const row = (words: string[]) => ` ${words.join(" ")} `;
/** What of a value tells it anywhere: a number with its unit or the word before it, such as 18 mm or NEMA 17, one of three or more characters, and a part number such as M3. */
const quantitiesOf = (value: string[]): string[][] => value.flatMap((part, index) => {
  if (!/\d/.test(part)) return [];
  if (/^\D/.test(part) || part.length > 2) return [[part]];
  const before = value[index - 1] ?? "", after = value[index + 1] ?? "";
  const beside = [...(/^\p{L}/u.test(before) && !filler.has(before) ? [before] : []), ...(/^(\p{L}{1,3}|percent|degrees)$/u.test(after) ? [after] : [])];
  // Either way round: 28 Dec and Dec 28.
  return beside.flatMap((word) => [[word, part], [part, word]]);
});

/**
 * Whether a text of any length says what a value says of its name: one of its
 * quantities, such as 18 mm, all of its words in a row, or a line that has the
 * name and one of its numbers, that plainly says it or, without a quantity,
 * that has most of its words that the name lacks. It takes too much rather than
 * too little: 118 mm is not 18 mm, but the 18 mm of another thing counts, and so
 * does 6061-T6 for 7075-T6. A value of only common words, such as "on" and not
 * all in capitals, must stand in a line with a word of the name.
 */
export function mentions(text: string, { key, content }: { key: string; content: string }): boolean {
  const written = spelled(text), lines = written.split("\n"), meant = spelled(content), value = parts(meant);
  const telling = value.filter((part) => !filler.has(part)), quantities = quantitiesOf(value);
  if (!telling.length) return value.length > 0 && lines.some((line) => bare(line).includes(bare(content)) &&
    (/\p{Lu}/u.test(content) && content === content.toUpperCase() || sharedWords(line, key) > 0));
  const said = parts(written);
  if (quantities.some((quantity) => row(said).includes(row(quantity))) ||
    telling.some((part) => /^\D/.test(part)) && row(said.filter((part) => !filler.has(part))).includes(row(telling))) return true;
  const named = tellingWords(key), own = tellingWords(meant).filter((word) => !named.includes(word)), numbers = value.filter((part) => /^\d/.test(part));
  return lines.some((line) => {
    if (numbers.length && parts(line).some((part) => numbers.includes(part)) && sharedWords(line, key) > 0 || lineSays(line, key, meant)) return true;
    const held = quantities.length ? [] : tellingWords(line).filter((word) => own.includes(word));
    return held.length * 2 > own.length && held.some((word) => /\D/.test(word));
  });
}

/**
 * The same for many texts and several values, and also for the `words` the user
 * said each in, when three or more of them stand there in a row. Words that
 * name nothing of the value, such as "yes, go with that", do not count.
 */
export function mentioning(values: Array<{ key: string; content: string; words?: string }>): (text: string) => boolean {
  const telling = (text: string) => parts(spelled(text)).filter((part) => !filler.has(part));
  const quotes = values.filter(({ key, content, words }) => words && sharedWords(words, `${key} ${content}`) > 0)
    .map(({ words }) => telling(words!)).filter((quote) => quote.length > 2);
  // Most texts have none of the parts, which this sees first.
  const hints = values.map((value) => ({ value, valued: telling(value.content).map((part) => part.match(/\d+/)?.[0] ?? part) }));
  return (text) => {
    const said = plain(spelled(text));
    return quotes.some((quote) => quote.every((part) => said.includes(part)) && row(telling(text)).includes(row(quote))) ||
      hints.some(({ value, valued }) => (!valued.length || valued.some((part) => said.includes(part))) && mentions(text, value));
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
