import { type Extraction, memoryScopes, scopeOf, tidy } from "./contracts.ts";

/**
 * How to read what the user says, for the agent's own saves and for the check
 * after a reply. A question or a trial taken for a decision does more harm
 * than a missed preference.
 */
const reading = [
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

export const extraction: Extraction = {
  guidance: "Before you reply, look at the latest user message: if it states a lasting preference, a correction, or a decision, call memory_save in the same step, before saying noted.",

  saveTool: [
    "Save what the user will want remembered next time, so they never have to say it again. Read the user's latest message like this:",
    reading,
    "- When you cannot tell which project a decision is for, save nothing, say so and ask. Once the user answers, call project_use and then save it; words may then come from their message before.",
    "- Scope project saves in this message's own project: give its name as project. Leave that name out of key and content (\"The cover uses M4 screws.\", not \"The arm's cover uses M4 screws.\"), because the user may move the decision to another project. What an earlier message decided that project_use has just moved is saved with the project it moved to and words from it.",
    '- "Yes, do that." It accepts the proposal just before it: save that decision. If two proposals fit, ask which.',
    "Also call it before replying \"noted\", \"got it\" or \"I'll remember\". Save in the same step as your answer; saving does not replace answering.",
    "Write the content as one short sentence. To change a memory, save under its key and appliesTo as they are; the earlier value is kept.",
    "words: copied exactly from the user's latest message, the part that says this. Set inferred true when it is your reading of the message rather than what the user said; an inferred value never replaces what they said.",
    "When a change implies updates to existing memories, call memory_save with inferred true for each rewrite under its existing key and conditions. A proposalId means it awaits the user's review. Say what you proposed, never that it was saved. Do not retry it as stated.",
    "If a save is refused, follow the reason or leave it.",
  ].join("\n"),

  checkSaves: 3,

  /** Where there are projects the model also sees the reply, so as not to save what the agent has just asked about. */
  checkPrompt({ today, message, reply, again, bot, project, otherProjects, memories }) {
    const answer = again || !(project || otherProjects.length) ? "" : reply;
    return `<relay_memory_check>
Decide what a personal assistant should remember about its user from the one message below. Save only what will still be true next time and will change later answers. Most messages hold nothing to save. Read the message like this:
${reading}
- A message that makes sense only with the reply before it, such as "Yes, do that": save nothing.
- Anything already saved: save nothing, unless the user states it again. Then give it again exactly as it is saved, because it counts from now on. To change a saved memory, use its scope, key and appliesTo as they are.${answer ? `
- The assistant's reply is below only to show whether it asked the user something. If it asks which project the message is for, or whether to save it: save nothing.` : ""}

Today: ${today}
Bot: ${bot ? `${bot.name}: ${bot.objective}` : "none, so scope is never bot"}
Project: ${project ? `${project}. Scope project saves there: add "project":${JSON.stringify(project)}` : "none, so scope is never project"}
The user's other projects: ${otherProjects.length ? `${otherProjects.join(", ")}. If the message is, or may be, about one of these, save nothing of it` : "none"}
Saved memories, one per line:
${memories.map((memory) => JSON.stringify(memory)).join("\n") || "none"}

<user_message>
${message}
</user_message>
${answer && `
<assistant_reply>
${answer}
</assistant_reply>
`}
Answer with JSON only, in this shape, with the user's exact words. Add "appliesTo", "appliesFrom", "open" or "endsPlans" only where the examples do, and "inferred": true when it is your reading rather than what the user said:
{"memories":[{"scope":"shared","key":"short stable key","content":"one short sentence","words":"exact words from the user message"}]}
Answer {"memories":[]} when there is nothing to save.
</relay_memory_check>`;
  },

  /** A few entries, each complete, leaving out the model's own reading of what already stands word for word, with the same conditions. */
  proposals(answer, saved) {
    let list: unknown;
    try { list = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)).memories; }
    catch { return undefined; }
    const filled = (value: unknown) => typeof value === "string" && value.trim() !== "";
    const valid = Array.isArray(list) && list.length <= extraction.checkSaves && list.every((entry) => entry && memoryScopes.includes(entry.scope) &&
      filled(entry.key) && filled(entry.content) && filled(entry.words));
    if (!valid) return undefined;
    const width = (scope: unknown) => memoryScopes.indexOf(scope as (typeof memoryScopes)[number]);
    const same = (stored: string | undefined, value: unknown) => tidy(stored ?? "") === tidy(typeof value === "string" ? value : "");
    return (list as Array<Record<string, unknown>>).filter((entry) => entry.inferred !== true || entry.endsPlans === true || !saved.some((memory) =>
      width(scopeOf(memory)) <= width(entry.scope) && same(memory.key, entry.key) && same(memory.appliesTo, entry.appliesTo) &&
      [memory, ...memory.planned].some((version) => version.content === entry.content &&
        same(version.appliesFrom, entry.appliesFrom) && Boolean(version.open) === (entry.open === true))));
  },
};
