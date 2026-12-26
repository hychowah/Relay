// Runs the made-up conversations of tests/fixtures/memory-eval on one or more
// sides, each a model on a version of Relay, and writes what differs between
// them. See docs/development.md, "Memory evaluation".
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { providerConnection } from "../server/runtime.ts";
import { cases } from "../tests/fixtures/memory-eval/cases.ts";
import { scripts } from "../tests/fixtures/memory-eval/scripts.ts";
import { sideModels } from "./memory-eval/models.ts";
import { type Reply, startRelay } from "./memory-eval/relay.ts";
import { compare, failures, page, type Result, type Side, total } from "./memory-eval/report.ts";
import { score } from "./memory-eval/score.ts";

function stop(reason: unknown): never {
  console.error(`${reason instanceof Error ? reason.message : reason}\nUse: node --import tsx tools/memory-eval.ts [--max-usd 1.50] <model>[:times][@checkout] ...`);
  process.exit(1);
}

type Run = Side["runs"][number];

/** Everything that can be wrong with the command line stops here, before anything starts. */
function readCommand() {
  try {
    const { values, positionals } = parseArgs({ options: { "max-usd": { type: "string" } }, allowPositionals: true });
    const limit = values["max-usd"];
    if (limit !== undefined && !(Number(limit) > 0)) throw new Error("--max-usd must be an amount in US dollars.");
    if (!positionals.length) throw new Error("Name at least one side.");
    const models = sideModels(scripts, providerConnection(resolve(process.env.RELAY_DATA_DIR ?? "runtime")), limit === undefined ? undefined : Number(limit));
    const sides = positionals.map((name) => {
      const [, model, times = "1", folder] = /^([^:@]+)(?::([1-9]\d*))?(?:@(.+))?$/.exec(name) ?? stop(`${name} is not a side.`);
      const checkout = folder ? resolve(folder) : fileURLToPath(new URL("..", import.meta.url));
      if (!existsSync(join(checkout, "server/runtime.ts"))) throw new Error(`${checkout} is no checkout of Relay.`);
      const git = (...args: string[]) => execFileSync("git", ["--no-optional-locks", "-C", checkout, ...args], { encoding: "utf8" }).trim();
      return { name, checkout, times: Number(times), commit: git("rev-parse", "--short", "HEAD"), uncommitted: git("status", "--porcelain") !== "",
        paid: !Object.hasOwn(scripts, model), model: models.model(model).model, runs: [] as Run[], costs: [] as Array<() => number> };
    });
    return { models, sides };
  } catch (error) {
    return stop(error);
  }
}

const { models, sides } = readCommand();
// However this ends, the user must know what is left of their limit.
process.once("exit", () => { if (sides.some((side) => side.paid)) console.log(`Spent $${models.spent().toFixed(4)}.`); });
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) process.once(signal, () => process.exit(code));

async function runCase({ checkout, model, paid, costs }: (typeof sides)[number], index: number): Promise<Run> {
  const run = models.model(model);
  costs.push(run.spent);
  // Neither says anything about the version, so such a run is not judged, and not paid for any longer.
  const stopped = () => paid && models.ranOut() ? "The spending limit was reached."
    : run.waited() ? "It had to wait until the spending limit had room for its next request, which makes Relay look slow." : undefined;
  if (stopped()) return { case: index, unfinished: stopped()! };
  try {
    const { projects, steps } = cases[index], relay = await startRelay({ checkout, projects, ...run });
    try {
      const replies: Reply[] = [];
      for (const { chat, text, after } of steps) {
        replies.push(await relay.say(chat, text, after));
        if (stopped()) return { case: index, unfinished: stopped()! };
      }
      const evidence = await relay.evidence();
      return stopped() ? { case: index, unfinished: stopped()! } : { case: index, replies, evidence, checks: score(cases[index], replies, evidence) };
    } finally {
      await relay.close();
    }
  } catch (error) {
    return { case: index, unfinished: stopped() ?? (error as Error).message };
  }
}

const date = new Date().toISOString();
const folder = resolve("tmp/memory-eval", date.replace(/[:.]/g, "-"));
mkdirSync(folder, { recursive: true });
/** Writes what there is so far, so that a stop loses no answer that was paid for. */
function save(): Result {
  const result: Result = { date, cases, sides: sides.map(({ name, model, commit, uncommitted, costs, runs }) =>
    ({ name, model, commit, uncommitted, usd: costs.reduce((sum, cost) => sum + cost(), 0), runs })) };
  writeFileSync(join(folder, "result.json"), JSON.stringify(result, (_, value) => value instanceof RegExp ? value.source : value, 2) + "\n");
  return result;
}

// Round by round, so that the sides run side by side and a limit that is reached leaves each about as far.
const waiting = Array.from({ length: Math.max(...sides.map((side) => side.times)) }, (_, round) => cases.flatMap((_, index) =>
  sides.flatMap((side) => round < side.times ? [async () => { side.runs.push(await runCase(side, index)); save(); }] : []))).flat();
// Four Relays at once.
await Promise.all(Array.from({ length: 4 }, async () => { for (let next = waiting.shift(); next; next = waiting.shift()) await next(); }));

const result = save();
writeFileSync(join(folder, "report.html"), page(result));

const { rows, changed, reasons } = compare(result);
result.sides.forEach(({ name, runs }, side) => {
  const { passed, of } = total(rows, side), unfinished = runs.flatMap((run) => "unfinished" in run ? [run.unfinished] : []);
  console.log(`${name}: ${passed} of ${of} checks right${unfinished.length ? `; ${runs.length - unfinished.length} of ${runs.length} runs finished: ${[...new Set(unfinished)].join(" ")}` : ""}`);
});
for (const row of [...changed, ...reasons]) {
  console.log(`\nDiffers: "${cases[row.case].steps[row.step].text}" (${row.kind})`);
  row.sides.forEach((checks, side) => {
    const wrong = new Set(checks.flatMap((check) => check.failure ? [failures[check.failure]] : []));
    console.log(`  ${result.sides[side].name}: ${checks.filter((check) => check.passed).length} of ${checks.length}${wrong.size ? `. ${[...wrong].join(". ")}` : ""}`);
  });
}
console.log(`\nReport: ${join(folder, "report.html")}`);
if (result.sides.some((side) => side.runs.some((run) => "unfinished" in run))) process.exitCode = 1;
