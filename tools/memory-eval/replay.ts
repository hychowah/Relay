// The program that a side of a private comparison runs in: `sides.ts` puts a
// copy of it, and of the files it uses, beside the side's own source. It is a
// second host for that memory, with no Relay around it. It has no network, sees
// only the side's files, and writes only to a memory of its own. It prints
// nothing, since what goes wrong here can hold private text.
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { ManagerInputs, ManagerResult, RecordedCall, ReplayAnswer, ReplayInputs, ReplayQuestion } from "../../server/evaluation/index.ts";
import type { ManagerDescription, ManagerModule } from "../../server/memory/index.ts";
import { type Answer, agentModel, type Named, type Request } from "./agent.ts";
import { type Model, NoReply, sayAgain } from "./again.ts";
import { foundIn, hadIn, type HostedChat, isRefusal, replayHost } from "./replay-host.ts";
import { SimulatedClock } from "./schedule.ts";

/** What a model that is no real one is asked: one step of a reply, or the check after one. */
export interface Step {
  /** The message that it answers or checks. */
  messageId: string;
  /** Which step of the answer, from 1. 0: the check. */
  step: number;
  check: boolean;
  /** The user's message, or the check's whole prompt. */
  text: string;
  /** What memory gives with this step. */
  state: string;
  /** What each tool of this reply gave back, oldest first. */
  results: string[];
}

/** What it does after `ms` milliseconds: it ends the reply, calls tools, of which the next step comes `rest` milliseconds later, or fails. `played`, `lacked`, `saved`: see `Model`, and `gave`: see `RecordedCall`. */
export type Does = { ms: number } & ({ text: string; played?: boolean; lacked?: boolean; saved?: RecordedCall[] } | { calls: Array<Pick<RecordedCall, "tool" | "input"> & Partial<RecordedCall>>; rest: number } | { failed: true });

/** What it is given: a lookup to repeat, or messages to say again, by a real model if one is named. Then the answers to what it asks. */
export type Given = { retrieval: ReplayInputs } | { manager: ManagerInputs; real?: Omit<Named, "effort"> } | { answer: Answer; of: number } | { does: Does; of: number };

/** What it sends: first whether it is cut off from any network, then what it asks a model, and last the result, or that there is none. Not why, since that could hold private text. */
export type Sent = { cutOff: boolean } | { failed: true } | { step: Step; of: number } | { request: Request; of: number } | { memory: ManagerDescription } & ({ answers: ReplayAnswer[] } | ManagerResult);

const load = () => import(join(import.meta.dirname, "server/memory/index.ts")) as Promise<ManagerModule>;

/** Opens the side's memory on an empty database, loads the state and repeats what each question looked up. */
async function lookUp({ at, botId, state, questions }: ReplayInputs): Promise<Sent> {
  const { openMemory } = await load();
  const chats = questions.map((question, index): HostedChat => ({
    id: `chat ${index}`, botId, projectId: null, messages: [{ id: `question ${index}`, role: "user", text: question.text, createdAt: at }], tools: [],
    runs: [{ id: `run ${index}`, conversationId: `chat ${index}`, messageId: `question ${index}`, projectId: question.projectId, projectBy: "carried", status: "running", startedAt: at }],
  }));
  // The time stands still at the answer.
  const { db, host } = replayHost(chats, [], { now: () => Date.parse(at), after: () => new Promise(() => {}) }), memory = openMemory(db, host);
  memory.load(state);
  const known = new Set(state.memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId)));

  function answer({ check, lookups }: ReplayQuestion, index: number): ReplayAnswer {
    const runId = `run ${index}`;
    let ms = 0;
    const timed = (work: () => unknown) => {
      const began = performance.now();
      try { work(); } finally { ms += performance.now() - began; }
    };
    timed(() => memory.context({ runId, step: 1 }));
    const [run] = chats[index].runs;
    for (const [n, { tool, input, projectId }] of lookups.entries()) {
      run.projectId = projectId;
      try { timed(() => memory.call({ runId, step: 1, toolId: `lookup ${n}` }, tool, input)); }
      // It found nothing.
      catch (error) { if (!isRefusal(error)) throw error; }
    }
    const { reads } = memory.record(runId), found = foundIn(reads, known);
    return { check, ...found, had: hadIn(reads, found.given, ms) };
  }
  return { memory: memory.describe(), answers: questions.map(answer) };
}

/** Says the messages again, with a model that the command has. Its time is only counted. */
async function sayThem(inputs: ManagerInputs): Promise<Sent> {
  const module = await load(), clock = new SimulatedClock(Date.parse(inputs.at));
  const does = async (step: Step, signal?: AbortSignal) => {
    const next = await clock.hold(ask(step));
    await clock.after(next.ms, signal);
    if ("failed" in next) throw new NoReply();
    return next;
  };
  const model: Model = {
    async reply({ messageId, text, begins, state, call }) {
      await clock.after(begins);
      for (const results: string[] = [];;) {
        const { step, guidance, workspace } = state(), next = await does({ messageId, step, check: false, text, state: `${guidance}\n${JSON.stringify(workspace)}`, results });
        if ("text" in next) return next;
        for (const { tool, input, gave } of next.calls) results.push(JSON.stringify(call(tool, input, gave)));
        await clock.after(next.rest);
      }
    },
    async complete(messageId, prompt, signal) {
      const next = await does({ messageId, step: 0, check: true, text: prompt, state: "", results: [] }, signal);
      return "text" in next ? next : { text: "" };
    },
  };
  return clock.run(sayAgain(inputs, module, clock, model));
}

/** The same with a real model, which takes its own time. */
async function askAgent(inputs: ManagerInputs, real: Omit<Named, "effort">): Promise<Sent> {
  const module = await load(), clock = new SimulatedClock(Date.parse(inputs.at), true);
  const model = await agentModel(clock, { ...real, effort: inputs.effort }, (request) => new Promise((done) => { send({ request, of: requested.push(done) - 1 }); }));
  const result = await clock.run(sayAgain(inputs, module, clock, model));
  if (model.failed()) throw new Error("A model gave no answer.");
  return result;
}

const send = (message: Sent, then = () => {}) => process.send!(message, then);
const asked: Array<(does: Does) => void> = [], requested: Array<(answer: Answer) => void> = [];
const ask = (step: Step) => new Promise<Does>((done) => { send({ step, of: asked.push(done) - 1 }); });

process.on("disconnect", () => process.exit());
process.on("message", async (given: Given) => {
  if ("does" in given) return asked[given.of](given.does);
  if ("answer" in given) return requested[given.of](given.answer);
  send(await ("retrieval" in given ? lookUp(given.retrieval) : given.real ? askAgent(given.manager, given.real) : sayThem(given.manager)).catch((): Sent => ({ failed: true })), () => process.exit());
});
// With an agent it has an address that reaches only itself.
send({ cutOff: Object.values(networkInterfaces()).flat().every((address) => process.argv[2] === "agent" && address?.internal) });
