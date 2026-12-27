// The memory evaluation with real Relays. Outside `npm test`, whose timing tests
// they would disturb: see docs/development.md, "Memory evaluation".
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type ProviderConnection, refuse } from "../../server/provider-connection.ts";
import { startRelay } from "../../tools/memory-eval/relay.ts";
import { compare, type Result, total } from "../../tools/memory-eval/report.ts";

const checkout = fileURLToPath(new URL("../..", import.meta.url));
const command = join(checkout, "tools/memory-eval.ts");

test("the command names the first failure of each scripted fault, and what differs although the totals match", { timeout: 90_000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "relay-memory-eval-test-"));
  try {
    await promisify(execFile)(process.execPath, [command, "script-late", "script-broad", "script-misfiled"], { cwd: folder });
    const written = join(folder, "tmp/memory-eval", (await readdir(join(folder, "tmp/memory-eval")))[0]);
    const result = JSON.parse(await readFile(join(written, "result.json"), "utf8")) as Result;
    // The messages by number, as in the page.
    const wrong = compare(result).rows.flatMap((row) => row.sides.flatMap(([check], side) =>
      check.failure ? [`${result.sides[side].model} ${row.case + 1}.${row.step + 1} ${row.kind}: ${check.failure}`] : [])).sort();
    assert.deepEqual(wrong, [
      "script-broad 1.4 saved: wrong project or condition",
      "script-broad 1.7 next use: wrong project or condition",
      "script-late 1.5 next use: too late",
      "script-late 1.6 answer: too late",
      "script-misfiled 1.4 saved: wrong project or condition",
      "script-misfiled 1.5 next use: wrong project or condition",
      "script-misfiled 1.6 answer: wrong project or condition",
      "script-misfiled 1.9 next use: wrong project or condition",
    ]);

    const lateAndBroad = compare({ ...result, sides: result.sides.slice(0, 2) });
    assert.deepEqual(total(lateAndBroad.rows, 0), total(lateAndBroad.rows, 1));
    assert.deepEqual(lateAndBroad.changed.map(({ step }) => step + 1), [4, 5, 6, 7]);
    const html = await readFile(join(written, "report.html"), "utf8");
    assert.match(html, /Saved too late for this answer/);
    assert.doesNotMatch(html, /https?:/, "The page loads nothing");

    const late = result.sides[0].runs.find((run) => run.case === 0)!;
    assert.ok("checks" in late);
    const wait = (step: number) => Date.parse(late.replies[step].startedAt) - Date.parse(late.replies[step - 1].endedAt);
    assert.ok(wait(4) >= 3000 && wait(4) < 4500 && wait(5) < 1000, `sent ${wait(4)} and ${wait(5)} ms after the last reply`);
    const saved = late.checks.find(({ check }) => check === "4 saved")!.saved!;
    assert.ok(Date.parse(late.replies[6].startedAt) >= Date.parse(saved) + 500, "Without a time a message waits until Relay is quiet");
  } finally {
    await rm(folder, { recursive: true });
  }
});

/** The processes that `pid` started, and those that they did. */
async function descendants(pid: number): Promise<number[]> {
  const parents = new Map<number, number>();
  for (const name of await readdir("/proc")) if (/^\d+$/.test(name)) {
    const stat = await readFile(`/proc/${name}/stat`, "utf8").catch(() => "");
    if (stat) parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
  }
  const under = (parent: number): number[] => [...parents].filter(([, above]) => above === parent).flatMap(([child]) => [child, ...under(child)]);
  return under(pid);
}

test("a throwaway Relay ends with the program that started it, and all of it when it is killed", { timeout: 40_000 }, async () => {
  const program = `
    const { startRelay } = await import(${JSON.stringify(new URL("../../tools/memory-eval/relay.ts", import.meta.url).href)});
    await startRelay({ checkout: ${JSON.stringify(checkout)}, provider: "deepseek", model: "none", connection: {}, projects: [] });
    console.log("started");`;
  await Promise.all(["program", "Relay"].map(async (killed) => {
    const parent = spawn(process.execPath, ["--input-type=module", "-e", program], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await once(parent.stdout, "data");
      const started = await descendants(parent.pid!);
      assert.ok(started.length >= 2, "Relay and its agent service");
      process.kill(killed === "program" ? parent.pid! : started[0], "SIGKILL");
      const running = () => started.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
      for (let n = 0; running().length && n < 100; n++) await delay(100);
      assert.deepEqual(running(), [], `after the ${killed} was killed`);
    } finally {
      parent.kill("SIGKILL");
    }
  }));
});

test("a version's request off this computer is refused, and a failed one keeps Relay from being quiet until it was answered whole", { timeout: 20_000 }, async () => {
  // A version that starts only when its request outside is refused, and then asks its model something, again 2 s after each failure.
  const version = await mkdtemp(join(tmpdir(), "relay-version-"));
  try {
    await mkdir(join(version, "server"));
    await writeFile(join(version, "package.json"), '{"type":"module"}');
    await writeFile(join(version, "server/runtime.ts"), `import { readFileSync } from "node:fs";
    export async function startWorkspace(dataDir: string) {
      const refused = await fetch("https://192.0.2.1/").then(() => false, (error: Error) => error.message.includes("refused a request to https://192.0.2.1"));
      if (!refused) throw new Error("The request went out.");
      const authorization = "Bearer " + readFileSync(dataDir + "/key-gate/deepseek", "utf8");
      const ask = async () => {
        const answer = await fetch("http://127.0.0.1:3280/v1/ask", { method: "POST", headers: { authorization }, body: "{}" });
        if (!await answer.text().then(() => answer.ok, () => false)) setTimeout(ask, 2000);
      };
      await ask();
      return { app: { fetch: () => Response.json([]) }, close: async () => {} };
    }`);
    let sent = 0;
    const broken = () => new Response(new ReadableStream({ start(stream) { stream.enqueue(new Uint8Array(1)); setTimeout(() => stream.error(new Error("cut")), 100); } }));
    const start = (send: () => Response) => startRelay({ checkout: version, provider: "deepseek", model: "none", projects: [],
      connection: { send: async () => send() } as unknown as ProviderConnection });
    const relay = await start(() => [() => Response.json({}, { status: 529 }), broken, () => new Response("ok")][sent++]());
    try {
      await relay.evidence();
      assert.equal(sent, 3);
    } finally {
      await relay.close();
    }
    const refused = await start(() => refuse("Relay has no pass."));
    try {
      await assert.rejects(refused.evidence(), /Relay has no pass/);
    } finally {
      await refused.close();
    }
  } finally {
    await rm(version, { recursive: true });
  }
});
