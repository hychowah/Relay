// Relay's link to key-gate, the service on this computer that keeps the
// providers' API keys and sends requests only while NordVPN is connected
// (key-gate's README, "Using it from an app"). Relay holds no provider key.
// For each live provider Relay has one pass, from the key-gate app
// `relay-<provider>`, in `<data dir>/key-gate/<provider>`, which the user
// writes with `sudo key-gate add`. It is read on every use, so a new pass works
// without a restart. It never reaches the agent, a page or a log. Every failure
// reaches callers in one form, key-gate's refusal: a plain-text error whose
// text says why. When Relay has no pass, or key-gate does not answer, `send`
// makes that answer itself (503, `x-should-retry: false`). Only an abort
// throws.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { liveProviders } from "../shared/provider.ts";

export type LiveMode = keyof typeof liveProviders;
export type KeyGate = ReturnType<typeof createKeyGate>;

const forwarded = ["content-type", "accept", "anthropic-version", "anthropic-beta"];

export function createKeyGate(dataDir: string, address = "http://127.0.0.1:3280") {
  const refuse = (text: string) => new Response(text, {
    status: 503, headers: {"content-type": "text/plain; charset=utf-8", "x-should-retry": "false"},
  });

  /** `path` is trusted: callers check it. */
  async function send(mode: LiveMode, path: string, {method, headers, body, signal}: {
    method: string; headers?: HeadersInit; body?: Uint8Array<ArrayBuffer>; signal?: AbortSignal;
  }): Promise<Response> {
    const {name, auth} = liveProviders[mode];
    let pass: string;
    try { pass = (await readFile(join(dataDir, "key-gate", mode), "utf8")).trim(); }
    catch {
      return refuse(`Relay has no key-gate pass for ${name}. Give it one with: sudo key-gate add relay-${mode} ${mode} > "$RELAY_DATA_DIR/key-gate/${mode}". No API request was sent.`);
    }
    try {
      const given = new Headers(headers);
      const kept = new Headers();
      for (const header of forwarded) {
        const value = given.get(header);
        if (value) kept.set(header, value);
      }
      kept.set(auth.header, auth.prefix + pass);
      return await fetch(address + path, {method, headers: kept, body, signal, redirect: "error"});
    } catch (error) {
      if (signal?.aborted) throw error;
      // Fixed texts only: an error's own message could quote a header.
      return refuse((error as {cause?: {code?: unknown}}).cause?.code === "ECONNREFUSED"
        ? `Relay could not reach key-gate at ${new URL(address).host}; check that the key-gate service is running. No API request was sent.`
        : "Relay got no usable answer from key-gate.");
    }
  }

  async function status(mode: LiveMode): Promise<{hasKey: boolean; keyStatus: string}> {
    const name = liveProviders[mode].name;
    const signal = AbortSignal.timeout(5000);
    try {
      const answer = await send(mode, "/key-gate/status", {method: "GET", signal});
      const refused = await refusal(answer);
      if (refused) return {hasKey: false, keyStatus: refused.reason};
      const text = await answer.text();
      const result = answer.ok ? JSON.parse(text) : undefined;
      if (typeof result?.service !== "string" || typeof result.key_set !== "boolean")
        return {hasKey: false, keyStatus: `key-gate gave no status answer (${answer.status})`};
      if (result.service !== mode)
        return {hasKey: false, keyStatus: `Relay's ${name} pass belongs to key-gate's ${result.service} service`};
      return result.key_set
        ? {hasKey: true, keyStatus: `key-gate holds the ${name} key`}
        : {hasKey: false, keyStatus: `key-gate holds no ${name} key; set it with sudo key-gate set-key ${mode}`};
    } catch {
      return {hasKey: false, keyStatus: signal.aborted ? "key-gate did not answer within 5 seconds" : "key-gate gave no status answer"};
    }
  }

  return {send, status};
}

/**
 * key-gate's refusal, read from an answer: a non-OK plain-text answer, whose
 * text says why. A provider's rare plain-text error also counts, and its text
 * is the right message either way. `retry` is false when key-gate marks the
 * refusal `x-should-retry: false`. Any other answer is left unread.
 */
export async function refusal(answer: Response): Promise<{reason: string; retry: boolean} | undefined> {
  if (answer.ok || !answer.headers.get("content-type")?.startsWith("text/plain")) return undefined;
  return {reason: (await answer.text()).trim(), retry: answer.headers.get("x-should-retry") !== "false"};
}
