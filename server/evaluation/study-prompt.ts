import type { Evidence, StudyQuestion } from "./study.ts";

// How a study asks, and how it wants the answer written. The marks and the
// "Sources:" part are a contract between the two halves of this file: the first
// pass of the grading is blind only because `withoutSources` takes out all that
// the instructions ask for. What is new in the prompt needs its place in `sends`.

const instructions = `Answer the question at the end for someone who will act on the answer.
- Use the sources where they help. They can be incomplete, doubtful or beside the point.
- Show in short how you calculated what you had to calculate.
- State the conditions under which a value holds.
- Mark each statement that you take from a source with the number of that source in your list, such as [1].
- When neither the sources nor what you know for certain settle the question, say that you cannot tell. Do not guess.
- End with a part that starts with the line "Sources:" and gives for each number the title and the page as the source names them. Write "Sources: none" when you used none.`;

/** All that a model gets with a question. It is the same but for the sources, and does not say who chose them. */
export function promptOf({ text }: Pick<StudyQuestion, "text">, evidence?: Evidence<unknown>): string {
  const { length } = evidence?.pictures ?? [];
  return `${instructions}\n\n<sources>\n${evidence ? JSON.stringify(evidence.data) : "There are none."}${length ? `\n${length === 1 ? "The attached picture belongs" : `The ${length} attached pictures belong`} to them.` : ""}\n</sources>\n\n<question>\n${text}\n</question>`;
}

/** What each request holds, in the words that the user is asked with. */
export const sends = (app: string) => [
  "Answer A: your question, without any source.",
  `Answer B: your question, with the passages and pictures that ${app} returned for it, as they were captured.`,
  "Answer C: your question, with the verified passages and pictures that you confirmed.",
  "With each: the same instructions on how to answer, and what the agent program adds by itself, which is the model's name, the date, the kind of computer and the path of an empty folder.",
  "Not sent: what a right answer says, where it stands, your grades, the names A, B and C, and anything of your chats and memories.",
];

/** An answer as it is judged first: without what tells that it had a source. A bracket that is no mark, such as a range, stays. */
export function withoutSources(answer: string): string {
  const heading = [...answer.matchAll(/^[\s#*_]*sources[\s*_]*(:|$)/gim)].at(-1), list = heading ? answer.slice(heading.index) : "";
  const listed = new Set([...list.matchAll(/\[(\d+)\]|^[\s*-]*(\d+)[.):]/gm)].map(([, marked, counted]) => marked ?? counted));
  return (heading ? answer.slice(0, heading.index) : answer).replace(/ ?\[(\d+(?:\s*[,;–-]\s*\d+)*)\]/g, (mark, inside: string) => {
    const numbers = inside.match(/\d+/g)!;
    return (listed.size ? numbers.every((one) => listed.has(one)) : numbers.length === 1) ? "" : mark;
  }).trim();
}
