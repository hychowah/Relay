// Says the user's messages of a case again to a side's memory, with a model
// that answers, and tells what memory saved and gave. A side runs this from a
// copy beside its own source.
import type { Found, ManagerAnswer, ManagerInputs, ManagerResult, RecordedCall } from "../../server/evaluation/index.ts";
import type { ManagerDescription, ManagerModule, MemoryHost } from "../../server/memory/index.ts";
import type { Message, Run } from "../../shared/types.ts";
import { foundIn, type HostedChat, isRefusal, ownValue, replayHost } from "./replay-host.ts";
import { type Clock, play } from "./schedule.ts";

/** One message for a model to answer. */
export interface Turn {
  messageId: string;
  text: string;
  /** How long Relay then took to the first step. */
  begins: number;
  /** Begins the next step, and gives what Relay gives with one: its guidance and the state of the workspace. */
  state(): { step: number; guidance: string; workspace: object };
  /** Calls a tool in that step. `gave`: this call was recorded, and Relay gave that then. */
  call(name: string, input: unknown, gave?: RecordedCall["gave"]): unknown;
}

export interface Model {
  /** The whole reply. Throws `NoReply` when there is none. `played`: it is the original one, which depends on nothing that this memory gave. */
  reply(turn: Turn): Promise<{ text: string; played?: boolean }>;
  /** The check after a reply. `lacked`: nobody knows all that the model would have said. `saved`: what Relay saved by it then, when it is recorded. */
  complete(messageId: string, prompt: string, signal: AbortSignal): Promise<{ text: string; lacked?: boolean; saved?: RecordedCall[] }>;
}

/** The most of an earlier chat that a model is given, in characters. The rest it can search for. */
const transcript = 60_000;

export async function sayAgain({ at, state, bots, chats: given, events, questions }: ManagerInputs, { memoryTools, openMemory }: ManagerModule, clock: Clock & MemoryHost["clock"], model: Model): Promise<ManagerResult & { memory: ManagerDescription }> {
  const start = Date.parse(at), now = () => new Date(clock.now()).toISOString(), since = (time: string) => Date.parse(time) - start;
  const again = new Set(events.map(({ messageId }) => messageId));
  /** As memory reads them: what was there before the start, and what is said again with this side's own replies. */
  const chats = given.map(({ id, botId, messages, runs }): HostedChat => ({
    id, botId, projectId: null, tools: [], messages: messages.slice(0, messages.findIndex((message) => again.has(message.id))),
    runs: runs.map(({ messageId, ...place }) => ({ id: `run ${messageId}`, conversationId: id, messageId, ...place, status: "completed", startedAt: messages.find((message) => message.id === messageId)?.createdAt ?? at })),
  }));
  const { db, host } = replayHost(chats, bots, clock), memory = openMemory(db, host);
  memory.load(state);
  const known = new Set(state.memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId)));

  const saves = new Map<string, ManagerResult["saves"][number]>(), checks: Array<Promise<void>> = [], replies = new Map<string, Pick<ManagerAnswer, "text" | "replyMs" | "searchedChats">>();
  /** What each value saved here said, by the id of its version. */
  const texts = new Map<string, Found>();
  const lacked = new Set<ManagerResult["lacked"][number]>();
  /** The call here that did what a recorded one did, by the id that Relay gave then. A move changes the id in the record of a call, there and here. */
  const same = new Map<unknown, string>();
  const idHere = (id: unknown) => (chats.flatMap(({ tools }) => tools).find((tool) => tool.id === same.get(id))?.output as { id?: string } | undefined)?.id ?? id;
  let lateMs = 0;

  /** Notes what was saved so far while memory still has it, and when a value was taken out, which may be for a later message. Without `counts` it is no part of the result. */
  function note(counts = true) {
    for (const [messageId] of replies) for (const { value, at, ended } of memory.record(`run ${messageId}`).saves) {
      if ("content" in value) texts.set(value.versionId, ownValue(value));
      if (!counts) continue;
      const save = saves.get(value.versionId);
      if (!save && "content" in value) saves.set(value.versionId, { value: ownValue(value), from: value.sourceMessageId && again.has(value.sourceMessageId) ? value.sourceMessageId : messageId, after: since(at), until: null });
      if (save && ended && save.until === null) save.until = since("at" in ended ? ended.at : now());
    }
  }

  /** The chat before a message, as it really was. */
  const before = (chatId: string, messageId: string) => {
    const messages = given.find(({ id }) => id === chatId)?.messages ?? [];
    return messages.slice(0, Math.max(0, messages.findIndex(({ id }) => id === messageId)));
  };

  /** What a question may read of the chats: its own as it was, and those of its bot and project. */
  function readable(run: Run, chat: HostedChat): Array<{ chatId: string; message: Pick<Message, "id" | "role" | "text" | "createdAt"> }> {
    const placed = new Map(chats.flatMap(({ runs, projectId }) => runs.map((item) => [item.messageId, projectId ?? item.projectId ?? null])));
    return given.flatMap(({ id, botId, messages }) => {
      if (id === chat.id) return before(id, run.messageId!).map((message) => ({ chatId: id, message }));
      let project: string | null | undefined;
      return botId !== chat.botId ? [] : messages.filter((message) => {
        // A reply is in the project of its question. One that is not there yet has not been said.
        if (message.role === "user") project = placed.get(message.id);
        return project !== undefined && project === (run.projectId ?? null) && since(message.createdAt) <= clock.now() - start;
      }).map((message) => ({ chatId: id, message }));
    });
  }

  function searchChats(run: Run, chat: HostedChat, name: string, input: Record<string, unknown>) {
    const all = readable(run, chat), shown = ({ chatId, message }: (typeof all)[number]) => ({ conversationId: chatId, messageId: message.id, role: message.role, createdAt: message.createdAt, text: message.text.slice(0, 2000) });
    if (name === "history_read") return { messages: all.filter(({ chatId, message }) => chatId === input.conversationId && (input.messageId === undefined || input.messageId === message.id)).slice(Number(input.offset) || 0).slice(0, 10).map(shown) };
    const words = String(input.query ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [], hits = ({ message }: (typeof all)[number]) => words.filter((word) => message.text.toLowerCase().includes(word)).length;
    return all.filter((item) => hits(item) > 0).sort((a, b) => hits(b) - hits(a) || b.message.createdAt.localeCompare(a.message.createdAt)).slice(0, 12).map(shown);
  }

  async function say(chat: HostedChat, { messageId, text, begins = 0 }: { messageId: string; text: string; begins?: number }, late: number, checked: boolean) {
    const startedAt = now(), from = clock.now(), runId = `run ${messageId}`, reply = { text: "" as string | null, replyMs: 0, searchedChats: false };
    lateMs = Math.max(lateMs, late);
    replies.set(messageId, reply);
    const run: Run = { id: runId, conversationId: chat.id, messageId, ...memory.begin(chat.id), status: "running", startedAt };
    chat.messages.push({ id: messageId, role: "user", text, createdAt: startedAt });
    chat.runs.push(run);
    const earlier = before(chat.id, messageId);
    let step = 0, size = 0;
    const kept = earlier.findLastIndex((message) => (size += message.text.length) > transcript) + 1;
    try {
      const { text: said, played } = await model.reply({
        messageId, text, begins,
        state() {
          const { guidance, projects, memories } = memory.context({ runId, step: ++step }), bot = bots.find(({ id }) => id === chat.botId);
          return { step, guidance, workspace: { conversationId: chat.id, bot: bot ?? null, ...projects, allowedApps: [], ...memories,
            // Relay's model still has the chat before it. This one has begun with this message.
            ...earlier.length ? { earlierInThisChat: earlier.slice(kept).map(({ role, text }) => ({ role, text })), ...kept ? { earlierMessagesLeftOut: kept } : {} } : {} } };
        },
        call(name, recorded, gave) {
          const input = Object.fromEntries(Object.entries(recorded ?? {}).map(([field, value]) => [field, idHere(value)]));
          const tool = { id: `call ${chat.tools.length} of ${chat.id}`, runId, name, input, output: null as unknown, status: "completed" as const, createdAt: now(), step };
          chat.tools.push(tool);
          if (Object.hasOwn(memoryTools, name)) {
            const ask = (input: Record<string, unknown>) => memory.call({ runId, step, toolId: tool.id }, name, input);
            try {
              tool.output = gave && name === "project_page_suggest" ? suggested(ask, input) : ask(input);
              if (gave?.id) same.set(gave.id, tool.id);
            }
            catch (error) {
              if (!isRefusal(error)) throw error;
              tool.output = { error: (error as Error).message };
              if (gave) lacked.add("refused");
            }
            note(checked);
          } else if (name === "history_search" || name === "history_read") {
            reply.searchedChats = true;
            tool.output = searchChats(run, chat, name, input);
          } else {
            lacked.add("tools");
            tool.output = { error: "This tool is not available now." };
          }
          return tool.output;
        },
      });
      if (said) chat.messages.push({ id: `reply to ${messageId}`, role: "assistant", text: said, createdAt: now() });
      reply.text = played ? null : said;
      run.status = "completed";
    } catch (error) {
      if (!(error instanceof NoReply)) throw error;
      run.status = "failed";
    }
    reply.replyMs = clock.now() - from;
    run.finishedAt = now();
    // Relay does not wait for it before the next message.
    if (checked && run.status === "completed") checks.push(check(chat, run));
  }

  /** The check after a reply. */
  async function check(chat: HostedChat, run: Run) {
    let saved: RecordedCall[] = [];
    const before = chat.tools.length;
    await memory.afterReply(run.id, async (prompt, signal) => {
      const { text, ...of } = await model.complete(run.messageId!, prompt, signal);
      if (of.lacked) lacked.add("check");
      saved = of.saved ?? [];
      return text;
    }, new AbortController().signal);
    const own = chat.tools.slice(before).filter(({ runId, name }) => runId === run.id && name === "memory_save"), ended = run.memoryChecks?.at(-1);
    for (const { input, gave } of saved) {
      const tool = own.find((tool) => JSON.stringify(tool.input) === JSON.stringify(input));
      if (tool && gave?.id) same.set(gave.id, tool.id);
    }
    // One that ran out of time saved nothing by its schedule, which is no refusal.
    if (saved.length && (ended?.refused?.length || ended?.outcome === "failed")) lacked.add("refused");
    note();
  }

  /** What memory gave for a message, and what came of it. */
  function answerTo(check: string, messageId: string): ManagerAnswer {
    const reads = memory.record(`run ${messageId}`).reads.filter(({ path }) => path !== "check"), last = reads.at(-1);
    return { check, ...foundIn(reads, known, texts), inProject: host.run(`run ${messageId}`)!.projectId ?? null, readAt: last?.at ? since(last.at) : null, compared: [...new Set(reads.flatMap(({ projectId }) => projectId ?? []))], ...replies.get(messageId)! };
  }

  await play(clock, start, events, async ({ messageId, chatId, chosen, begins }, late) => {
    const chat = chats.find(({ id }) => id === chatId)!;
    chat.projectId = chosen;
    await say(chat, { messageId, begins, text: given.find(({ id }) => id === chatId)!.messages.find(({ id }) => id === messageId)!.text }, late, true);
  });
  await Promise.all(checks);
  note();

  const answers = new Map(questions.flatMap((question) => "messageId" in question ? [[question.check, answerTo(question.check, question.messageId)]] : []));
  for (const question of questions) if (!("messageId" in question)) {
    const wait = start + question.after - clock.now(), chat: HostedChat = { id: `chat of ${question.check}`, botId: question.botId, projectId: question.projectId, messages: [], runs: [], tools: [] };
    if (wait > 0) await clock.after(wait);
    chats.push(chat);
    // What it saves or forgets has no part in this, and the next question must not meet it.
    db.exec("SAVEPOINT question");
    await say(chat, { messageId: `question of ${question.check}`, text: question.text }, 0, false);
    answers.set(question.check, answerTo(question.check, `question of ${question.check}`));
    db.exec("ROLLBACK TO question; RELEASE question");
  }
  return { memory: memory.describe(), saves: [...saves.values()], lateMs, lacked: [...lacked], answers: questions.map(({ check }) => answers.get(check)!) };
}

/** Suggests a page again. Relay did not record its text, and nothing that a side is judged by comes of that: only the project is settled. One that waits was suggested here, and gives way as it did then. */
function suggested(ask: (input: Record<string, unknown>) => unknown, input: Record<string, unknown>): unknown {
  const first = ask({ ...input, text: "" }), { waitingId } = first as { waitingId?: string };
  return waitingId === undefined ? first : ask({ ...input, text: "", replaces: waitingId });
}

/** The model gave no reply. The replay goes on, as Relay does. */
export class NoReply extends Error {}
