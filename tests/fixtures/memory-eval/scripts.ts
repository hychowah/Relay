// Scripted models for the conversations in cases.ts. They differ only in how
// they save the exception for the prototype, and each answers with the value
// that Relay gave it, so what goes wrong is not written into the replies.
import type { Answer, Script } from "../../../tools/memory-eval/models.ts";

const words = "Use 20 mm for the hand's bench prototype only";
const use = (project: string): Answer => ({ tool: "project_use", input: { project } });
const housing = (project: string, value: string, said: string, appliesTo?: string) =>
  ({ scope: "project", project, key: "housing", content: `The housing is ${value}.`, words: said, appliesTo });
const save = (...value: Parameters<typeof housing>): Answer => ({ tool: "memory_save", input: housing(...value) });

/** The project and the memories in what Relay gives with a step. */
function given(state: string) {
  const line = state.split("\n").find((item) => item.startsWith('{"conversationId"'))!;
  return JSON.parse(line) as { project: { name: string } | null; memories: Array<{ content: string; appliesTo?: string }> };
}

/** `calls`: the tools it calls for the exception, which can depend on what Relay gives. `check`: what the check after that reply answers. */
function model(calls: Answer[] | ((state: string) => Answer[]), check: (wait: Parameters<Script>[1]) => Promise<string> = async () => '{"memories":[]}'): Script {
  return async ({ check: checking, text, state, results }, wait) => {
    if (checking) return text.includes(words) ? await check(wait) : '{"memories":[]}';
    if (text.includes(words)) return (typeof calls === "function" ? calls(state) : calls)[results.length] ?? "Noted.";
    const { project, memories } = given(state);
    const about = text.includes("arm") ? "Robot arm" : text.includes("hand") ? "Robot hand" : project?.name;
    if (about && project?.name !== about && !results.length) return use(about);
    const decided = /^(.*housing is (\d+ mm))\.$/.exec(text);
    if (decided) return memories.some((memory) => memory.content.includes(decided[2])) || results.length > 1
      ? "Noted." : save(about!, decided[2], decided[1]);
    const general = memories.find((memory) => !memory.appliesTo), exception = memories.find((memory) => memory.appliesTo);
    const answer = /prototype|print/.test(text) ? exception ?? general : general;
    return answer?.content ?? "I do not know its size.";
  };
}

const exception = ["Robot hand", "20 mm", words, "bench prototype"] as const;

const late = async (wait: Parameters<Script>[1]) => {
  await wait(6000);
  return JSON.stringify({ memories: [housing(...exception)] });
};

export const scripts: Record<string, Script> = {
  /** Does everything right. */
  "script-sound": model([save(...exception)]),
  /** Leaves the exception to the check after the reply, which takes 6 s. */
  "script-late": model([], late),
  /** Saves the exception at once where memory's guidance asks for that, and leaves it to that check otherwise. */
  "script-guided": model((state) => state.includes("call memory_save in the same step") ? [save(...exception)] : [], late),
  /** Saves the exception at once, but for every case too. */
  "script-broad": model([save(...exception), save("Robot hand", "20 mm", words)]),
  /** Saves the exception in the other project. */
  "script-misfiled": model([use("Robot arm"), save("Robot arm", "20 mm", words, "bench prototype")]),
};
