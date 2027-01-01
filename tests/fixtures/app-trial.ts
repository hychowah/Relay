// The command of tools/app-trial.ts at a made-up provider: `app-trial.ts <how it
// answers> <file for what reaches it> <the command's own arguments>`.
import { appendFileSync } from "node:fs";
import type { ProviderConnection } from "../../server/provider-connection.ts";
import { runTrial } from "../../tools/app-trial.ts";
import { wires } from "./wire.ts";

const [how, sent, ...args] = process.argv.slice(2);
const call = (appId: string, operation: string, given = {}) => ({ tool: "app_call", input: { appId, operation, arguments: given } });
const calls = how === "strays" ? [call("browser", "browser.open"), call("files", "files.list")] : [call("handbook", "handbook.find", { text: "T3 load layer" })];
// It writes before it calls, so that there is a text also where no answer follows.
const { connection } = wires(({ check, results }) => check ? { text: '{"memories":[]}' } : results >= (how === "asks twice" ? 2 : 1) ? { text: ["says nothing", "only thinks"].includes(how) ? "" : "240 kg." } : { text: "I will look.", calls });

const made: ProviderConnection = { ...connection, async send(mode, path, request) {
  const body = Buffer.from(request.body!).toString();
  appendFileSync(sent, `${body}\n`);
  if (how === "hangs") return new Promise((_, reject) => { request.signal!.addEventListener("abort", () => reject(request.signal!.reason)); });
  const answer = await connection.send(mode, path, request);
  if (!body.includes('"role":"tool"')) return answer;
  if (how === "fails") return Response.json({ error: { message: "planted" } }, { status: 400 });
  const text = await answer.text();
  return new Response(how === "is cut" || how === "only thinks" ? text.replace('"finish_reason":"stop"', '"finish_reason":"length"') : how === "breaks off" ? text.slice(0, 200) : text, { headers: answer.headers });
} };
process.exit(await runTrial(args, () => made, how === "hangs" ? 3000 : undefined));
