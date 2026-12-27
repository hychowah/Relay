import { createHash } from "node:crypto";
import { checkLimits, checkPrompt, givenLimit, searchLimit } from "./memories.ts";
import { pageLimit } from "./projects.ts";
import { memoryGuidance, memoryTools } from "./tools.ts";

/** What decides how this memory works, as plain data without any of the user's. A release of Relay is named by it. */
export interface ManagerDescription {
  /** The version of the interface in `index.ts`. */
  contract: number;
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

export const describe = (): ManagerDescription => ({
  contract: 1,
  limits: { givenCharacters: givenLimit, searchResults: searchLimit, pageCharacters: pageLimit, checkTime: checkLimits.time, checkSaves: checkLimits.saves },
  prompts: {
    guidance: hash(memoryGuidance),
    tools: hash(JSON.stringify(Object.entries(memoryTools).map(([name, { description }]) => [name, description]))),
    // With every part that it can have.
    check: hash(checkPrompt("today", "message", "answer", { name: "bot", objective: "objective" }, "project", ["other"], [])),
  },
});
