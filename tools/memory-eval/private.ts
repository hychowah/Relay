// Compares versions of memory on the user's own test cases, which a Relay on
// this computer hands out and whose results it keeps. Cases and results are
// private, so this prints ids, counts, times and fixed sentences, never what an
// error or a side says, and writes only to the folder that Relay names.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { ComparisonView, ReplayInputs } from "../../server/evaluation/index.ts";
import type { Source } from "../../server/releases.ts";
import { type ReadySide, readSide, Sides, Unavailable } from "./sides.ts";

/** What went wrong, in a sentence with nothing private in it. Any other error is not shown. */
class Refused extends Error {}

const use = `Use: node --import tsx tools/memory-eval.ts --private retrieval [--case id] <side> <side> [<side> <side>]
     node --import tsx tools/memory-eval.ts --open <id>
     node --import tsx tools/memory-eval.ts --rescore <id>
A side is [@build][+memory=build][+stage=build]. A build is a folder or a release, and without one this checkout.`;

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

/** Runs every attempt, four at a time, and gives the id of the comparison. */
async function compare(run: Run, names: string[], caseId?: string): Promise<string> {
  const wanted = names.map((name) => {
    try { return readSide(name); }
    catch (error) { throw new Refused((error as Error).message); }
  }), ready: ReadySide[] = [], out: string[] = [];
  for (const side of wanted) {
    try { ready.push(await run.sides.ready(side)); }
    catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      out.push(`${side.name} is unavailable: ${error.message}`);
    }
  }
  if (out.length) throw new Refused(`${out.join("\n")}\nNo case was asked for.`);

  run.asked = ask("POST", "/api/comparisons", { sides: ready.map(({ name, memory }) => ({ name, memory })), case: caseId }, [404, 409]);
  const made = await run.asked;
  if (!made.body) throw new Refused(made.status === 409 ? "This Relay keeps no test cases." : caseId === undefined ? "This Relay is older than private comparisons." : "Relay has no such test case.");
  const { id, folder, attempts } = made.body as { id: string; folder: string; attempts: Array<{ id: string; side: number }> };
  run.comparison = id;

  async function attempt({ id, side }: (typeof attempts)[number]) {
    const { body: inputs } = await ask("POST", `/api/attempts/${id}/start`, undefined, [404, 409]) as { body?: ReplayInputs };
    // What it needs is gone, and Relay has noted that.
    if (!inputs) return;
    // Its own, so that it finds nothing of another side there.
    const work = join(folder, id);
    const tried = async () => {
      mkdirSync(work, { mode: 0o700 });
      const began = performance.now(), answers = await ready[side].run(inputs, work);
      return { ms: performance.now() - began, answers };
    };
    // One that did not start lost its folder, which Relay empties when a chat or a case is deleted.
    const result = await tried().catch((error) => { if (error instanceof Unavailable) return tried(); throw error; }).catch(() => ({ failed: true }));
    rmSync(work, { recursive: true, force: true });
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

const plural = (count: number, one: string, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;

/** The comparison as text, with nothing private in it. */
function report({ id, status, sides, differs, cause, cases, counted, unjudged, outdated, leftOut, removed }: ComparisonView): string {
  const attempts = cases.flatMap((item) => item.sides), count = (wanted: string) => attempts.filter((attempt) => attempt.status === wanted).length;
  const words = { right: "right", wrong: "wrong", "not ready": "not there yet", "out of reach": "out of reach", "to review": "to be judged", "not tested": "not tested" };
  const lines = [`Comparison ${id}${status === "done" ? "" : `, ${status}`}: ${plural(counted, "check")} on ${plural(cases.length, "case")}. No model ran, so it cost $0.`];
  sides.forEach(({ name, right, wrong, notThere, outOfReach, toReview, better }, index) => {
    const ms = attempts.reduce((sum, attempt) => sum + (attempt.side === index && attempt.ms || 0), 0);
    lines.push(`  ${name}: ${right} right, ${wrong} wrong, ${notThere} not there yet, ${outOfReach} out of reach, ${toReview} to be judged; right where another is wrong: ${better}; ${(ms / 1000).toFixed(1)} s`);
  });
  lines.push(cause ? `Only the stage "${cause}" differs, so what differs in the results comes from it.`
    : differs.length ? `What differs: ${differs.join(", ")}. Nobody can tell from this which part helped.` : "The sides are the same version of memory.");
  // Nobody's search could have found these.
  const most = (of: "notThere" | "outOfReach") => Math.max(0, ...sides.map((side) => side[of])), [early, beyond] = [most("notThere"), most("outOfReach")];
  if (early) lines.push(`Not there yet: ${plural(early, "check needs", "checks need")} a value that memory did not have, as the check says it, when the answer was made. No search of it could have found that.`);
  if (beyond) lines.push(`Out of reach: ${plural(beyond, "check needs", "checks need")} a value that memory had then, but only in another project than the question was in, or for another bot. No search for that question could have found it.`);
  for (const { id, unavailable, chatSearch, sides: tried } of cases) {
    const found = chatSearch === null ? "nobody has named the message that decided it" : `a search of the chats ${chatSearch ? "finds" : "does not find"} the message that decided it`;
    lines.push(unavailable ? `  case ${id}: cannot be used now (${unavailable})`
      : `  case ${id}: ${tried.map(({ side, status, checks }) => `${sides[side].name}: ${status === "done" ? checks.map(({ result }) => words[result]).join(", ") || "no check that counts" : status}`).join("; ")}; ${found}`);
  }
  const left = [[leftOut.incomplete, "incomplete"], [leftOut.disputed, "not confirmed"], [leftOut.excluded, "taken out"], [leftOut.unavailable, "unavailable"], [leftOut.unseen, "kept for a first use"]] as const;
  lines.push(`Cases left out: ${left.map(([count, why]) => `${count} ${why}`).join(", ")}.`);
  if (unjudged) lines.push(`Judged by nobody yet: ${unjudged}.`);
  if (outdated) lines.push(`Results that no longer hold: ${plural(outdated, "check")}. Score them again with --rescore ${id}, or compare again where the question has changed.`);
  if (count("failed")) lines.push(`${plural(count("failed"), "attempt")} failed: that version did not manage the case.`);
  if (count("ended")) lines.push(`${plural(count("ended"), "attempt")} ended early: stopped, or what the case uses changed.`);
  if (removed) lines.push(`${plural(removed, "attempt")} gone since, with a forgotten value, a deleted chat or a deleted case.`);
  return lines.join("\n");
}

/** Runs the command, and gives its exit code. */
export async function runPrivate(args: string[]): Promise<number> {
  const run: Run = { sides: new Sides(async (id) => (await ask("GET", `/api/releases/${id}/files`, undefined, [404])).body as Source | undefined) };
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
      try { return parseArgs({ args, options: { private: { type: "string" }, case: { type: "string" }, open: { type: "string" }, rescore: { type: "string" } }, allowPositionals: true }); }
      catch { throw new Refused(use); }
    })();
    const kept = values.open ?? values.rescore;
    if (kept !== undefined ? positionals.length || values.private || values.case || values.open && values.rescore : values.private !== "retrieval" || positionals.length < 2 || positionals.length > 4) throw new Refused(use);
    const id = kept ?? await compare(run, positionals, values.case);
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
