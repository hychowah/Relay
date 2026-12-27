import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pageLimit } from "./projects.ts";
import { context } from "./stages/context.ts";
import { contracts, type StageName } from "./stages/contracts.ts";
import { extraction } from "./stages/extraction.ts";
import { ranking } from "./stages/ranking.ts";
import { schedule } from "./stages/schedule.ts";
import { memoryGuidance, memoryTools } from "./tools.ts";

/** What decides how this memory works, as plain data without any of the user's. A release of Relay is named by it. */
export interface ManagerDescription {
  /** The version of the interface in `index.ts`. */
  contract: number;
  /** Each stage by the hash of its file in `stages/`, with the version of its contract. Nothing consolidates memories, so that stage is null. */
  stages: Record<StageName, { id: string; contract: number }> & { consolidation: null };
  limits: {
    /** The characters of memories a step is given. */
    givenCharacters: number;
    /** The memories a search gives. */
    searchResults: number;
    pageCharacters: number;
    /** How long the check after a reply may take, in milliseconds, and what it may save. */
    checkTime: number;
    checkSaves: number;
  };
  /** The hash of each text for the model: the guidance of a step, those of the agent's tools, and the check's. */
  prompts: { guidance: string; tools: string; check: string };
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Read once: the files on disk can change while this process runs on. */
let stages: ManagerDescription["stages"] | undefined;
const readStages = () => ({ ...Object.fromEntries(Object.entries(contracts).map(([name, contract]) =>
  [name, { id: hash(readFileSync(new URL(`./stages/${name}.ts`, import.meta.url), "utf8")), contract }])), consolidation: null }) as ManagerDescription["stages"];

export const describe = (): ManagerDescription => ({
  contract: 1,
  stages: stages ??= readStages(),
  limits: { givenCharacters: context.limit, searchResults: ranking.limit, pageCharacters: pageLimit, checkTime: schedule.checkTime, checkSaves: extraction.checkSaves },
  prompts: {
    guidance: hash(memoryGuidance),
    tools: hash(JSON.stringify(Object.entries(memoryTools).map(([name, { description }]) => [name, description]))),
    // With every part that it can have.
    check: hash(extraction.checkPrompt({
      today: "today", message: "message", reply: "answer", again: false, bot: { name: "bot", objective: "objective" }, project: "project", otherProjects: ["other"], memories: [],
    })),
  },
});
