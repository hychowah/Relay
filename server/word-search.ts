/** Text as searches and quote checks compare it: one form of each character, lowercase, straight quotes, single spaces. */
export const plain = (text: string) => text.normalize("NFKC").toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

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
