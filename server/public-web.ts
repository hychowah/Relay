import { requireNordVPN } from "./provider-network.ts";

const exa = "https://mcp.exa.ai/mcp";

/**
 * The agent's quiet reach into the public web, for the Browser's search and
 * page reads; nothing touches the user's tabs. Both go to Exa's hosted search
 * server without a key, so the search and the page fetch run on Exa's side and
 * Relay never connects to the pages themselves. Exa sees each query and each
 * address read. Every request first passes requireNetwork (the NordVPN check).
 * Results are Exa's text: each search result's title, address and excerpts, and
 * a page as Markdown, which ends with a note giving the offset to read on from
 * when it does not fit.
 */
export function createPublicWeb(requireNetwork = requireNordVPN, endpoint = exa) {
  // Exa answers a tools/call without an MCP session, so each call is one request.
  async function call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    await requireNetwork();
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
    });
    if (response.status === 429) throw new Error("Exa's free web search limit is used up for now; try again later.");
    if (!response.ok) throw new Error(`Exa's web search answered ${response.status}.`);
    const body = await response.text();
    // A streamed answer is server-sent events, whose data lines hold JSON-RPC messages.
    const messages = response.headers.get("content-type")?.startsWith("text/event-stream")
      ? body.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5)).join("\n")).filter(Boolean)
      : [body];
    const answer = messages.map((message) => JSON.parse(message)).find((message) => message.id === 1);
    if (!answer) throw new Error("Exa's web search sent no answer.");
    if (answer.error) throw new Error(`Exa's web search failed: ${answer.error.message}`);
    const text = (answer.result?.content ?? []).filter((part: { type?: string }) => part.type === "text")
      .map((part: { text: string }) => part.text).join("\n");
    if (answer.result?.isError) throw new Error(text || "Exa could not answer.");
    return text;
  }
  return {
    /** Pages that match query, best first. */
    search: (query: string, signal?: AbortSignal) => call("web_search_exa", { query }, signal),
    /** The text of the page at url, from offset. */
    read: (url: string, offset: number, signal?: AbortSignal) =>
      call("web_fetch_exa", { urls: [url], ...(offset ? { offset } : {}) }, signal),
  };
}

export type PublicWeb = ReturnType<typeof createPublicWeb>;
