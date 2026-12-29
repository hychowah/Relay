// The ordinary chats of a study: which model on which version of Relay gets which
// chat check, each check in a throwaway Relay of its own that has the app under
// test, and what Relay's own record then says that the agent consulted.
import type { Called, ChatPlace, ChatRun, Ending, Offered, Study, StudyModels } from "../../server/evaluation/index.ts";
import { type ProviderConnection, refuse } from "../../server/provider-connection.ts";
import { modelNamed, shuffled } from "./answers.ts";
import { offeredBy } from "./app-source.ts";
import { delivered } from "./delivered.ts";
import { Refused } from "./refused.ts";
import { startRelay, versionIn } from "./relay.ts";

/** So many at once. Each request holds back the most that it can cost, so more at once would need a higher limit. */
const lanes = 2;
/** A reply that takes longer is stopped. The agent can take many steps for one. */
const longestMs = 10 * 60_000;

/** Plans a run from `<model>[:times][@checkout]` for each side. Every side gets every chat check, so many times. */
export function planChats(study: Study, wanted: string[], offered: Offered, known: StudyModels): ChatRun {
  const { chats } = study.frozen()!, models: ChatRun["plan"]["models"] = {};
  if (!chats.length) throw new Refused("This study has no chat check.");
  const sides = wanted.map((one) => {
    const [, model, times = "1", folder] = /^([^:@]+)(?::([1-9]\d*))?(?:@(.+))?$/.exec(one) ?? [];
    if (!model) throw new Refused("Name each side as <model>[:times][@checkout], such as deepseek-flash:2.");
    models[model] = modelNamed(model, known);
    const { checkout, commit, uncommitted } = (() => {
      try { return versionIn(folder); }
      catch { throw new Refused("One of these folders is no checkout of Relay."); }
    })();
    return { times: Number(times), side: { model, checkout, commit: `${commit}${uncommitted ? " with uncommitted changes" : ""}` } };
  });
  if (new Set(sides.map(({ side: { model, checkout } }) => JSON.stringify([model, checkout]))).size < sides.length) throw new Refused("Name each model once for each checkout. For more chats, write how many times, such as deepseek-flash:2.");
  return study.planChats(models, sides.map(({ side }) => side), offered, shuffled(sides.flatMap(({ times }, side) => chats.flatMap(({ id }) => Array.from({ length: times }, () => ({ question: id, side }))))));
}

type Recorded = Awaited<ReturnType<Awaited<ReturnType<typeof startRelay>>["record"]>>;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const whole = { whole: 2, partly: 1, not: 0 };

/** Each call of the agent with whether its result reached the model. `bodies`: the requests of the chat that were answered. */
function callsOf(tools: Recorded["tools"], bodies: string[], ranked: string): Called<Buffer>[] {
  const all = tools.flatMap(({ picture }) => picture ?? []);
  // The agent can make a picture smaller, so one that is not there as it was can be there all the same.
  const smaller = bodies.some((body) => delivered(body, { data: null }, all, ranked).pictures.changed > 0);
  return tools.map(({ name, input, output, picture }) => {
    const own = picture ? [picture] : [], evidence = { data: isObject(output) && "data" in output ? output.data : output };
    // A result stands in every later request, and the agent can cut it in each.
    const { pictures: _, ...reached } = bodies.map((body) => delivered(body, evidence, [], ranked)).reduce((best, one) => whole[one.text] > whole[best.text] || one.passages.sent > best.passages.sent ? one : best, delivered("{}", evidence, [], ranked));
    const same = bodies.some((body) => delivered(body, evidence, own, ranked).pictures.same) ? own.length : 0;
    return { tool: name, input, output, ...picture ? { picture } : {}, reached: { ...reached, pictures: { same, changed: smaller ? own.length - same : 0, of: own.length } } };
  });
}

/** What came of a chat, by Relay's own record of it. Undefined: Relay did not get as far as a reply. */
function endingOf(record: Recorded | undefined, bodies: string[], ranked: string, broken: "broken off" | "failed" | undefined): Ending {
  const run = record?.runs[0];
  if (!run) return { state: broken ?? "failed" };
  const text = record.messages.filter(({ role }) => role === "assistant").map((message) => message.text).join("\n").trim();
  // What Relay itself saved after the reply is no call of the agent's.
  const calls = callsOf(record.tools.filter(({ createdAt }) => createdAt <= run.finishedAt!), bodies, ranked), ms = Date.parse(run.finishedAt!) - Date.parse(run.startedAt);
  if (run.status === "completed") return { state: text ? "answered" : "no text", ...text ? { text } : {}, calls, ms };
  return { state: run.status === "failed" ? broken ?? "failed" : "timed out", calls, ms };
}

/** Holds every chat of a run that has no state yet, until all have a state or the run may not go on. */
export async function chatAll(study: Study, run: ChatRun, models: StudyModels, longest = longestMs): Promise<void> {
  const { source, chats } = study.frozen()!, waiting = run.plan.places.filter(({ id }) => run.outcomes().get(id)!.state === "not run");
  let ended = false;

  async function chat({ id, question, side }: ChatPlace) {
    run.offers(await offeredBy(source));
    if (run.obstacle() || !["given", "none needed"].includes(run.permission(models).state)) { ended = true; return; }
    const { text, screen, without, decided } = chats.find((one) => one.id === question)!, { model, checkout } = run.plan.sides[side], way = run.connect(models, id), bodies: string[] = [];
    const connection: ProviderConnection = { status: async () => ({ hasKey: true, keyStatus: "" }), async send(mode, path, request) {
      const answer = await way.send(mode as Parameters<typeof way.send>[0], path, request as Parameters<typeof way.send>[2]);
      if (answer) bodies.push(Buffer.from(request.body!).toString());
      // Without a hint to try again, since nothing is asked twice.
      return answer ?? refuse("The study sends nothing more in this chat.");
    } };
    const relay = await startRelay({ checkout, model, connection, provider: run.plan.models[model].provider, projects: decided ? [decided.project] : [], apps: [source.app], longestReplyMs: longest })
      .catch(() => { throw new Refused("A version of Relay did not start. Is npm ci done in its checkout?"); });
    try {
      // What goes wrong here shows in the record, or in that there is none.
      const record = await (async () => {
        await relay.open("chat", { screen, ...decided ? { project: decided.project, decided } : {}, ...without ? { apps: ["browser", "files"] } : {} });
        await relay.say("chat", text).catch(() => {});
        // Its check after the reply is paid for too.
        await relay.quiet().catch(() => {});
        return relay.record("chat");
      })().catch(() => undefined);
      run.finish(id, endingOf(record, bodies, source.search.ranked, way.ended()));
    } finally {
      await relay.close();
    }
    // Not allowed, not reached or turned away: the next would fare the same.
    if (run.outcomes().get(id)!.state === "not run" || run.halted()) ended = true;
  }

  // A failure of one lane is told once the chat in the other has ended, since that is paid for.
  const failures = await Promise.all(Array.from({ length: lanes }, async () => {
    try { while (!ended && waiting.length) await chat(waiting.shift()!); }
    catch (error) { ended = true; return [error]; }
    return [];
  }));
  for (const error of failures.flat()) throw error;
}
