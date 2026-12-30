// Stands in for the AI that grades the example study: it reads for-ai.json in the
// study's folder and writes from-ai.json, by a rule that knows nothing of the
// answers. Started by itself, with the folder, it serves the example in
// docs/development.md, "Let an AI grade first".
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ForAi { batch: string; pass: "verdict" | "support"; how: string[]; answers: Array<{ id: string; text: string; answer: string } & Record<string, unknown>> }
export const forAi = (folder: string): ForAi => JSON.parse(readFileSync(join(folder, "for-ai.json"), "utf8"));

/** What it says of all answers. It is unsure of the first two. */
export function graded(folder: string, verdict: (id: string) => string = () => "right") {
  const { batch, pass, answers } = forAi(folder);
  return { batch, model: "script-grader", answers: answers.map(({ id }, index) => pass === "verdict" ? { id, verdict: verdict(id), sure: index > 1 } : { id, page: "right", conditions: "stated", unsupported: 0 }) };
}
export const giveBack = (folder: string, said: unknown) => writeFileSync(join(folder, "from-ai.json"), JSON.stringify(said));

if (process.argv[1] === fileURLToPath(import.meta.url)) giveBack(resolve(process.argv[2]), graded(resolve(process.argv[2])));
