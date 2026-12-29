// One model with nothing but a prompt: Relay's own agent program, without tools,
// chat, memory or workspace. It runs in a process of its own, which ends with
// this one however that ends, and takes its folder with it.
import { fork } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { type LiveMode, type ProviderConnection, refuse } from "../../server/provider-connection.ts";
import { startProviderGateway } from "../../server/provider-gateway.ts";

interface Asked { provider: LiveMode; model: string; folder: string; gateway: { url: string; token: string }; prompt: string; pictures: string[] }

/** The text of an answer as the provider sent it, and whether it ended because it was as long as allowed or because it was refused, in the words of each of the three. */
function readAnswer(answer: string): { text: string; end?: "cut" | "refused" } {
  const events = answer.split("\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)));
  const reasons = events.flatMap(({ choices, delta, response }) => [choices?.[0]?.finish_reason, delta?.stop_reason, response?.incomplete_details?.reason]);
  const text = events.map(({ choices, type, delta }) => choices?.[0]?.delta?.content ?? (type === "response.output_text.delta" ? delta : delta?.type === "text_delta" ? delta.text : "")).join("");
  return reasons.some((one) => ["length", "max_tokens", "max_output_tokens"].includes(one)) ? { text, end: "cut" } : reasons.some((one) => ["content_filter", "refusal"].includes(one)) ? { text, end: "refused" } : { text };
}

/**
 * Asks the model once, through `connection`. `folder` is made for it and removed
 * again; the agent tells the model its path. An answer that was refused has no
 * text. Throws when the model or the agent failed, and when `signal` stops it,
 * which also ends its request.
 */
export async function askBare({ provider, model, folder, connection }: { provider: LiveMode; model: string; folder: string; connection: Pick<ProviderConnection, "send"> }, prompt: string, pictures: Buffer[], signal: AbortSignal): Promise<{ text: string; cut: boolean }> {
  let answered = "";
  const gateway = await startProviderGateway(provider, { status: async () => ({ hasKey: true, keyStatus: "" }), async send(mode, path, request) {
    // The agent asks for the rest of an answer that was cut.
    if (answered) return refuse("One answer is all that is asked for.");
    const answer = await connection.send(mode, path, request);
    if (answer.ok) answered = await answer.clone().text();
    return answer;
  } });
  const child = fork(import.meta.filename, ["bare-model"], { env: { PATH: process.env.PATH }, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    // A process group of its own, so that what it started can be stopped with it.
    detached: true });
  const stopGroup = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* All of it has ended. */ } };
  const ended = new Promise<void>((resolve) => { child.once("exit", () => { stopGroup(); resolve(); }); });
  try {
    mkdirSync(folder, { mode: 0o700 });
    const text = await new Promise<string | undefined>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      if (signal.aborted) reject(signal.reason);
      child.once("message", ({ text }: { text?: string }) => resolve(text));
      child.once("error", reject);
      void ended.then(() => reject(new Error("The agent program ended.")));
      child.send({ provider, model, folder, gateway: { url: gateway.url, token: gateway.token }, prompt, pictures: pictures.map((picture) => picture.toString("base64")) } satisfies Asked);
    });
    // Of an answer that was cut or refused the agent only says that it failed.
    const { text: whole, end } = readAnswer(answered);
    if (text === undefined && !end) throw new Error("The model failed.");
    return { text: end === "refused" ? "" : text ?? whole, cut: end === "cut" };
  } finally {
    if (child.connected) child.disconnect();
    const stuck = setTimeout(stopGroup, 15_000);
    await gateway.close();
    await ended;
    clearTimeout(stuck);
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** The process itself: asks once, and stays until its parent lets go of it or ends. */
async function answer({ provider, model, folder, gateway, prompt, pictures }: Asked) {
  const { Harness } = await import("../../server/harness.ts"), stop = new AbortController();
  const parentGone = new Promise<void>((resolve) => { process.once("disconnect", resolve); if (!process.connected) resolve(); });
  try {
    const harness = await Harness.start({ dataDir: folder, mode: provider, model, gateway, toolHandler: async () => { throw new Error("There are no tools."); } });
    void parentGone.then(() => stop.abort());
    try {
      const text = await harness.complete(prompt, stop.signal, pictures.map((picture) => Buffer.from(picture, "base64")));
      if (process.connected) process.send!({ text });
      await parentGone;
    } finally {
      await harness.close();
    }
  } catch {
    if (process.connected) process.send!({});
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
  process.exit();
}
if (process.argv[2] === "bare-model" && process.send) process.once("message", (asked: Asked) => { void answer(asked); });
