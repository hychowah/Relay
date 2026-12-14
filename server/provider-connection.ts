import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { liveProviders } from "../shared/provider.ts";

export type LiveMode = keyof typeof liveProviders;
type ProviderRequest = {
  method: string; headers?: HeadersInit; body?: Uint8Array<ArrayBuffer>; signal?: AbortSignal;
};

// Callers supply a checked API path. Only an abort throws. A refusal carries
// public text and a retry hint. Successful responses stream through untouched.
export interface ProviderConnection {
  send(mode: LiveMode, path: string, request: ProviderRequest): Promise<Response>;
  status(mode: LiveMode): Promise<{hasKey: boolean; keyStatus: string}>;
}

// Replace the agent token with the credential for this hop only.
export function forward(url: string, mode: LiveMode, credential: string, request: ProviderRequest) {
  const given = new Headers(request.headers);
  const headers = new Headers();
  for (const header of ["content-type", "accept", "anthropic-version", "anthropic-beta"]) {
    const value = given.get(header);
    if (value) headers.set(header, value);
  }
  const {auth} = liveProviders[mode];
  headers.set(auth.header, auth.prefix + credential);
  return fetch(url, {...request, headers, redirect: "error"});
}

export function refuse(text: string) {
  return new Response(text, {
    status: 503, headers: {"content-type": "text/plain; charset=utf-8", "x-should-retry": "false"},
  });
}

export async function refusal(answer: Response): Promise<{reason: string; retry: boolean} | undefined> {
  if (answer.ok || !answer.headers.get("content-type")?.startsWith("text/plain")) return undefined;
  return {reason: (await answer.text()).trim(), retry: answer.headers.get("x-should-retry") !== "false"};
}

const origins = {
  anthropic: "https://api.anthropic.com",
  deepseek: "https://api.deepseek.com",
  openai: "https://api.openai.com",
};

// Re-read on each use so rotation and revocation take effect without a restart.
export function createDirectConnection(dataDir: string): ProviderConnection {
  async function key(mode: LiveMode) {
    try { return (await readFile(join(dataDir, "provider-keys", mode), "utf8")).trim(); }
    catch { return ""; }
  }
  const missing = (mode: LiveMode) =>
    `Direct access needs a readable ${liveProviders[mode].name} API key in $RELAY_DATA_DIR/provider-keys/${mode}.`;

  return {
    async status(mode) {
      const hasKey = !!await key(mode);
      return {hasKey, keyStatus: hasKey ? `Direct access · ${liveProviders[mode].name} key configured locally` : missing(mode)};
    },
    async send(mode, path, request) {
      const credential = await key(mode);
      if (!credential) return refuse(missing(mode));
      const {name} = liveProviders[mode];
      try {
        const answer = await forward(origins[mode] + path, mode, credential, request);
        if (answer.ok) return answer;
        // Provider errors can quote the key, including on authentication failure.
        await answer.body?.cancel();
        const {status} = answer;
        const message = status === 401 || status === 403
          ? `${name} did not accept the configured API key.`
          : `${name} request failed (${status}).`;
        return Response.json({type: "error", error: {type: "api_error", message}}, {status});
      } catch (error) {
        if (request.signal?.aborted) throw error;
        return new Response(`Could not reach ${name} directly.`, {status: 502});
      }
    },
  };
}
