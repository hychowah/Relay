import { Schema } from "effect";
import { context } from "./stages/context.ts";
import { extraction } from "./stages/extraction.ts";
import { routing } from "./stages/routing.ts";

/** How to use memory and the projects, in the text that comes before the state of the workspace. */
export const memoryGuidance = [context.guidance, routing.guidance, extraction.guidance].join(" ");

/**
 * What the record of a call keeps, where that is less than all of it. A page
 * and a project's memories are kept once, with the project, where forgetting
 * reaches them.
 */
export interface Keeps {
  input?: (input: Record<string, unknown>) => unknown;
  output?: (output: object) => unknown;
}

export type MemoryToolName = "memory_search" | "memory_save" | "memory_forget" | "project_use" | "project_read" | "project_page_suggest";

// Schema.Int, not Schema.Number: see agent-tools.ts.
export const memoryTools: Record<MemoryToolName, { description: string; input: Schema.Codec<unknown, any>; keeps?: Keeps }> = {
  memory_search: {
    description: "Find shared preferences and the memories of this conversation's bot and this message's project by any of the words given, best match first, with their earlier values, the user's words and the messages they came from. Use it for why or when something was decided or changed, and when memoriesLeftOut is above 0. Empty query lists the newest. Current values override conflicting old conversation details.",
    input: Schema.Struct({ query: Schema.optional(Schema.String) }),
  },
  memory_save: {
    description: extraction.saveTool,
    input: Schema.Struct({
      scope: Schema.Literals(["shared", "bot", "project"]),
      key: Schema.String,
      project: Schema.optional(Schema.String),
      content: Schema.String,
      words: Schema.String,
      appliesTo: Schema.optional(Schema.String),
      appliesFrom: Schema.optional(Schema.String),
      open: Schema.optional(Schema.Boolean),
      endsPlans: Schema.optional(Schema.Boolean),
      inferred: Schema.optional(Schema.Boolean),
    }),
  },
  memory_forget: {
    description: "Remove a visible memory by ID when the user asks. Without wrongSave it forgets the memory and all its earlier values; the original messages stay in their conversations. A value the user said or edited after this message stays: now has it. If the page of the message's project still says what was forgotten, suggest the page without it in the same step after this; Relay may already have a draft that takes out the lines that plainly say it, and then you get that draft back. When the user never meant what was saved (\"I was only asking\"), set wrongSave true: only the value you saved last before this message goes, and the one before it stands again. Not for a decision saved in the wrong project: project_use with earlier moves it.",
    input: Schema.Struct({ id: Schema.String, wrongSave: Schema.optional(Schema.Boolean) }),
  },
  project_use: {
    description: routing.useTool,
    input: Schema.Struct({ project: Schema.String, earlier: Schema.optional(Schema.String) }),
  },
  project_read: {
    description: "Read the page and memories of another project, to compare with it. It works only for a project that the user's latest message names. The message stays in its own project: save nothing of the other's there, and say which project each value is from.",
    input: Schema.Struct({ project: Schema.String }),
    keeps: { output: (output) => ({ ...output, page: undefined, memories: undefined }) },
  },
  project_page_suggest: {
    description: "Suggest a change to the page of this message's project: its goal, current decisions, open problems and links to evidence. Only the user changes the page; they see what your text changes and accept, edit or dismiss it. Use it when the user asks, or when they decide something that makes a line of the page untrue or belongs on it. text is the whole new page, at most 4,000 characters: copy every line you do not mean to change exactly as it is. version is the page version you were given; while it is 0 the user has not written the page, so do not call this, and offer a draft in your reply only when they ask for one. If another suggestion already waits, you get its text instead, and what to do next. The user has not accepted that text, so never answer from it. replaces: the id of the waiting suggestion that yours takes the place of. Never say the page is changed, only that you suggested it.",
    input: Schema.Struct({ version: Schema.Int, text: Schema.String, replaces: Schema.optional(Schema.String) }),
    keeps: { input: ({ version }) => ({ version }), output: (output) => ({ ...output, waitingText: undefined }) },
  },
};
