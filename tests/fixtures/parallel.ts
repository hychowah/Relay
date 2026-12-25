// A stand-in for Parallel's hosted MCP server on loopback, answering a
// tools/call as the real one did on 2026-12-25: server-sent events, the result
// as `structuredContent` and again as JSON text, a page it could not read in
// `errors` of a successful answer. The answers themselves are made up.
import { createServer, type IncomingHttpHeaders, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

export interface ParallelCall { path: string; headers: IncomingHttpHeaders; name: string; arguments: Record<string, unknown> }
export interface ParallelAnswer {
  status?: number;
  headers?: Record<string, string>;
  /** The structured result of a call that worked. */
  data?: unknown;
  /** The JSON-RPC message without its id, in place of `data`. */
  message?: Record<string, unknown>;
  /** The whole response body, in place of the two above. */
  body?: string;
  /** Never answers. */
  silent?: boolean;
}

export const page = (url: string, text: string, more: Record<string, unknown> = {}) =>
  ({ url, title: `Page at ${url}`, publish_date: null, excerpts: [text], ...more });
export const found = (...results: unknown[]): ParallelAnswer => ({ data: { search_id: "search_1", results, session_id: "session_1" } });
export const unread = (url: string, code: number | null, content: string | null = null): ParallelAnswer =>
  ({ data: { extract_id: "extract_1", results: [], errors: [{ url, error_type: "network_error", http_status_code: code, content }] } });

/** `listener` alone can stand behind the key-gate fixture; `calls` holds what reached it. */
export function parallelListener(answer: (call: ParallelCall) => ParallelAnswer) {
  const calls: ParallelCall[] = [];
  const listener: RequestListener = async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const { id, params } = JSON.parse(body);
    const call = { path: request.url ?? "", headers: request.headers, ...params };
    calls.push(call);
    const { status = 200, headers, data, message, body: whole, silent } = answer(call);
    if (silent) return;
    response.writeHead(status, { "Content-Type": "text/event-stream", ...headers });
    response.end(whole ?? `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, ...(message ?? { result: {
      content: [{ type: "text", text: JSON.stringify(data) }], isError: false, structuredContent: data } }) })}\n\n`);
  };
  return { listener, calls };
}

export async function startParallel(answer: (call: ParallelCall) => ParallelAnswer) {
  const { listener, calls } = parallelListener(answer);
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { calls, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    } };
}
