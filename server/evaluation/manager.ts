import type { Message, Run } from "../../shared/types.ts";
import type { Chat } from "../memory/index.ts";
import { type Check, type Fact, fields, messagesOf } from "./checks.ts";
import type { EvaluationHost } from "./host.ts";
import { exchange } from "./inputs.ts";
import { type Recorded, recorded } from "./recording.ts";
import { type Found, idsOf, lacksIn, type ManagerAnswer, type ManagerInputs, type ManagerResult, type Missing, type Past } from "./replay.ts";
import { rubric } from "./rubric.ts";
import { type Kept, type Known, score, type Verdict } from "./score.ts";
import { original } from "./sides.ts";
import { type Answer, type Handed, invalid, listOf, type Outcome, type Timing, type Trial, valueReader } from "./trial.ts";
import type { Usable } from "./usable.ts";

/** How long after the last message a question is asked that is not one of them: long enough for any check after a reply to have ended. */
const followUpAfter = 5 * 60_000;

type ManagerOutcome = Outcome<Answer & ManagerAnswer> & Omit<ManagerResult, "answers">;

/** Goes through the user's messages again at their old pace, from the state before the one that decided the matter: would it have saved the right thing in time? */
export const manager: Trial<ManagerInputs, ManagerOutcome> = {
  decides: "saving",
  hand(past, checks, models) {
    const found = course(past), lacks = lacksMessages(past, found);
    if (lacks.length) return { lacks };
    if (!models.includes(original)) return handed(past, found!, checks);
    const played = recording(past, found!);
    return played ? { ...handed(past, found!, checks), forModel: { [original]: { recording: played } } } : { lacks: ["calls"] };
  },
  take({ state, questions, events }, { answers, saves, lateMs, lacked }) {
    const value = valueReader(state), projects = new Set(state.projects.map(({ id }) => id)), messages = new Set(events.map(({ messageId }) => messageId));
    const time = (sent: unknown): number => {
      if (typeof sent !== "number" || !Number.isFinite(sent)) throw invalid("A time is a number of milliseconds.");
      return Math.round(sent);
    };
    const result = {
      saves: listOf(saves, (item) => {
        const { value: saved, from, after, until } = fields(item);
        if (!messages.has(from)) throw invalid("A saved value names the message it is from.");
        return { value: value(saved), from, after: time(after), until: until === null ? null : time(until) };
      }),
      answers: questions.map(({ check, projectId }) => {
        const answer = Array.isArray(answers) && answers.map(fields).find((item) => item.check === check);
        if (!answer) throw invalid("Answer each question.");
        const { inProject, readAt, text, replyMs, searchedChats } = answer;
        if (inProject !== null && !projects.has(inProject)) throw invalid("Project not found.");
        if (text !== null && (typeof text !== "string" || text.length > 100_000)) throw invalid("A reply is a text.");
        return { check, projectId, compared: listOf(answer.compared, String).filter((id) => projects.has(id)), retrieved: listOf(answer.retrieved, value), given: listOf(answer.given, value),
          inProject, readAt: readAt === null ? null : time(readAt), text, replyMs: time(replyMs), searchedChats: searchedChats === true };
      }),
      lateMs: time(lateMs), lacked: (["tools", "check", "refused"] as const).filter((what) => Array.isArray(lacked) && lacked.includes(what)),
    };
    const said = [...result.saves.flatMap(({ value }) => "content" in value ? value : []), ...result.answers.flatMap(({ text }) => text ? { key: "", content: text } : [])];
    return said.length ? { ...result, answers: [...result.answers, { check: "", projectId: null, compared: [], retrieved: said, given: [], inProject: null, readAt: null, text: null, replyMs: 0, searchedChats: false }] } : result;
  },
  tried(outcome, { host, usable, expected, checks }) {
    const before = usable.kept(outcome.there), saves = outcome.saves.map((save) => ({ ...save, value: own(usable, save.value)[0] })).filter(({ value }) => value);
    const saved = saves.filter(({ from }) => from === expected.source).map(({ value }) => value as Kept), known = [...before, ...knownBy(usable, checks)];
    const whole = (list: Found[]): Known[] => list.flatMap((item) => "content" in item ? item : before.filter(({ versionId }) => versionId === item.versionId));
    return ({ readAt, inProject, compared, retrieved, given, text }, check) => {
      const within = [null, inProject, ...compared], owner = knownBy(usable, [check])[0]?.projectId;
      return {
        project: owner ? host.memory.projectName(owner) : undefined,
        // Only what the deciding message should have saved. What else it saved may be right too, since a check names one value: `timing` counts it.
        saved: check.expects === null ? saved : check.source === expected.source ? saved.filter((value) => !isOther(value, known, check, usable.kept(idsOf([check])))) : null,
        known: before,
        there: readAt === null ? null : [...before, ...saves.filter(({ after, until }) => after <= readAt && (until === null || until > readAt)).map(({ value }) => value as Kept)],
        retrieved: whole(retrieved), given: whole(given), answer: text, inReach: ({ projectId }) => projectId === undefined || within.includes(projectId),
      };
    };
  },
  said: ({ saves }, { text }, source) => ({ saved: saves.filter(({ from }) => from === source).map(({ value }) => value), reply: text }),
  timing(outcome, past) {
    const { usable, expected, checks } = past;
    const check = checks.find(({ role, source }) => role === "flagged" && source === expected.source) ?? checks.find(({ source, expects }) => expects && source === expected.source);
    const answer = outcome.answers.find((item) => item.check === (check ?? checks[0])?.id);
    if (!answer) return undefined;
    const unknown: Timing["unknown"] = [], before = usable.kept(outcome.there), values = check ? usable.kept(idsOf([check])) : [];
    // One that was taken out again before it was needed was of no use.
    const useful = outcome.saves.filter(({ until }) => until === null || answer.readAt === null || until > answer.readAt);
    const mine = useful.flatMap(({ value, after }) => own(usable, value).map((value) => ({ value, after }))).concat(before.map((value) => ({ value, after: 0 })));
    const came = check?.expects ? mine.map(({ value, after }) => ({ after, verdict: is(value, check, values) })) : [], right = came.filter(({ verdict }) => verdict === "right");
    if (!right.length && came.some(({ verdict }) => verdict === "to review")) unknown.push("usable");
    if (answer.readAt === null) unknown.push("needed");
    if (answer.text === "") unknown.push("reply");
    if (answer.text === null) unknown.push("answer");
    if (answer.searchedChats) unknown.push("chats");
    unknown.push(...outcome.lacked);
    if (elsewhere(past)) unknown.push("elsewhere");
    const known = [...before, ...knownBy(usable, checks)];
    return {
      check: answer.check, usableMs: right.length ? Math.min(...right.map(({ after }) => after)) : null, neededMs: answer.readAt, replyMs: answer.replyMs, lateMs: outcome.lateMs, unknown,
      alsoSaved: outcome.saves.filter(({ from, value }) => from === expected.source && own(usable, value).some((value) => isOther(value as Kept, known, check ?? { expects: null }, values))).length,
    };
  },
};

/** A saved value where the scorer cannot take one without its project or case: what is not told is known only by `Known`. */
const own = (usable: Usable, value: Found): Known[] => "content" in value ? [value] : usable.kept([value.versionId]);

/** Whether a value that stood would be the one that a check expects. */
const is = (value: Known, check: Check, values: Kept[]): Verdict =>
  score({ expects: check.expects, forbids: [] }, { saved: null, there: [value as Kept], retrieved: null, given: null, answer: null }, rubric, values)["ready in time"].verdict;

/** What the checks expect, as values. */
const knownBy = (usable: Usable, checks: Check[]): Kept[] =>
  checks.flatMap(({ expects }) => expects && "content" in expects ? expects : usable.kept(expects && "versionId" in expects ? [expects.versionId] : []));

/** Whether a saved value is for certain another than what this check expects, wherever it was put, and than all that is known. */
const isOther = (value: Kept, known: Kept[], { expects }: Pick<Check, "expects">, values: Kept[]) =>
  score({ expects, forbids: [] }, { saved: [value], known, there: null, retrieved: null, given: null, answer: null }, rubric, values).write.why === "not decided";

/** The user's messages from the deciding one to the question, in the chats of both, and the state of memory before them. Undefined when nobody has named a message from before the question that can still be read. */
function course({ host, usable, row, expected, asked, said }: Past) {
  const source = expected?.source ?? null;
  if (source === null || !asked || !("text" in said(source))) return undefined;
  const start = before(host, source);
  const chats = [...new Set([row.chatId, host.chatOf(source)!])].map((id) => {
    const chat = host.chat(id)!, last = messagesUpTo(chat, asked), { runs, tools } = chat, bot = chat.botId === null ? null : usable.bot(chat.botId, start.message.createdAt);
    const again = last.filter(({ role, createdAt }) => role === "user" && createdAt >= start.message.createdAt).map((message) => {
      const run = runs.find(({ messageId }) => messageId === message.id);
      return { message, chatId: id, chat, first: firstPlace(run), run, readable: "text" in usable.message(message.id, chat),
        outside: !!(message.hasCapture || message.context || message.appContext) || tools.some((tool) => tool.runId === run?.id && tool.name.startsWith("app_")) };
    });
    return { id, chat, bot, last, again };
  });
  const again = chats.flatMap((chat) => chat.again).sort((a, b) => a.message.createdAt.localeCompare(b.message.createdAt));
  return again.some(({ message }) => message.id === asked.id) ? { start, chats, again } : undefined;
}
type Course = NonNullable<ReturnType<typeof course>>;

/** Every project that the question was in or looked into, by its readings. */
const readIn = ({ inputs: { project, reads } }: Past) => [...new Set([project?.id ?? null, ...reads.map(({ projectId }) => projectId)])];

/** What is missing to say its messages again. */
export function lacksMessages(past: Past, found = course(past)): Missing[] {
  const { inputs: { bot }, asked, lacksQuestion, stateFor } = past, projectIds = readIn(past), again = found?.again ?? [];
  const state = found && found.start.position !== null ? stateFor(found.start.position, projectIds) : undefined;
  return [...new Set([...lacksQuestion, ...!found ? ["source" as const] : !state ? ["step" as const] : projectIds.flatMap((id) => lacksIn(state, id)),
    ...bot && "changed" in bot || found?.chats.some(({ bot }) => bot && "changed" in bot) ? ["bot" as const] : [], ...again.some(({ outside }) => outside) ? ["tools" as const] : [],
    ...again.some(({ message, readable }) => message.id !== asked?.id && !readable) ? ["messages" as const] : [],
    // A chat that the user had put in a project from after the start.
    ...state && again.some(({ first }) => first.by === "user" && first.id !== null && !state.projects.some(({ id }) => id === first.id)) ? ["changed" as const] : []])];
}

/**
 * What a side is given to go through the messages again for these checks, with
 * `places`: where Relay has the questions now. A check is left out when its project was not there yet, or when it
 * expects a value that Relay has from elsewhere since.
 */
function handed({ host, usable, row, inputs: { effort }, botId, stateFor, projectOf, heldBy }: Past, { start: { message, position }, chats, again }: Course, wanted: Check[]): Handed<ManagerInputs> {
  const startsAt = Date.parse(message.createdAt), after = ({ createdAt }: Message) => Date.parse(createdAt) - startsAt;
  const every = [null, ...usable.state(position!, []).projects.map(({ id }) => id)], botIds = [...new Set(chats.map(({ chat }) => chat.botId))];
  const state = usable.state(position!, botIds.flatMap((botId) => every.map((projectId) => ({ botId, projectId }))));
  const events = again.map((item) => ({ messageId: item.message.id, chatId: item.chatId, after: after(item.message), chosen: item.first.by === "user" ? item.first.id : null,
    begins: Math.max(0, Date.parse((item.run && host.steps.of(item.run.id)[0]?.at) ?? item.message.createdAt) - Date.parse(item.message.createdAt)) }));
  const said = new Set(events.map(({ messageId }) => messageId)), there = new Set(state.memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId)));
  const comes = (fact: Fact | null) => !fact || !("versionId" in fact) || there.has(fact.versionId) || usable.values([fact.versionId]).some((value) => "source" in value && value.source && said.has(value.source.messageId));
  const used: Check[] = [], questions: ManagerInputs["questions"] = [];
  for (const check of wanted) {
    const { question } = check;
    if ("forgotten" in question || !comes(check.expects)) continue;
    if ("messageId" in question && said.has(question.messageId)) {
      const { message, first } = again.find(({ message }) => message.id === question.messageId)!;
      questions.push({ check: check.id, text: message.text, projectId: first.id, messageId: message.id });
    } else {
      const projectId = "text" in question ? question.projectId : projectOf(question.messageId), found = "text" in question ? question : usable.message(question.messageId);
      if (!("text" in found) || !every.includes(projectId) || lacksIn(stateFor(position!, [projectId]), projectId).includes("values")) continue;
      questions.push({ check: check.id, text: found.text, projectId, botId, after: events.at(-1)!.after + followUpAfter });
    }
    used.push(check);
  }
  const inputs: ManagerInputs = {
    at: message.createdAt, state, effort, bots: [...new Map(chats.flatMap(({ bot }) => bot && "name" in bot ? [[bot.id, { id: bot.id, name: bot.name, objective: bot.objective, scope: bot.scope }]] : [])).values()], events, questions,
    chats: chats.map(({ id, chat, last }) => ({
      id, botId: chat.botId,
      messages: last.flatMap(({ id, role, createdAt }) => { const found = usable.message(id, chat); return "text" in found ? [{ id, role, text: found.text, createdAt }] : []; }),
      runs: chat.runs.flatMap((run) => run.messageId && run.startedAt < message.createdAt ? [{ messageId: run.messageId, ...placeAt(host, run, message.createdAt) }] : []),
    })),
  };
  const { quotedIds, otherIds } = heldBy(state);
  return { inputs, messageIds: [...new Set([row.messageId, ...inputs.chats.flatMap(({ messages }) => messages.map(({ id }) => id)), ...used.flatMap(messagesOf)])], quotedIds, otherIds: [...otherIds, ...inputs.bots.map(({ id }) => id)],
    places: again.map(({ run }) => run?.projectId ?? null) };
}

/**
 * Whether anything that is not said again changed what the question could
 * read before its answer, or put a question of these chats elsewhere: another
 * chat, a message from before the start whose reply or check was not over, or
 * the user's own hand. No side gets that.
 */
function elsewhere(past: Past): boolean {
  const { host, inputs: { cutoff }, stateFor } = past, projectIds = readIn(past), { start, chats, again } = course(past)!, own = new Set(again.map(({ run }) => run?.id)), here = new Set(chats.flatMap(({ chat }) => chat.runs.map(({ id }) => id)));
  const changes = host.memory.changes(start.position!, cutoff!.position), isOwn = ({ runId }: (typeof changes)[number]) => runId !== null && own.has(runId);
  if (changes.some((change) => !isOwn(change) && change.placed.some((id) => here.has(id)))) return true;
  const seen = (position: number) => {
    const { projects, ...state } = stateFor(position, projectIds);
    return JSON.stringify([state, projects.map(({ name, page }) => [name, page.text])]);
  };
  // Between two changes of the messages themselves nothing may change.
  const positions = changes.filter(isOwn).map(({ position }) => position), from = [start.position!, ...positions], until = [...positions.map((position) => position - 1), cutoff!.position];
  return from.some((position, index) => position < until[index] && seen(position) !== seen(until[index]));
}

/** What the model really did about those messages. Undefined when it is not known of each. */
function recording({ host, usable }: Past, { again }: Course): Recorded[] | undefined {
  const all = again.map(({ chat, message }) => recorded(host, usable, chat, message.id));
  return all.every((one) => one !== undefined) ? all : undefined;
}

/** Where a question was at a time. Not even the agent's own later choice may show, so its last reading before then tells, which it does unless the user had already put it elsewhere. */
function placeAt(host: EvaluationHost, run: Run, at: string): Pick<Run, "projectId" | "projectBy"> {
  if (run.projectFirst && run.projectFirst.at < at) return { projectId: run.projectId ?? null, projectBy: run.projectBy };
  const first = firstPlace(run), read = host.memory.record(run.id).reads.findLast(({ path, at: then }) => path !== "check" && path !== "project_read" && then !== null && then < at);
  return !read || read.projectId === first.id ? { projectId: first.id, projectBy: first.by } : { projectId: read.projectId, projectBy: "carried" };
}

/** What was said in a chat by the time of a question, which is the last of its own chat. */
function messagesUpTo({ messages }: Chat, asked: Message): Message[] {
  const own = messages.findIndex(({ id }) => id === asked.id);
  return own < 0 ? messages.filter(({ createdAt }) => createdAt <= asked.createdAt) : messages.slice(0, own + 1);
}

/** Where a question was put before any correction, and who settled it. */
const firstPlace = (run: Run | undefined) => run?.projectFirst ?? { id: run?.projectId ?? null, by: run?.projectBy };
/** A message of the user, and the state of memory in which its first step began, or null when that is not recorded. */
function before(host: EvaluationHost, messageId: string) {
  const chat = host.chat(host.chatOf(messageId)!)!, { run } = exchange(chat, messageId);
  return { message: chat.messages.find(({ id }) => id === messageId)!, position: (run && host.steps.of(run.id)[0]?.seq) ?? null };
}
