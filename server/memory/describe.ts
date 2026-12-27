import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pageLimit } from "./projects.ts";
import { context } from "./stages/context.ts";
import { contracts } from "./stages/contracts.ts";
import { extraction } from "./stages/extraction.ts";
import { ranking } from "./stages/ranking.ts";
import { schedule } from "./stages/schedule.ts";
import { memoryGuidance, memoryTools } from "./tools.ts";

/** What decides how this memory works, as plain data without any of the user's. A release of Relay is named by it. */
export interface ManagerDescription {
  /** The version of the interface in `index.ts`. */
  contract: number;
  /** Each stage by the hash of its file, with the version of its contract. Null: this memory has no such stage. */
  stages: Record<string, { id: string; contract: number } | null>;
  /** The hash of memory's other code, and of the word search it uses. */
  rest: string;
  limits: Record<string, number>;
  /** The hash of each text for the model. */
  prompts: Record<string, string>;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Read once: the files on disk can change while this process runs on. */
let code: Pick<ManagerDescription, "stages" | "rest"> | undefined;
function readCode() {
  const folder = import.meta.dirname, read = (path: string) => readFileSync(join(folder, path), "utf8");
  const stages = Object.entries(contracts).map(([name, contract]) => ({ name, path: join("stages", `${name}.ts`), contract }));
  // Whatever is in the folder, so that a new file counts too, and what it uses of Relay.
  const others = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => relative(folder, join(entry.parentPath, entry.name))).filter((path) => !stages.some((stage) => stage.path === path));
  return {
    // Nothing consolidates memories.
    stages: { ...Object.fromEntries(stages.map(({ name, path, contract }) => [name, { id: hash(read(path)), contract }])), consolidation: null },
    rest: hash(JSON.stringify([...others, join("..", "word-search.ts")].sort().map((path) => [path, read(path)]))),
  };
}

export const describe = (): ManagerDescription => ({
  contract: 1,
  ...(code ??= readCode()),
  limits: {
    // The characters of memories a step is given, and the memories a search gives.
    givenCharacters: context.limit, searchResults: ranking.limit,
    pageCharacters: pageLimit,
    // How long the check after a reply may take, in milliseconds, and what it may save.
    checkTime: schedule.checkTime, checkSaves: extraction.checkSaves,
  },
  prompts: {
    guidance: hash(memoryGuidance),
    tools: hash(JSON.stringify(Object.entries(memoryTools).map(([name, { description }]) => [name, description]))),
    // With every part that it can have.
    check: hash(extraction.checkPrompt({
      today: "today", message: "message", reply: "answer", again: false, bot: { name: "bot", objective: "objective" }, project: "project", otherProjects: ["other"], memories: [],
    })),
  },
});
