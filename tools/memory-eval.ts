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
        paid: !Object.hasOwn(scripts, model), run: models.model(model) };
    });
    return { models, sides };
  } catch (error) {
    return stop(error);
  }
}

const { models, sides } = readCommand();
// However this ends, the user must know what is left of their limit.
process.once("exit", () => { if (sides.some((side) => side.paid)) console.log(`Spent $${models.spent().toFixed(4)}.`); });
process.once("SIGINT", () => process.exit(130));

type Run = Side["runs"][number];
async function runCase({ checkout, run, paid }: (typeof sides)[number], index: number): Promise<Run> {
  const spentUp = { case: index, unfinished: "The spending limit was reached." };
  if (paid && models.ranOut()) return spentUp;
  try {
    const { projects, steps } = cases[index], relay = await startRelay({ checkout, projects, ...run });
    try {
      const replies: Reply[] = [];
      for (const { chat, text, after } of steps) replies.push(await relay.say(chat, text, after));
      const evidence = await relay.evidence();
      return paid && models.ranOut() ? spentUp : { case: index, replies, evidence, checks: score(cases[index], replies, evidence) };
    } finally {
      await relay.close();
    }
  } catch (error) {
    if (paid && models.ranOut()) return spentUp;
    return { case: index, unfinished: (error as Error).message };
  }
}

const date = new Date().toISOString();
const runs: Run[][] = sides.map(() => []);
// Round by round, so that the sides run side by side and a limit that is reached leaves each about as far.
const waiting = Array.from({ length: Math.max(...sides.map((side) => side.times)) }, (_, round) => cases.flatMap((_, index) =>
  sides.flatMap((side, at) => round < side.times ? [async () => { runs[at].push(await runCase(side, index)); }] : []))).flat();
// Four Relays at once.
await Promise.all(Array.from({ length: 4 }, async () => { for (let next = waiting.shift(); next; next = waiting.shift()) await next(); }));

const result: Result = { date, cases, sides: sides.map(({ name, commit, uncommitted, run }, at) =>
  ({ name, model: run.model, commit, uncommitted, usd: run.spent(), runs: runs[at] })) };
const folder = resolve("tmp/memory-eval", date.replace(/[:.]/g, "-"));
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, "result.json"), JSON.stringify(result, (_, value) => value instanceof RegExp ? value.source : value, 2) + "\n");
writeFileSync(join(folder, "report.html"), page(result));

const { rows, changed } = compare(result);
result.sides.forEach(({ name, runs }, side) => {
  const { passed, of } = total(rows, side), unfinished = runs.flatMap((run) => "unfinished" in run ? [run.unfinished] : []);
  console.log(`${name}: ${passed} of ${of} checks right${unfinished.length ? `; ${runs.length - unfinished.length} of ${runs.length} runs finished: ${[...new Set(unfinished)].join(" ")}` : ""}`);
});
for (const row of changed) {
  console.log(`\nDiffers: "${cases[row.case].steps[row.step].text}" (${row.kind})`);
  row.sides.forEach((checks, side) => {
    const wrong = new Set(checks.flatMap((check) => check.failure ? [failures[check.failure]] : []));
    console.log(`  ${result.sides[side].name}: ${checks.filter((check) => check.passed).length} of ${checks.length}${wrong.size ? `. ${[...wrong].join(". ")}` : ""}`);
  });
}
console.log(`\nReport: ${join(folder, "report.html")}`);
if (result.sides.some((side) => side.runs.some((run) => "unfinished" in run))) process.exitCode = 1;
