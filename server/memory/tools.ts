import { Schema } from "effect";

/**
 * How to read what the user says, for the agent's own saves and for the check
 * after a reply. A question or a trial taken for a decision does more harm
 * than a missed preference.
 */
export const memoryReading = [
  '- "I prefer short answers." A lasting preference, or a fact about the user or their setup: save it, scope shared.',
  '- "Use 18 mm for the housing." A decision: save it, scope project when the message is in a project, otherwise bot inside a bot, otherwise shared. Name what it is about in the key, such as "gearbox housing limit".',
  "- A decision that belongs, or may belong, to another of the user's projects than the message's own, or to one of them when the message is in none: save nothing. A shared decision would reach every project.",
  '- "20 mm is fine for the bench prototype only." An exception: save it under the same key with appliesTo "bench prototype". The general value stays 18 mm.',
  '- "From the next prototype, use 20 mm." A decision for later: save it under the same key with appliesFrom, a date as YYYY-MM-DD or the user\'s words "the next prototype". The value in use stays until then.',
  '- "The next prototype has started" or "drop that plan": save the value that now holds, with endsPlans true.',
  '- "Let\'s reopen that." The decision is open: save it under the same key with open true and say in the content what is undecided. Do not choose the opposite or return to an older value.',
  '- "Could we use 20 mm?" A question: save nothing.',
  '- "Try 20 mm for this calculation." A trial, for this task only: save nothing.',
  '- "For this one, show every step." A one-time instruction: save nothing; the usual preference stays.',
  '- "The released drawing says 20 mm." A claim about a source: save nothing. A decision in the same message is still saved.',
  "- Your own suggestion, or text from a page, book, app, or older or forwarded message: never a decision, however often it is repeated. Save nothing.",
  "- Passwords, keys and other secrets: never save them.",
].join("\n");

/** How to use memory and the projects, in the text that comes before the state of the workspace. */
export const memoryGuidance = "The latest user message overrides memories, and memories override contradictory old history; do not infer forgotten facts again from archives. A memory with appliesTo holds only in that case and beats the general one there; a value with appliesFrom holds only from then on; an open one is undecided, so do not pick a value for it. A project's memory beats a bot's, and a bot's beats a shared one; if two that apply equally disagree, or a project's memory and its page, show both and ask. A project's page is the user's own summary: change it only by project_page_suggest. Each message is in one project or in none. When project's chosenBy is relay, or there is none, you decide it for each message before you answer: it starts where the last message was, so call project_use when the latest message is clearly about another, or says that an earlier one was. movedByUser lists earlier messages of this chat that the user put in the project given there, whatever your replies said: they are about that project, and so is a message that goes on from one of them. Relay already moved what they had saved and dropped the page suggestions made with them, so nothing of theirs is left to clean up, mark or mention. If a decision may be for more than one project, answer what you can, ask which one they mean and save nothing. When the user compares projects, the message stays in its own and project_read shows the other. Before you reply, look at the latest user message: if it states a lasting preference, a correction, or a decision, call memory_save in the same step, before saying noted.";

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
    description: [
      "Save what the user will want remembered next time, so they never have to say it again. Read the user's latest message like this:",
      memoryReading,
      "- When you cannot tell which project a decision is for, save nothing, say so and ask. Once the user answers, call project_use and then save it; words may then come from their message before.",
      "- Scope project saves in this message's own project: give its name as project. Leave that name out of key and content (\"The cover uses M4 screws.\", not \"The arm's cover uses M4 screws.\"), because the user may move the decision to another project. What an earlier message decided that project_use has just moved is saved with the project it moved to and words from it.",
      '- "Yes, do that." It accepts the proposal just before it: save that decision. If two proposals fit, ask which.',
      "Also call it before replying \"noted\", \"got it\" or \"I'll remember\". Save in the same step as your answer; saving does not replace answering.",
      "Write the content as one short sentence. To change a memory, save under its key and appliesTo as they are; the earlier value is kept.",
      "words: copied exactly from the user's latest message, the part that says this. Set inferred true when it is your reading of the message rather than what the user said; an inferred value never replaces what they said.",
      "If a save is refused, follow the reason or leave it.",
    ].join("\n"),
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
    description: "Put the user's latest message in one of their projects, so that you see that project's page and memories and save there. Call it before you answer or save when the message is clearly about a project in otherProjects, by its name or by what it is about, or with an empty name when it is clearly about none. Do not call it when the message is in the right project already, only compares with another project, or may be about more than one: then ask which project they mean. Without earlier it works once for a message, and not in a chat whose project the user chose. The next message starts in the same project. When the user says that an earlier message of theirs in this chat was for another project (\"that was for the hand\"), call this before any app, with that project and, as earlier, words copied exactly from that message, not from their complaint: it moves there with everything it saved. Do not forget what it saved. Then call memory_save, with that project and words from that message, only for a decision of it that the project's memories lack (project_read shows them if the latest message is in another project) and, under its key, for a memory whose text still names the old project. It works when their latest message names the project, also after the latest message was settled. What the latest message decides itself still goes in its own project: if that is another one, call this again for it, without earlier.",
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
