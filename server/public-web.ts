import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { publicAddress } from "./browser-proxy.ts";
import { requireNordVPN } from "./nordvpn.ts";
import { refusal, type ProviderConnection } from "./provider-connection.ts";

// The agent's quiet reach into the public web, for the Browser's search and
// page reads; nothing touches the user's tabs. Both go to Parallel's hosted MCP
// server, so the search and the page fetch run on Parallel's side and Relay
// never connects to an address the agent names. Parallel sees each goal, query,
// address and question, and nothing else. Every request first passes
// requireNetwork (the NordVPN check).
//
// This module knows nothing of chats or models: it returns evidence and leaves
// what to look up, and what it means, to the agent.

const origin = "https://mcp.parallel.ai";
// The server offers more tools; `tools` limits it to the two Relay uses.
const path = "/mcp?tools=web_search,web_fetch";

const maxSources = 5;
// Characters of page text in one result: 3,000 to 4,000 tokens of English.
const maxText = 12_000;
// Parallel sends a page's full text twice in one answer and sets no limit on it.
const maxAnswerBytes = 4 * 1024 * 1024;
// Until the next try when Parallel does not say how long to wait. The free limit does not, and can last longer.
const defaultWait = 60;
// A limit that ends this soon is waited out, once, within the same call.
const shortWait = 5;

/**
 * Why a lookup gave no evidence. A search that finds nothing is not a failure:
 * it returns no results and a note. `access` is a missing or refused key or
 * pass, `page` a page Parallel could not read, `unavailable` Parallel or the way to it.
 */
export class WebError extends Error {
  readonly kind: "limit" | "credit" | "access" | "unavailable" | "timeout" | "cancelled" | "malformed" | "page";
  constructor(kind: WebError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface Search { objective: string; queries: string[] }
export interface PageRead { url: string; question?: string; fullText?: boolean; offset?: number }

/** A page and text from it. Dates are days; one Parallel did not give is left out. */
interface Evidence { title?: string; url: string; publishedEstimate?: string; retrieved?: string; text: string }
interface SearchResult {
  /** `cut` marks passages that were shortened to fit. */
  results: (Evidence & { cut?: true })[];
  /** How many more pages were found. */
  leftOut?: number;
  note?: string;
}
/** `partial` says what the text leaves out, and `nextOffset` where the full text goes on. */
type PageText = Evidence & { partial?: string; nextOffset?: number };

interface Request { method: string; headers: Record<string, string>; body: Uint8Array<ArrayBuffer>; signal: AbortSignal }
type Send = (request: Request) => Promise<Response>;
type Fields = Record<string, unknown>;

const fields = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const words = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

// Query names that make a link a key to something: signed downloads, session and access tokens.
const secretParameter = /signature|token|secret|passw|credential|^(sig|auth|jwt|api_?key|session_?id)$/i;
const privateName = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|home\.arpa|ts\.net)$/i;

/** [address] as Parallel may see it: a public page's, without its fragment. Throws for any other. */
function publicUrl(address: string): string {
  let url: URL;
  try { url = new URL(address); }
  catch { throw new Error("Give one full public web address, starting with https://."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Use a public HTTP or HTTPS address without embedded credentials.");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (isIP(host) ? !publicAddress(host) : !host.includes(".") || privateName.test(host))
    throw new Error("This is a private address. Web search reaches public pages only.");
  if ([...url.searchParams.keys()].some((name) => secretParameter.test(name)))
    throw new Error("This address carries a signature or access token, so it was not sent. Use the page's plain public address.");
  url.hash = "";
  return url.href;
}

/** Text for Parallel, with any address in it held to the same rule. */
function publicText(value: string): string {
  for (const address of value.match(/https?:\/\/[^\s<>"']+/gi) ?? []) publicUrl(address);
  return value;
}

/** One page under the addresses it is commonly linked by; a query names a version or variant, so it stays. */
function pageIdentity(address: string): string {
  const url = new URL(address);
  for (const name of [...url.searchParams.keys()]) if (/^utm_/i.test(name)) url.searchParams.delete(name);
  return url.host.replace(/^www\./, "") + url.pathname.replace(/\/$/, "") + url.search;
}

/** The start of [text] within [limit], ending at a line's end where one is near, so a table row stays whole. */
function startOf(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const line = text.lastIndexOf("\n", limit - 1);
  if (line > limit * 0.8) return text.slice(0, line + 1);
  // Never half of a surrogate pair.
  return text.slice(0, /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit);
}

/** How much of each text to keep: short ones whole, and the rest share what is left of maxText evenly. */
function shares(texts: string[]): number[] {
  const given = texts.map(() => 0);
  let left = maxText;
  const shortestFirst = texts.map((_, index) => index).sort((a, b) => texts[a].length - texts[b].length);
  shortestFirst.forEach((index, done) => {
    given[index] = Math.min(texts[index].length, Math.floor(left / (texts.length - done)));
    left -= given[index];
  });
  return given;
}

/** What Parallel says of a page. Its publication date is an estimate, and it gives no revision. */
function source(item: Fields): Omit<Evidence, "text"> {
  const day = (value: unknown) => typeof value === "string" ? /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] : undefined;
  const published = day(item.publish_date), retrieved = day(item.acquired_at);
  return {
    ...(words(item.title) ? { title: words(item.title).slice(0, 200) } : {}),
    url: String(item.url),
    ...(published ? { publishedEstimate: published } : {}),
    ...(retrieved ? { retrieved } : {}),
  };
}

const excerpts = (item: Fields) => Array.isArray(item.excerpts)
  ? item.excerpts.filter((part) => typeof part === "string" && part.trim()).join("\n\n...\n\n").trim() : "";

function webAddress(value: unknown): boolean {
  return typeof value === "string" && value.length <= 2000 && URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);
}

/** The seconds a Retry-After header asks for, given as a number or a date. */
function askedWait(response: Response): number {
  const header = response.headers.get("retry-after") ?? "";
  const seconds = /^\d+$/.test(header.trim()) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000);
  return seconds >= 0 ? seconds : defaultWait;
}

async function boundedText(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > maxAnswerBytes)
      throw new WebError("page", "This page is too long to read in full. Leave fullText out and ask a question about it instead.");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

function json(text: string): unknown {
  try { return JSON.parse(text); }
  catch { return undefined; }
}

/** The JSON-RPC answer in [body], which is one message or server-sent events holding several. */
function rpcAnswer(body: string, streamed: boolean): Fields | undefined {
  const messages = streamed
    ? body.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5)).join("\n")).filter(Boolean)
    : [body];
  return messages.map(json).find((message): message is Fields => fields(message) && message.id === 1);
}

interface Options {
  requireNetwork?: () => Promise<void>;
  /** Sends one request to Parallel. By default without a key, which is free and has a lower limit. */
  send?: Send;
  /** Whether `send` uses the user's Parallel account. */
  account?: boolean;
  timeoutMs?: number;
}

/** A sender without a key. Tests give the address of a local stand-in. */
export const freeSend = (address = origin): Send => (request) => fetch(address + path, { ...request, redirect: "error" });

export function createPublicWeb({ requireNetwork = requireNordVPN, send = freeSend(), account = false, timeoutMs = 30_000 }: Options = {}) {
  // When each tool may be called again, after Parallel said its limit was reached.
  const limitedUntil = new Map<string, number>();

  function limit(tool: string) {
    const seconds = Math.ceil(((limitedUntil.get(tool) ?? 0) - Date.now()) / 1000);
    if (seconds <= 0) return;
    const what = tool === "web_search" ? "searches" : "page reads";
    return new WebError("limit", `Parallel's limit for ${account ? "" : "free "}web ${what} is reached. Relay can try again in about ${seconds} seconds; ` +
      "do not call it before then. Answer from the sources you already have, or tell the user what you could not check.");
  }

  /** One tool's structured result. Nothing Parallel wrote is quoted in an error: it could hold a key or a page's text. */
  async function call(tool: string, args: Fields, stop?: AbortSignal): Promise<Fields> {
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = stop ? AbortSignal.any([stop, deadline]) : deadline;
    const body = new TextEncoder().encode(JSON.stringify(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }));
    try {
      for (let waited = false; ; waited = true) {
        const known = limit(tool);
        if (known) throw known;
        await requireNetwork();
        signal.throwIfAborted();
        // Parallel answers a tools/call without an MCP session, so each call is one request.
        const response = await send({ method: "POST", body, signal,
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" } });
        const result = await outcome(response, args);
        if (result !== "limited") return result;
        const seconds = askedWait(response);
        if (waited || seconds > shortWait) limitedUntil.set(tool, Date.now() + Math.max(seconds, 1) * 1000);
        else await delay(seconds * 1000, undefined, { signal });
      }
    } catch (error) {
      if (stop?.aborted) throw new WebError("cancelled", "The request was cancelled.");
      if (deadline.aborted)
        throw new WebError("timeout", "Parallel did not answer in time. Try once more, or tell the user what you could not check.");
      // How fetch reports a refused or lost connection.
      if (error instanceof TypeError && error.cause)
        throw new WebError("unavailable", "Relay could not reach Parallel's web search. Tell the user what you could not check.");
      throw error;
    }
  }

  async function outcome(response: Response, args: Fields): Promise<Fields | "limited"> {
    const { status } = response;
    if (!response.ok) {
      const plain = account && status !== 429 && status !== 402 ? await refusal(response) : undefined;
      if (!plain) await response.body?.cancel();
      // Relay and key-gate forbid a retry or name key-gate; any other plain text is Parallel's, which key-gate passes on.
      const refused = plain && (!plain.retry || plain.reason.startsWith("key-gate ")) ? plain : undefined;
      if (status === 429) return "limited";
      if (status === 402) return unpaid();
      if (refused) throw new WebError(status === 502 ? "unavailable" : "access", `Web search could not use the Parallel account. ${refused.reason.slice(0, 400)}`);
      if (status === 401 || status === 403) throw noAccess();
      throw new WebError("unavailable", `Parallel's web search failed (${status}). Try once more later, or tell the user what you could not check.`);
    }
    const answer = rpcAnswer(await boundedText(response), !!response.headers.get("content-type")?.startsWith("text/event-stream"));
    const malformed = () => new WebError("malformed", "Parallel's answer could not be read. Tell the user what you could not check.");
    if (!answer) throw malformed();
    const result = fields(answer.result) ? answer.result : {};
    const text = Array.isArray(result.content)
      ? result.content.filter((part) => fields(part) && part.type === "text").map((part) => part.text).join("\n") : "";
    if (answer.error || result.isError) {
      // A failure can also arrive inside a successful answer, told only by its code or words.
      let error = fields(answer.error) ? `${answer.error.code} ${answer.error.message}` : text;
      // A failure may quote the request, and a search about rate limits is not a limit reached.
      for (const own of Object.values(args).flat()) if (typeof own === "string") error = error.replaceAll(own, "");
      if (/rate.?limit|too many requests|quota|\b429\b/i.test(error)) return "limited";
      if (/insufficient (credit|balance|fund)|payment required|\b402\b/i.test(error)) return unpaid();
      if (/invalid api key|unauthori[sz]ed|\b401\b/i.test(error)) throw noAccess();
      throw new WebError("unavailable", "Parallel could not carry out this request. Try other words or another page, or tell the user what you could not check.");
    }
    // The text part repeats the structured result as JSON.
    const data = result.structuredContent ?? json(text);
    if (!fields(data) || !Array.isArray(data.results)) throw malformed();
    return data;
  }

  /** Without a key, being asked to pay means that the free use is spent. */
  function unpaid(): "limited" {
    if (!account) return "limited";
    throw new WebError("credit", "The Parallel account has no credit left, so searches that need it fail until the user adds some. Tell the user.");
  }
  const noAccess = () => new WebError("access", account
    ? "Parallel did not accept the configured API key. Tell the user to check the web search setup in Relay's running guide."
    : "Parallel refused a search without a key. Tell the user that web search needs setting up again.");

  return {
    /** Up to five pages for a goal, best first, each with its own passages. */
    async search({ objective, queries }: Search, signal?: AbortSignal): Promise<SearchResult> {
      const goal = words(objective), terms = queries.map(words).filter(Boolean);
      if (!goal || !terms.length || terms.length > 3)
        throw new Error("Give an objective, the public goal of the search, and one to three related queries.");
      // A goal and keywords are short; longer text is likely to carry the chat along.
      if (goal.length > 500 || terms.some((term) => term.length > 200))
        throw new Error("Shorten the search: at most 500 characters for the objective and 200 for each query.");
      const data = await call("web_search",
        { objective: publicText(goal), search_queries: terms.map(publicText) }, signal);
      const pages = new Map<string, Fields>();
      for (const item of data.results as unknown[]) {
        if (!fields(item) || !webAddress(item.url)) continue;
        const page = pageIdentity(String(item.url));
        if (!pages.has(page)) pages.set(page, item);
      }
      const found = [...pages.values()].slice(0, maxSources);
      if (!found.length) return { results: [], note: "The search worked but found no pages. Other words or another language may; this does not show that nothing exists." };
      const texts = found.map(excerpts), given = shares(texts);
      return {
        results: found.map((item, index) => ({ ...source(item), text: startOf(texts[index], given[index]),
          ...(given[index] < texts[index].length ? { cut: true as const } : {}) })),
        ...(pages.size > found.length ? { leftOut: pages.size - found.length } : {}),
      };
    },

    /** One page: the passages that fit a question, or its full text from an offset. */
    async read({ url, question, fullText = false, offset = 0 }: PageRead, signal?: AbortSignal): Promise<PageText> {
      const address = publicUrl(url), asked = publicText(words(question));
      // Only the full text has offsets, so an offset asks for it.
      const whole = fullText || offset > 0;
      const data = await call("web_fetch", { urls: [address],
        // Parallel reads at most 200 characters of an objective.
        ...(whole ? { full_content: true } : asked ? { objective: startOf(asked, 200) } : {}) }, signal);
      const page = (data.results as unknown[]).find(fields);
      const text = !page ? "" : whole ? typeof page.full_content === "string" ? page.full_content : "" : excerpts(page);
      if (!page || !text) {
        const failure = Array.isArray(data.errors) ? data.errors.find(fields) : undefined;
        const code = Number(failure?.http_status_code);
        throw new WebError("page", `Parallel could not read this page${code >= 400 ? ` (the site answered ${code})` : ""}. ` +
          "Try another source, or tell the user that this page could not be checked.");
      }
      const from = { ...source(page), url: webAddress(page.url) ? String(page.url) : address };
      if (!whole) {
        const shown = startOf(text, maxText);
        return { ...from, text: shown,
          partial: "Excerpts only. If something is missing, ask a more exact question, or set fullText to read the whole page." };
      }
      if (offset >= text.length) throw new Error(`The page's text ends at ${text.length} characters, before this offset.`);
      const shown = startOf(text.slice(offset), maxText), end = offset + shown.length;
      return { ...from, text: shown, ...(end < text.length || offset > 0
        ? { partial: `Characters ${offset} to ${end} of ${text.length}.` } : {}),
        ...(end < text.length ? { nextOffset: end } : {}) };
    },
  };
}

export type PublicWeb = ReturnType<typeof createPublicWeb>;

/** [free], and [paid] only while the free limit lasts. Any other failure of the free search stays one, so it costs nothing. */
function freeFirst(free: PublicWeb, paid: PublicWeb): PublicWeb {
  const atLimit = <T>(pay: () => Promise<T>) => (error: unknown) => {
    if (error instanceof WebError && error.kind === "limit") return pay();
    throw error;
  };
  return {
    search: (goal, signal) => free.search(goal, signal).catch(atLimit(() => paid.search(goal, signal))),
    read: (page, signal) => free.read(page, signal).catch(atLimit(() => paid.read(page, signal))),
  };
}

/**
 * Web search as RELAY_WEB_SEARCH sets it. `free`, the default, sends no key and
 * never uses the account. `account` bills the user's Parallel account, with the
 * key where [connection] keeps the model providers' keys. `auto` is free until
 * the free limit is reached, then uses the account until that limit ends.
 */
export function configuredWeb(connection: ProviderConnection): PublicWeb {
  const paid = () => createPublicWeb({ account: true, send: (request) => connection.send("parallel", path, request) });
  switch (process.env.RELAY_WEB_SEARCH) {
    case undefined:
    case "free": return createPublicWeb();
    case "account": return paid();
    case "auto": return freeFirst(createPublicWeb(), paid());
    default: throw new Error("RELAY_WEB_SEARCH must be free, auto or account.");
  }
}
