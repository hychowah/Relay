// For one trial: what does Relay add to what a connected app already says by
// itself, and at what cost? (docs/plans/assistant/master-plan.md, phase 0.) It
// starts an empty Relay that has one app, asks it one question in a new chat and
// writes down what came of it. All questions of the trial together spend at most
// `mostUsd`. The record holds what the app said, which is private, so this prints
// counts, costs, times and Relay's own fixed sentences alone.
import { realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ReadableStream } from "node:stream/web";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { inCheckout } from "../server/evaluation/index.ts";
import { HttpIntegration } from "../server/integrations/http.ts";
import { withinBudget } from "../server/provider-budget.ts";
import type { ProviderConnection } from "../server/provider-connection.ts";
import { providerConnection } from "../server/runtime.ts";
import { liveProviders } from "../shared/provider.ts";
import { Refused } from "./memory-eval/refused.ts";
import { startRelay, underHome, versionIn } from "./memory-eval/relay.ts";

/** The only model, and the most that the whole trial may cost in US dollars. The user decided both on 2027-01-01. */
const model = "deepseek-flash", mostUsd = 1;

const use = `Use: node --import tsx tools/app-trial.ts --app <id> --name <name> --address <origin> --folder <folder> [--max-usd ${mostUsd}] "<question>"
Without --max-usd it says what it would do and asks nothing.`;

/** One request to the model. */
interface Asked {
  /** The check after a reply looks for something to remember, and no answer waits for it. */
  for: "the answer" | "the check after it";
  status?: number;
  /** Why the model stopped, in its provider's word. Missing when its answer broke off. */
  finish?: string;
  /** Whether it wrote text, and not only thoughts or calls. */
  wrote?: boolean;
  tokens?: { input: number; output: number };
  usd: number;
}

/** How a question ended. Only "answered" has an answer. */
type Ended = "answered" | "no answer from the app" | "cut" | "no text" | "timed out" | "stopped at the limit" | "failed" | "not finished";

/** Without what adding and taking away leaves behind the last digit that counts. */
const exact = (usd: number) => Number(usd.toFixed(8));

/** What the last words of a streamed answer of DeepSeek's say of it. */
function endOf(stream: string): Pick<Asked, "finish" | "wrote"> {
  const choices = stream.split("\n").filter((line) => line.startsWith("data: {")).flatMap((line) => {
    try { return JSON.parse(line.slice(6)).choices ?? []; }
    catch { return []; }
  });
  return { finish: choices.findLast((one) => one.finish_reason)?.finish_reason, wrote: choices.some((one) => one.delta?.content?.trim()) };
}

/**
 * What the trial has spent, in its folder. It is locked until this process
 * ends, however it ends, so that no two questions spend the same rest.
 */
function purse(folder: string) {
  const db = new DatabaseSync(join(folder, "spent.sqlite"));
  // In this mode the lock of the first write stays.
  try { db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS spent (question TEXT PRIMARY KEY, usd REAL NOT NULL); COMMIT"); }
  catch (error) {
    db.close();
    throw (error as { errcode?: number }).errcode === 5 ? new Refused("Another question of this trial is being asked. Wait until it has ended.") : new Refused("The folder's spent.sqlite cannot be read, so nobody can tell what is left of the limit.");
  }
  return {
    total: () => db.prepare("SELECT total(usd) AS usd FROM spent").get()!.usd as number,
    keep(question: string, usd: number) { db.prepare("INSERT OR REPLACE INTO spent VALUES (?, ?)").run(question, usd); },
    close: () => db.close(),
  };
}

function readCommand(args: string[]) {
  const { values, positionals } = (() => {
    try { return parseArgs({ args, options: { app: { type: "string" }, name: { type: "string" }, address: { type: "string" }, folder: { type: "string" }, "max-usd": { type: "string" } }, allowPositionals: true }); }
    catch { throw new Refused(use); }
  })();
  const { app: id, name, address: serverUrl, folder: given } = values, [question] = positionals;
  if (!id || !name || !serverUrl || !given || !question?.trim() || positionals.length > 1) throw new Refused(use);
  const maxUsd = values["max-usd"] === undefined ? undefined : Number(values["max-usd"]);
  if (maxUsd !== undefined && !(maxUsd > 0 && maxUsd <= mostUsd)) throw new Refused(`--max-usd must be an amount in US dollars, at most ${mostUsd}. It holds for all questions of the trial together.`);
  const folder = (() => {
    try { return realpathSync(given); }
    catch { throw new Refused("There is no such folder. Make it first, closed to other accounts: mkdir -m 700 <folder>"); }
  })();
  if (inCheckout(folder)) throw new Refused("The folder lies in a Git checkout, where the records can end up in a commit.");
  if (statSync(folder).mode & 0o077) throw new Refused("Other accounts on this computer can open the folder. Close it first: chmod 700 <folder>");
  return { app: { id, name, serverUrl }, folder, question, maxUsd };
}

/** Runs the command, and gives its exit code. `live` is asked for only once the limit is given. */
export async function runTrial(args: string[], live: () => ProviderConnection, longestReplyMs = 10 * 60_000): Promise<number> {
  const usd = (amount: number) => `$${amount.toFixed(4)}`, count = (n: number, one: string) => `${n.toLocaleString("en-GB")} ${one}${n === 1 ? "" : "s"}`;
  let spending: ReturnType<typeof purse> | undefined;
  // No other account may read what is written from here on.
  process.umask(0o077);
  try {
    const { app, folder, question, maxUsd } = readCommand(args);
    if (underHome()) throw new Refused("The agent program tells the model the path of its temporary folder, and that is now under your home folder, whose path holds the name of your account. Set TMPDIR to a folder outside it, such as /tmp.");
    const { operations } = await (async () => new HttpIntegration(app).discover())().catch((error) => { throw new Refused(`${(error as Error).message} Nothing was asked.`); });
    spending = purse(folder);
    const before = spending.total();
    console.log(`An empty Relay with ${app.name} alone, which offers ${count(operations.length, "operation")}, gets one question for ${model}.\nThe trial has spent ${usd(before)}${maxUsd ? ` of ${usd(maxUsd)}` : ""}.`);
    if (!maxUsd) {
      console.log(`Nothing was asked. To ask, which sends what ${app.name} says to ${liveProviders.deepseek.name} and costs money, add --max-usd with the limit of the whole trial.`);
      return 0;
    }
    if (before >= maxUsd) throw new Refused("The trial's limit is reached. Nothing was asked.");
    return await ask(spending, { app, folder, question, maxUsd, before });
  } catch (error) {
    // Another error can quote what is private.
    console.error(error instanceof Refused ? error.message : "The command failed.");
    return 1;
  } finally {
    spending?.close();
  }

  async function ask({ keep, total }: ReturnType<typeof purse>, { app, folder, question, maxUsd, before }: ReturnType<typeof readCommand> & { maxUsd: number; before: number }) {
    const askedAt = new Date().toISOString(), name = askedAt.replace(/[:.]/g, "-"), file = join(folder, `${name}.json`), { checkout, commit, uncommitted } = versionIn();
    const budget = withinBudget(live(), maxUsd - before), requests: Array<() => Asked> = [], about = { askedAt, question, app, model, relay: `${commit}${uncommitted ? " with uncommitted changes" : ""}` };
    const write = (ended: Ended, more: object = {}) => writeFileSync(file, `${JSON.stringify({ ...about, ended, ...more }, null, 2)}\n`, { mode: 0o600 });
    // A command that is killed leaves this.
    write("not finished");

    const connection: ProviderConnection = { status: async () => ({ hasKey: true, keyStatus: "" }), async send(mode, path, request) {
      const body = JSON.parse(Buffer.from(request.body!).toString());
      // Kept before the request goes, at the most that it can cost, so that a command that is killed leaves no less than it spent.
      const way = budget.connect((worst) => keep(name, budget.spent() + worst), liveProviders.deepseek.limit.output);
      const asked: Omit<Asked, "usd"> = { for: body.tools?.length ? "the answer" : "the check after it" };
      requests.push(() => ({ ...asked, tokens: way.used(), usd: exact(way.spent()) }));
      const answer = await way.connection.send(mode, path, request), parts: Uint8Array[] = [];
      asked.status = answer.status;
      if (!answer.ok || !answer.body) return answer;
      async function* watched() {
        try { for await (const part of answer.body!) { parts.push(part); yield part; } }
        finally { Object.assign(asked, endOf(Buffer.concat(parts).toString())); }
      }
      return new Response(ReadableStream.from(watched()) as BodyInit, { status: answer.status, headers: answer.headers });
    } };

    let record: Awaited<ReturnType<Awaited<ReturnType<typeof startRelay>>["record"]>> | undefined, broke: string | undefined;
    try {
      const relay = await startRelay({ checkout, provider: "deepseek", model, connection, projects: [], apps: [app], longestReplyMs });
      try {
        await relay.open("chat", { apps: [app.id] });
        // What goes wrong here shows in the record too. The check after a whole reply is paid for as well.
        await relay.say("chat", question).then(({ status }) => status === "completed" ? relay.quiet() : undefined).catch((error) => { broke = (error as Error).message; });
        record = await relay.record("chat");
      } finally {
        await relay.close();
      }
    } catch (error) {
      broke ??= (error as Error).message;
    }
    keep(name, budget.spent());

    const run = record?.runs[0], all = requests.map((one) => one()), tries = all.filter((one) => one.for === "the answer"), last = tries.at(-1);
    // Without one that broke off, and was sent again, or that was never sent.
    const steps = tries.filter(({ finish }) => finish).length;
    // What Relay itself saved after the reply is no call of the agent's.
    const calls = record?.tools.filter(({ createdAt }) => run?.finishedAt && createdAt <= run.finishedAt).map(({ createdAt: at, step, name: tool, input: given, output: result, status, picture }) =>
      ({ at, step, tool, given, result, status, characters: JSON.stringify(result ?? null).length, ...picture ? { pictureBytes: picture.length } : {} })) ?? [];
    // What the model says once the app has failed it is no answer about the app, and can read like one.
    const unanswered = calls.findLast(({ tool, given }) => ["app_discover", "app_call"].includes(tool) && (given as { appId?: unknown }).appId === app.id)?.result as { error?: string; kind?: string } | undefined;
    const stopped = budget.stopped("deepseek"), ended: Ended = run?.status === "completed" ? last?.finish !== "stop" ? "cut" : !last.wrote ? "no text" : unanswered?.kind ? "no answer from the app" : "answered"
      : stopped?.limit ? "stopped at the limit" : run?.status === "cancelled" || run?.status === "interrupted" ? "timed out" : last?.finish === "length" ? "cut" : "failed";
    const text = record?.messages.filter(({ role }) => role === "assistant").map((message) => message.text).join("\n").trim();
    const seconds = run?.finishedAt ? (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000 : undefined;
    const sum = (of: (one: Asked) => number | undefined) => all.reduce((so, one) => so + (of(one) ?? 0), 0), tokens = { input: sum((one) => one.tokens?.input), output: sum((one) => one.tokens?.output) };
    write(ended, { ...ended === "answered" ? { answer: text } : { why: run?.error ?? stopped?.reason ?? broke ?? unanswered?.error, otherText: text || undefined }, seconds, steps, tokens, usd: exact(budget.spent()), calls, requests: all });

    console.log(`${ended[0].toUpperCase()}${ended.slice(1)}${seconds === undefined ? "" : ` after ${seconds.toFixed(1)} s`}: ${count(steps, "model step")}, ${count(calls.length, "call")} with ${count(calls.reduce((so, { characters }) => so + characters, 0), "character")} of results, ${tokens.input.toLocaleString("en-GB")} tokens in and ${tokens.output.toLocaleString("en-GB")} out, ${usd(budget.spent())}.
The trial has spent ${usd(total())} of ${usd(maxUsd)}. The record holds private text: ${file}`);
    if (stopped) console.log(stopped.limit ? "The next request could have cost more than the limit leaves." : stopped.reason);
    return ended === "answered" ? 0 : 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Node would show the error itself.
  for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, () => { console.error("The command failed."); process.exit(1); });
  process.exit(await runTrial(process.argv.slice(2), () => providerConnection(resolve(process.env.RELAY_DATA_DIR ?? "runtime"))));
}
