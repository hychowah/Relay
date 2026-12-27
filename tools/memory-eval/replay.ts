// The program that a side of a private comparison runs in: `sides.ts` puts a
// copy of it beside the side's own source. It is a second host for that
// memory, with one chat for each question and no Relay around it. It has no
// network, sees only the side's files, and writes only to the working folder.
// It prints nothing, since what goes wrong here can hold private text.
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ReplayInputs, ReplayQuestion } from "../../server/evaluation/index.ts";
import type { ManagerDescription, MemoryHost, MemoryRead, openMemory } from "../../server/memory/index.ts";
import type { Message, Run } from "../../shared/types.ts";

/** A value by its id or, when the state had none of that id, as the side has it. */
export type Found = { versionId: string } | { projectId: string | null; key: string; content: string; appliesTo: string };
export type Answer = { check: string; retrieved: Found[]; given: Found[] };
/** What it sends: first whether it is cut off from any network, and then the result, or that there is none. Not why, since that could hold private text. */
export type Sent = { cutOff: boolean } | { failed: true } | { memory: ManagerDescription; answers: Answer[] };

/** Opens the side's memory on an empty database, loads the state and repeats what each question looked up. */
async function replay({ at, botId, state, questions }: ReplayInputs): Promise<Sent> {
  const { openMemory: open } = await import(join(import.meta.dirname, "server/memory/index.ts")) as { openMemory: typeof openMemory };
  // Nothing of it reaches the disk.
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY");
  const chats = questions.map((question, index) => {
    const message: Message = { id: `question ${index}`, role: "user", text: question.text, createdAt: at };
    const run: Run = { id: `run ${index}`, conversationId: `chat ${index}`, messageId: message.id, projectId: question.projectId, projectBy: "carried", status: "running", startedAt: at };
    return { id: run.conversationId, botId, projectId: null, messages: [message], runs: [run], tools: [] };
  });
  const host: MemoryHost = {
    chat: (id) => chats.find((chat) => chat.id === id),
    run: (id) => chats.flatMap(({ runs }) => runs).find((run) => run.id === id),
    bot: () => undefined,
    lastProject: () => null,
    // The questions only read, so nothing moves and nothing is forgotten.
    setChatProject() {}, setQuestionProject() {}, addCheck() {}, addTool() {}, corrected() {}, inUse: () => false, forgotten() {}, rewriteTools() {}, erased() {},
    transaction(work) {
      const [begin, commit, rollback] = db.isTransaction ? ["SAVEPOINT part", "RELEASE part", "ROLLBACK TO part; RELEASE part"] : ["BEGIN", "COMMIT", "ROLLBACK"];
      db.exec(begin);
      try {
        const result = work();
        db.exec(commit);
        return result;
      } catch (error) {
        db.exec(rollback);
        throw error;
      }
    },
    // The time stands still at the answer.
    clock: { now: () => Date.parse(at), after: () => new Promise(() => {}) },
    release: () => null,
  };
  const memory = open(db, host);
  memory.load(state);
  const known = new Set(state.memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId)));

  function answer({ check, lookups }: ReplayQuestion, index: number): Answer {
    const runId = `run ${index}`;
    memory.context({ runId, step: 1 });
    for (const [n, { tool, input }] of lookups.entries()) {
      try { memory.call({ runId, step: 1, toolId: `lookup ${n}` }, tool, input); }
      // A refusal is an answer of this memory: it found nothing.
      catch (error) { if ((error as { kind?: unknown }).kind === undefined) throw error; }
    }
    const { reads } = memory.record(runId);
    const given = (read: MemoryRead) => read.memories.map(({ versionId }) => versionId);
    const found = (of: (read: MemoryRead) => string[]): Found[] => [...new Map(reads.flatMap((read) => of(read).flatMap((versionId): Array<[string, Found]> => {
      if (known.has(versionId)) return [[versionId, { versionId }]];
      // One that only this memory knows says what it is once it was given.
      const value = read.memories.find((item) => item.versionId === versionId);
      return value && "content" in value ? [[versionId, { projectId: read.projectId, key: value.key, content: value.content, appliesTo: "" }]] : [];
    }))).values()];
    return { check, retrieved: found((read) => read.returned ?? given(read)), given: found(given) };
  }
  return { memory: memory.describe(), answers: questions.map(answer) };
}

const send = (message: Sent, then = () => {}) => process.send!(message, then);
process.on("disconnect", () => process.exit());
process.once("message", async (inputs: ReplayInputs) => {
  send(await replay(inputs).catch((): Sent => ({ failed: true })), () => process.exit());
});
send({ cutOff: Object.keys(networkInterfaces()).length === 0 });
