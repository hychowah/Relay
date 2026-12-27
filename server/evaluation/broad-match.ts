import { bare, filler, lineSays, plain, sharedWords, tellingWords } from "../word-search.ts";

// Finds the texts that may say a value. It takes too much on purpose: a forget
// must miss none, and a note lost beside it costs little.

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
