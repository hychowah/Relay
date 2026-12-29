import { type Check, fields, messagesOf } from "./checks.ts";
import type { InputRead } from "./inputs.ts";
import { type Found, lacksIn, type Lookup, type Missing, type Past, type ReplayInputs, type ReplayQuestion } from "./replay.ts";
import type { Known } from "./score.ts";
import { type Answer, hadOf, type Handed, invalid, listOf, type Outcome, type Trial, valueReader } from "./trial.ts";

/** Asks again what was asked, on the state of memory that the answer had: could it have found better evidence? */
export const retrieval: Trial<ReplayInputs, Outcome> = {
  decides: "retrieval",
  hand(past, checks) {
    const lacks = lacksLookups(past);
    return lacks.length ? { lacks } : handed(past, checks);
  },
  take({ state, questions }, { answers }) {
    const value = valueReader(state);
    return { answers: questions.map(({ check, projectId, lookups }): Answer => {
      const answer = Array.isArray(answers) && answers.map(fields).find((item) => item.check === check);
      if (!answer) throw invalid("Answer each question.");
      const compared = lookups.flatMap(({ tool, input, projectId }) => tool === "project_read" ? state.projects.filter(({ name }) => name === input.project).map(({ id }) => id) : projectId ?? []);
      const given = listOf(answer.given, value);
      return { check, projectId, compared, retrieved: listOf(answer.retrieved, value), given, ...answer.had === undefined ? {} : { had: hadOf(answer.had, given.length) } };
    }) };
  },
  tried(outcome, { host, usable, inputs }) {
    // What there was in any project and of any bot, of which the side knows nothing: a value out of its reach is no fault of its search.
    const { memories } = usable.state(inputs.cutoff!.position, host.memory.values()), handed = new Set(outcome.there);
    const there = usable.kept([...new Set([...handed, ...memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId))])]);
    const whole = (list: Found[]): Known[] => list.flatMap((item) => "content" in item ? item : there.filter(({ versionId }) => versionId === item.versionId));
    return ({ projectId: asked, compared, retrieved, given, had }) => {
      const within = [null, asked, ...compared];
      return { saved: null, there, retrieved: whole(retrieved), given: whole(given), answer: null,
        ...had ? { had: { ...had, readings: had.readings.map((reading) => ({ ...reading, given: whole(reading.given.map((place) => given[place])) })) } } : {}, inReach: ({ versionId, projectId }) => handed.has(versionId!) && within.includes(projectId) };
    };
  },
};

/** The lookups that the model made, each with the project that the question was in then. */
const lookedUp = ({ inputs: { reads } }: Past) => reads.flatMap((read, index) => read.path === "memory_search" || read.path === "project_read" ? [{ ...read, from: askedFrom(reads, index) }] : []);

/** The other projects that it looked into. */
const comparedBy = ({ inputs: { reads } }: Past) => reads.flatMap(({ path, projectId }) => path === "project_read" ? [projectId] : []);

/** The calls of the question's chat, by which a search is found. */
const toolsOf = ({ host, row, inputs: { reads } }: Past) => reads.some(({ toolId }) => toolId) ? host.chat(row.chatId)!.tools : [];

/** The project that the question was in at a reading. Undefined when nothing tells it. `project_read` records the other project, so the readings around it tell: a move is a change to memory. */
function askedFrom(reads: InputRead[], index: number): string | null | undefined {
  const read = reads[index], own = ({ path }: InputRead) => path !== "project_read";
  if (own(read)) return read.projectId;
  const [before, after] = [reads.slice(0, index).findLast(own), reads.slice(index).find(own)];
  return [before, after].find((other) => other && (other.position === read.position || before?.projectId === after?.projectId))?.projectId;
}

/** What is missing to look up again what the answer did, in the state of the answer, the only one that a side gets. */
export function lacksLookups(past: Past): Missing[] {
  const { usable, inputs: { cutoff, project }, lacksQuestion, stateFor } = past, tools = toolsOf(past), looked = lookedUp(past);
  const searches = looked.flatMap(({ path, toolId }) => path === "memory_search" ? [toolId === null ? undefined : usable.search(toolId, tools)] : []);
  const lacksLookup = ({ path, position, projectId, from }: (typeof looked)[number]): Missing[] => {
    if (from === undefined || position === null) return ["changed"];
    const compares = path === "project_read", reader = compares ? projectId : from;
    const [then, last] = [position, cutoff!.position].map((n) => stateFor(n, [reader]));
    if ([then, last].some((state) => lacksIn(state, reader).includes("values"))) return ["values"];
    const seen = ({ memories, projects }: typeof then) => JSON.stringify(compares ? [memories.filter((memory) => memory.projectId === reader), projects.find(({ id }) => id === reader)] : memories);
    return seen(then) === seen(last) ? [] : ["changed"];
  };
  return [...new Set([...lacksQuestion, ...searches.some((search) => !search || "unavailable" in search) ? ["search" as const] : [],
    ...cutoff && project ? [...[project.id, ...comparedBy(past)].flatMap((id) => lacksIn(stateFor(cutoff.position, [id]), id)), ...looked.flatMap(lacksLookup)] : ["step" as const]])];
}

/** What a side is given when nothing is missing. A check whose project is not known as it was then is left out. */
function handed(past: Past, wanted: Check[]): Handed<ReplayInputs> {
  const { usable, row, inputs: { cutoff, project, reads }, botId, asked, said, stateFor, projectOf, heldBy } = past, { position, at } = cutoff!, tools = toolsOf(past), looked = lookedUp(past);
  const questions: ReplayQuestion[] = [], used: Check[] = [], projectIds = [project!.id, ...comparedBy(past), ...looked.map(({ from }) => from!)];
  const names = new Map(stateFor(position, projectIds).projects.map(({ id, name }) => [id, name]));
  const lookups = looked.flatMap(({ path, toolId, projectId, from }): Lookup[] => {
    if (path === "project_read") return [{ tool: "project_read", input: { project: names.get(projectId!)! }, projectId: from! }];
    const found = usable.search(toolId!, tools);
    return "query" in found ? [{ tool: "memory_search", input: { query: found.query }, projectId: from! }] : [];
  });
  for (const check of wanted) {
    const { question } = check, original = "messageId" in question && question.messageId === asked!.id;
    const message = "messageId" in question ? said(question.messageId) : undefined;
    // A message of another chat, or a later one of this, is asked in the project that it is in now.
    const projectId = original ? project!.id : "text" in question ? question.projectId : "messageId" in question ? projectOf(question.messageId) : null;
    if (!original && (projectId !== null && !names.has(projectId) || lacksIn(stateFor(position, [projectId]), projectId).includes("values"))) continue;
    projectIds.push(projectId);
    used.push(check);
    questions.push({ check: check.id, projectId, text: "text" in question ? question.text : message && "text" in message ? message.text : "", lookups: original ? lookups : [] });
  }
  const state = stateFor(position, projectIds), { quotedIds, otherIds } = heldBy(state);
  return {
    inputs: { at, botId, state, questions }, messageIds: [...new Set([row.messageId, asked!.id, ...used.flatMap(messagesOf)])],
    quotedIds, otherIds: [...otherIds, ...reads.flatMap(({ path, toolId }) => path === "memory_search" ? toolId! : [])],
  };
}
