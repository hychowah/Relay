import type { Bot, Memory, MemoryValue, MemoryVersion, Project, Run } from "../../../shared/types.ts";

/**
 * The stages of memory: decisions that a trial may want to make in another
 * way. Each is one file here, with the name of its stage, that another file can
 * replace when it keeps the stage's contract below. A stage works on what it is
 * given, and reads or writes no record. `describe` names it by the hash of its
 * file. The number of a stage here goes up when its contract changes shape.
 */
export const contracts = { routing: 1, extraction: 1, schedule: 1, updates: 2, search: 1, ranking: 1, context: 1 };

// What the stages and the stored records agree on. An edit here shows in `rest`
// of what `describe` gives, not in the id of a stage.

/** Whose memories a reader sees beside the shared ones: its bot's and its project's. */
export interface MemoryScope {
  botId: string | null;
  projectId: string | null;
}

/** The widest first. Where two disagree, the narrowest applies. */
export const memoryScopes = ["shared", "bot", "project"] as const;
export const scopeOf = (memory: MemoryScope) => memory.projectId ? "project" : memory.botId ? "bot" : "shared";

/** Keys and cases compare trimmed, in lowercase and with single spaces. */
export const tidy = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/** The day on this computer's calendar, as YYYY-MM-DD. */
export const localDay = (at: string | number) => new Date(at).toLocaleDateString("sv");

/** Which project a question starts in, and how the agent is told to choose another. */
export interface Routing {
  /** `chosen`: the project the user chose for the chat. `last`: that of its last question or, in a new forward, of the last message forwarded. */
  start(chat: { chosen: string | null; last: string | null; anyProject: boolean }): Pick<Run, "projectId" | "projectBy">;
  /** Its part of the guidance that each step gives. */
  guidance: string;
  /** The description of the tool project_use. */
  useTool: string;
}

/** What the check after a reply is asked about. */
export interface CheckInput {
  today: string;
  message: string;
  /** What the assistant answered. */
  reply: string;
  /** The user has since put the question in another project. */
  again: boolean;
  bot: Pick<Bot, "name" | "objective"> | undefined;
  project: string | undefined;
  otherProjects: string[];
  memories: GivenMemory[];
}

/** What of a message is worth keeping, for the agent's own saves and for the check after a reply. */
export interface Extraction {
  /** Its part of the guidance that each step gives. */
  guidance: string;
  /** The description of the tool memory_save. */
  saveTool: string;
  /** How many memories a check may save. */
  checkSaves: number;
  checkPrompt(input: CheckInput): string;
  /**
   * What to save by the model's `answer` to that prompt, as inputs of
   * memory_save. The prompt asks for `{"memories":[...]}` with those inputs.
   * A replay of what a model did gives the same form, so another one is
   * another contract. `saved` is what the run sees by then. Undefined for an
   * answer that cannot be used.
   */
  proposals(answer: string, saved: Memory[]): Array<Record<string, unknown>> | undefined;
}

/** Whether the check runs, which is right after a completed reply, and for how long. */
export interface Schedule {
  /** In milliseconds. */
  checkTime: number;
  /** `calls` are the run's tool calls. `misquoted`: refused only because its words are not in the message. `again` is as in `CheckInput`. */
  skipsCheck(run: { again: boolean; calls: Array<{ tool: string; misquoted: boolean }> }): boolean;
}

/** Which of a memory's values stand. */
export interface Updates {
  /** Both are of the `versions` given, as the same objects. The others are earlier ones. */
  standing(versions: MemoryVersion[], today: string): { now: MemoryVersion | undefined; planned: MemoryVersion[] };
  /** A user decision that only approval could replace under the same conditions. */
  rewriteBase(versions: MemoryVersion[], suggestion: MemoryVersion, today: string): MemoryVersion | undefined;
  /** Whether a value outlives a forget the user asked for at `at`. */
  outlives(value: MemoryValue, at: string): boolean;
}

/** A memory that a search found. `relevance` is higher for a better match, and compares only what one search found. */
export interface Match {
  memory: Memory;
  relevance: number;
}

/** Which memories match a query, and how well. */
export interface Search {
  /** The description of the tool memory_search. */
  searchTool: string;
  /** `memories` is all that the reader sees. Neither they nor the matches need an order. */
  find(query: string, memories: Memory[]): Match[];
}

/** The order of what a search found: how relevance, scope and date combine. */
export interface Ranking {
  /** How many of them the agent is given. */
  limit: number;
  order(found: Match[]): Memory[];
}

/** A value as the agent reads it: what it says and when it holds, without Relay's own records. */
export interface GivenValue {
  content: string;
  appliesFrom?: string;
  open?: true;
  inferred?: true;
  stated: string;
}

export interface GivenMemory extends GivenValue {
  id: string;
  scope: (typeof memoryScopes)[number];
  key: string;
  appliesTo?: string;
  planned?: GivenValue[];
}

/** The values of one reading, by their ids. */
export interface Reading {
  /** All that was found, in order. */
  returned: string[];
  /** Those that the model was given. */
  included: string[];
  /** The memories that it was not given, for lack of room, each by the value that stands. */
  leftOut: string[];
  /** The length of what it was given. */
  characters: number;
}

/** The projects as a step gives them. */
export interface GivenProjects {
  /** The question's own. */
  project: { name: string; chosenBy: "user" | "relay"; page: Project["page"] } | null;
  otherProjects: Array<{ name: string; about?: string }>;
  /** Messages of this chat that the user put in another project, with the one they are in now. */
  movedByUser?: Array<{ message: string | undefined; project: string | null | undefined }>;
}

/** What a step is given of all there is, and in which form. */
export interface Context {
  /** The most characters of memories. */
  limit: number;
  /** Its part of the guidance that each step gives. */
  guidance: string;
  /** The form of one value and of one memory, also in what a search gives. */
  value(version: MemoryVersion): GivenValue;
  memory(memory: Memory): GivenMemory;
  /** What the model is given of `memories`, which come in no order that counts: at a step, for the check, and of a project it compares with. */
  fit(memories: Memory[]): { memories: GivenMemory[]; reading: Reading };
  /** `chosen`: the user chose the project for the whole chat. `about`: what the page says first, which is all that a past state holds of another project. */
  projects(all: {
    own: Pick<Project, "name" | "page"> | undefined;
    chosen: boolean;
    others: Array<{ name: string; about: string }>;
    moved: NonNullable<GivenProjects["movedByUser"]>;
  }): GivenProjects;
}
