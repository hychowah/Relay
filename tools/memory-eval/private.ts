// Compares versions of memory on the user's own test cases, which a Relay on
// this computer hands out and whose results it keeps. Cases and results are
// private, so this prints ids, counts, times and fixed sentences, never what an
// error or a side says, and writes nothing of them to the disk.
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { ComparisonView, Kind, ManagerInputs, Recorded, ReplayInputs } from "../../server/evaluation/index.ts";
import { prices } from "../../server/provider-budget.ts";
import type { Source } from "../../server/releases.ts";
import type { Answer, Request } from "./agent.ts";
import type { Script } from "./models.ts";
import { asking, report } from "./private-report.ts";
import type { Does, Step } from "./replay.ts";
import { type Answers, type ReadySide, readSide, Sides, Unavailable } from "./sides.ts";

/** What went wrong, in a sentence with nothing private in it. Any other error is not shown. */
class Refused extends Error {}

const use = `Use: node --import tsx tools/memory-eval.ts --private retrieval [--case id] <side> <side> [<side> <side>]
     node --import tsx tools/memory-eval.ts --private manager [--case id] [--max-usd 0.50] <model>[:times]<side> <model>[:times]<side> ...
     node --import tsx tools/memory-eval.ts --open <id>
     node --import tsx tools/memory-eval.ts --rescore <id>
A side is [@build][+memory=build][+stage=build]. A build is a folder or a release, and without one this checkout.
A real model gets private text and costs money, so it runs only once you allow that, with a limit. --max-usd allows it at once.`;

const relay = `http://127.0.0.1:${Number(process.env.PORT ?? 3250)}`;

/** Asks Relay, and gives its answer when that has one of these statuses. */
async function ask(method: string, route: string, body?: object, also: number[] = []) {
  const answer = await fetch(relay + route, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) })
    .catch(() => { throw new Refused(`No Relay answers at ${relay}. Set PORT to its port.`); });
  if (!answer.ok && !also.includes(answer.status)) throw new Refused(`Relay refused this with status ${answer.status}.`);
  return { status: answer.status, body: answer.ok && answer.status !== 204 ? await answer.json() : undefined };
}

interface Run {
  sides: Sides;
  /** Relay's answer with the comparison, once it was asked for one. */
  asked?: ReturnType<typeof ask>;
  comparison?: string;
}

/** A script as a model. The time it waits is only counted. */
const scripted = (script: Script) => async (step: Step): Promise<Does> => {
  let ms = 0;
  const answer = await script(step, async (more) => { ms += more; });
  return typeof answer === "string" ? { ms, text: answer } : { ms, calls: [answer], rest: 0 };
};

/** What the model did then, as a model. Only a question that was not asked then gets no answer. */
const played = (recording: Recorded[]) => async ({ messageId, step, check: checks }: Step): Promise<Does> => {
  const { steps, end, check } = recording.find((one) => one.messageId === messageId) ?? { steps: [], end: { ms: 0, text: "" }, check: null };
  if (checks) return { ms: check?.ms ?? 0, text: check?.saved ? JSON.stringify({ memories: check.saved }) : "", lacked: !check?.whole };
  if (step <= steps.length) return steps[step - 1];
  return end.text === null ? { ms: end.ms, failed: true } : { ms: end.ms, text: end.text, played: true };
};

/** Says what a real model would be sent, and waits until the user has allowed it. With a limit the command allows it itself, since the user typed that. */
async function permitted(id: string, provider: string, maxUsd?: number) {
  const read = async () => (await ask("GET", `/api/comparisons/${id}`)).body as ComparisonView;
  const view = await read(), cases = view.permission!.cases;
  console.log(asking(view));
  if (maxUsd !== undefined) await ask("POST", `/api/comparisons/${id}/allow`, { provider, cases, maxUsd });
  else {
    console.log(`Waiting for your permission. Allow it in Relay, or stop and give a limit here with --max-usd.`);
    while ((await read()).permission?.state === "waiting") await delay(1000);
  }
}

/** Runs every attempt, four at a time, and gives the id of the comparison. */
async function compare(run: Run, kind: Kind, names: string[], scripts: Record<string, Script>, caseId?: string, maxUsd?: number): Promise<string> {
  const wanted = names.map((name) => {
    try { return readSide(name, kind); }
    catch (error) { throw new Refused((error as Error).message); }
  });
  const real = wanted.map(({ model = "" }) => Object.hasOwn(prices, model) ? prices[model].provider : undefined), providers = [...new Set(real.flatMap((provider) => provider ?? []))];
  const unknown = wanted.find(({ model }, side) => model !== undefined && model !== "recorded" && !real[side] && !Object.hasOwn(scripts, model));
  if (unknown) throw new Refused(`Unknown model ${unknown.model}. Known: recorded, ${[...Object.keys(scripts), ...Object.keys(prices)].join(", ")}.`);
  if (providers.length > 1) throw new Refused("The models of one comparison must be of one provider, so that one permission says who gets the text.");
  if (maxUsd !== undefined && !providers.length) throw new Refused("No side names a model that costs money, so there is nothing to limit.");
  const ready: ReadySide[] = [], out: string[] = [];
  for (const [index, side] of wanted.entries()) {
    try { ready.push(await run.sides.ready(side, real[index] !== undefined)); }
    catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      out.push(`${side.name} is unavailable: ${error.message}`);
    }
  }
  const reading = new Set(ready.flatMap(({ memory }, index) => wanted[index].model === "recorded" ? memory.stages.extraction?.id ?? "none" : []));
  if (!out.length && (reading.size > 1 || reading.has("none"))) out.push("With the recorded model the sides must have the same stage \"extraction\": what the model saved then came of the instructions in it, so nothing here can show what others would do. Name a model that answers.");
  if (out.length) throw new Refused(`${out.join("\n")}\nNo case was asked for.`);

  run.asked = ask("POST", "/api/comparisons", { kind, sides: ready.map(({ name, memory }, index) => ({ name, model: wanted[index].model, times: wanted[index].times, memory })), case: caseId }, [404, 409]);
  const made = await run.asked;
  if (!made.body) throw new Refused(made.status === 409 ? "This Relay keeps no test cases." : caseId === undefined ? "This Relay is older than private comparisons." : "Relay has no such test case.");
  const { id, attempts } = made.body as { id: string; attempts: Array<{ id: string; side: number }> };
  run.comparison = id;
  if (providers.length && attempts.length) await permitted(id, providers[0], maxUsd);

  /** Who answers an attempt of a side. */
  function answering(side: number, attempt: string, recording?: Recorded[]): Answers {
    const provider = real[side], model = wanted[side].model!;
    if (recording) return played(recording);
    if (!provider) return scripted(scripts[model]);
    return { provider, model, async send(request: Request) {
      const { body } = await ask("POST", `/api/attempts/${attempt}/model`, request, [404, 409]);
      // Without permission, or when what it uses has changed, the attempt is over.
      if (!body) throw new Error("Ended.");
      const answer = body as Answer;
      // The time for more tries would count as the side's own, and a check without an answer as one that saves nothing.
      if (answer.status >= 400) throw new Error("The provider failed.");
      return answer;
    } };
  }

  async function attempt({ id, side }: (typeof attempts)[number]) {
    const { body: inputs } = await ask("POST", `/api/attempts/${id}/start`, undefined, [404, 409]) as { body?: ReplayInputs | ManagerInputs & { recording?: Recorded[] } };
    // What it needs is gone, and Relay has noted that.
    if (!inputs) return;
    const began = performance.now();
    const tried = !("events" in inputs) ? ready[side].lookUp(inputs) : (({ recording, ...given }) =>
      // A side is not given the recording, which holds what the old memory was told.
      ready[side].sayAgain(given, answering(side, id, recording)))(inputs);
    const result = await tried.then((result) => ({ ms: performance.now() - began, ...result, memory: undefined }), () => ({ failed: true }));
    // A stop ends the attempt, which did not fail.
    if (run.sides.closed) return;
    const { status } = await ask("PUT", `/api/attempts/${id}`, result, [400, 404, 409]);
    if (status === 400) await ask("PUT", `/api/attempts/${id}`, { failed: true }, [404, 409]);
  }
  const waiting = [...attempts];
  await Promise.all(Array.from({ length: 4 }, async () => { for (let next = waiting.shift(); next && !run.sides.closed; next = waiting.shift()) await attempt(next); }));
  await ask("POST", `/api/comparisons/${id}/end`);
  return id;
}

/** Runs the command, and gives its exit code. */
export async function runPrivate(args: string[], scripts: Record<string, Script>): Promise<number> {
  const kind = args.some((arg, index) => arg === "--private=manager" || arg === "--private" && args[index + 1] === "manager") ? "manager" : "retrieval";
  const run: Run = { sides: new Sides(async (id) => (await ask("GET", `/api/releases/${id}/files`, undefined, [404])).body as Source | undefined, kind) };
  /** Also when Relay is only just making it, but without waiting long. */
  const end = () => Promise.race([delay(5000), (async () => {
    run.comparison ??= ((await run.asked)?.body as { id: string } | undefined)?.id;
    if (run.comparison) await ask("POST", `/api/comparisons/${run.comparison}/end`);
  })().catch(() => {})]);
  /** Says only what is known to be safe: an error can quote a case. */
  const explain = (error: unknown) => console.error(error instanceof Refused ? error.message : `The command failed${run.comparison ? ` in comparison ${run.comparison}` : ""}.`);
  let failed = false;
  const fail = async (error: unknown) => {
    // More can follow, and each must be caught, or Node shows it.
    if (failed) return;
    failed = true;
    run.sides.close();
    await end();
    explain(error);
    process.exit(1);
  };
  process.on("uncaughtException", fail).on("unhandledRejection", fail);
  const signals = ([["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const).map(([signal, code]) => [signal, async () => {
    run.sides.close();
    await end();
    console.error(`Stopped.${run.comparison ? ` What was done is in comparison ${run.comparison}.` : ""}`);
    process.exit(code);
  }] as const);
  for (const [signal, stop] of signals) process.once(signal, stop);

  try {
    const { values, positionals } = (() => {
      try { return parseArgs({ args, options: { private: { type: "string" }, case: { type: "string" }, "max-usd": { type: "string" }, open: { type: "string" }, rescore: { type: "string" } }, allowPositionals: true }); }
      catch { throw new Refused(use); }
    })();
    const kept = values.open ?? values.rescore, limit = values["max-usd"];
    if (kept !== undefined ? positionals.length || values.private || values.case || values.open && values.rescore : values.private !== kind || positionals.length < 2 || positionals.length > 4 || limit !== undefined && (kept !== undefined || !(Number(limit) > 0))) throw new Refused(use);
    const id = kept ?? await compare(run, kind, positionals, scripts, values.case, limit === undefined ? undefined : Number(limit));
    // Its stop has the last word.
    if (run.sides.closed) return await new Promise(() => {});
    const { body } = await ask(values.rescore ? "POST" : "GET", `/api/comparisons/${encodeURIComponent(id)}${values.rescore ? "/score" : ""}`, undefined, [404]);
    if (!body) throw new Refused("Relay has no such comparison.");
    console.log(report(body as ComparisonView));
    return kept === undefined && (body as ComparisonView).cases.some(({ sides }) => sides.some(({ status }) => status !== "done")) ? 1 : 0;
  } catch (error) {
    if (run.sides.closed) return await new Promise(() => {});
    await end();
    explain(error);
    return 1;
  } finally {
    run.sides.close();
  }
}
