import type { Part } from "./score.ts";

/** What counts as right. It is apart from the scorer, which only finds out what happened, so that each has versions of its own. */
export interface Rubric {
  /** The parts that must be right for a check to come out right, by what was tried: a search on a past state, what a message saves and what comes of it, or an answer. */
  decides: Record<"retrieval" | "saving" | "answering", Part[]>;
  /** Words by which a text may say that a value does not hold. An answer with one of them beside the value goes to a person, and so does a kept value that has one and is not word for word what was expected. */
  doubts: string[];
  /** Words that an answer may have beside the value and what belongs to it, and still be right by itself. Any other goes to a person. The common words of `word-search.ts` would not do: "not", "used" and "or" are among them. No "yes" either, which can agree to "Is it too big?". */
  neutral: string[];
}

export const rubric: Rubric = {
  decides: { retrieval: ["in context"], saving: ["write", "scope", "in context", "answer"], answering: ["answer"] },
  doubts: ["not", "no", "never", "cannot", "instead", "rather", "unlike", "except", "wrong", "was", "were", "previously", "if", "unless",
    "used", "anything", "outdated", "obsolete", "replaced", "superseded", "changed", "incorrect", "mistaken", "old", "former", "formerly", "previous", "had",
    "original", "originally", "initial", "initially", "earlier", "until"],
  neutral: ["a", "an", "the", "it", "is", "are", "be", "its", "this", "for", "of", "in", "on", "with", "and", "use", "uses", "we", "you", "your", "our", "need", "needs", "has", "have"],
};
