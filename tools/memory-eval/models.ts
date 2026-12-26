// The models a side can name, each as the connection `startRelay` answers
// Relay's provider requests with: scripted, or paid within one budget.
import { setTimeout as delay } from "node:timers/promises";
import { type LiveMode, type ProviderConnection, refusal, refuse, type Service } from "../../server/provider-connection.ts";

/** One request of Relay's to its model, as a script sees it. */
export interface Asked {
  /** The check after a reply, which wants JSON, rather than the user's message. */
  check: boolean;
  /** The user's message, or the check's whole prompt. */
  text: string;
  /** What Relay gives with each step: its workspace state, with the memories in it. */
  state: string;
  /** What each tool this turn has called gave back, oldest first. */
  results: string[];
}

/** Text to answer with, or a tool to call first. */
export type Answer = string | { tool: string; input: object };
export type Script = (asked: Asked) => Answer | Promise<Answer>;

/** Answers as DeepSeek does, so a script's model runs as that provider. */
function scripted(script: Script): ProviderConnection {
  return {
    status: async () => ({ hasKey: true, keyStatus: "Scripted" }),
    async send(_mode, _path, request) {
      const { messages, tools } = JSON.parse(Buffer.from(request.body!).toString()) as
        { messages: Array<{ role: string; content: unknown }>; tools?: unknown[] };
      const asked = messages.findLastIndex((message) => message.role === "user");
      // A message's text comes as a string or as parts.
      const text = ({ content }: { content: unknown }) =>
        typeof content === "string" ? content : (content as Array<{ text?: string }>).map((part) => part.text ?? "").join("\n");
      const results = messages.slice(asked + 1).filter((message) => message.role === "tool").map(text);
      const answer = await script({
        check: !tools?.length, text: text(messages[asked]), results,
        state: messages.filter((message) => message.role === "system").map(text).join("\n"),
      });
      const chunk = (delta: object, finish_reason: string | null = null) =>
        `data: ${JSON.stringify({ id: "scripted", object: "chat.completion.chunk", created: 0, model: "scripted", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      return new Response((typeof answer === "string"
        ? chunk({ role: "assistant", content: answer }) + chunk({}, "stop")
        : chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${results.length}`, type: "function",
            function: { name: answer.tool, arguments: JSON.stringify(answer.input) } }] }) + chunk({}, "tool_calls")) + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } });
    },
  };
}

interface Price {
  provider: LiveMode;
  /** The day the prices were read on the provider's own page. */
  checked: string;
  /** USD per million tokens: `write` and `read` for input written to and read from its cache. */
  input: number; output: number; write: number; write1h: number; read: number;
}

/** The paid models a side can name. Add one with its prices; without them it cannot be kept within a budget. */
const prices: Record<string, Price> = {
  // The off-peak prices; `rateNow` doubles them in peak hours.
  "deepseek-flash": { provider: "deepseek", checked: "2026-12-26", input: 0.15, output: 0.6, write: 0.15, write1h: 0.15, read: 0.003 },
  "gpt-6.2-sol": { provider: "openai", checked: "2026-12-26", input: 2, output: 10, write: 2.5, write1h: 2.5, read: 0.1 },
  "claude-sonnet-5-6": { provider: "anthropic", checked: "2026-12-26", input: 2, output: 10, write: 2.5, write1h: 4, read: 0.1 },
};

/** DeepSeek costs double in peak hours, 01:00 to 04:00 and 06:00 to 10:00 UTC from Monday to Friday. Chinese holidays, which are off-peak, count as peak. */
function rateNow({ provider }: Price): number {
  const now = new Date(), day = now.getUTCDay(), hour = now.getUTCHours();
  return provider === "deepseek" && day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10)) ? 2 : 1;
}

function cost(price: Price, usage: any): number {
  if (price.provider === "deepseek") {
    const hit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
    return (hit * price.read + (usage.prompt_tokens - hit) * price.input + usage.completion_tokens * price.output) / 1e6;
  }
  if (price.provider === "openai") {
    // Input from no cache counts as written to it, the dearer of the two, unless it says how much was.
    const all = usage.input_tokens, hit = usage.input_tokens_details?.cached_tokens ?? 0;
    const wrote = usage.input_tokens_details?.cache_write_tokens ?? all - hit;
    return (hit * price.read + wrote * price.write + (all - hit - wrote) * price.input + usage.output_tokens * price.output) / 1e6;
  }
  const hour = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return (usage.input_tokens * price.input + usage.output_tokens * price.output + hour * price.write1h +
    ((usage.cache_creation_input_tokens ?? 0) - hour) * price.write + (usage.cache_read_input_tokens ?? 0) * price.read) / 1e6;
}

/** No answer may be longer, so that the worst case is a real one. */
const longestAnswer = 1500;

/**
 * `live`, for the models in the price table, within one limit. A request is sent
 * only when all that was spent, the worst case of each request under way and its
 * own still fit in it. An answer whose cost it cannot tell costs its worst case.
 */
function withinBudget(live: ProviderConnection, maxUsd: number) {
  // A request under way counts at its worst case.
  let spent = 0, underWay = 0, ranOut = false;
  const send = async (mode: Service, path: string, request: Parameters<ProviderConnection["send"]>[2], own: { spent: number; waited: boolean }) => {
    const sent = JSON.parse(Buffer.from(request.body!).toString());
    const price = prices[sent.model];
    if (!price) return refuse(`The memory evaluation has no price for the model ${sent.model}.`);
    const length = price.provider === "openai" ? "max_output_tokens" : "max_tokens";
    sent[length] = Math.min(sent[length] ?? longestAnswer, longestAnswer);
    const body = new TextEncoder().encode(JSON.stringify(sent));
    // At least 2.5 bytes make a token.
    const offPeak = (body.length / 2.5 * price.write1h + longestAnswer * price.output) / 1e6;
    // The requests under way may cost less than their worst case, and so leave room.
    while (spent + offPeak * rateNow(price) > maxUsd && underWay) {
      own.waited = true;
      await delay(50, undefined, { signal: request.signal });
    }
    const rate = rateNow(price), worst = offPeak * rate;
    if (spent + worst > maxUsd) {
      ranOut = true;
      return refuse("The memory evaluation's spending limit is reached.");
    }
    const charge = (usd: number) => { spent += usd; own.spent += usd; };
    charge(worst);
    underWay++;
    let settled = false;
    const settle = (usd: number) => {
      if (settled) return;
      settled = true;
      underWay--;
      charge(usd - worst);
    };
    try {
      const answer = await live.send(mode, path, { ...request, body });
      if (!answer.ok || !answer.body) {
        const text = await answer.text();
        const again = new Response(text, { status: answer.status, headers: answer.headers });
        // Providers charge nothing for an error of their own; the connection's says when nothing was sent.
        const refused = await refusal(again.clone());
        settle(!answer.ok && (!refused || refused.reason.includes("No API request was sent.")) ? 0 : worst);
        return again;
      }
      let started: object | undefined, usage: object | undefined, rest = "";
      const decoder = new TextDecoder();
      const read = (line: string) => {
        if (!line.startsWith("data:")) return;
        try {
          const event = JSON.parse(line.slice(5));
          started = { ...started, ...event.message?.usage };
          // Claude's first event has the input alone. Only a last one counts the answer too.
          const total = event.usage ?? event.response?.usage;
          if (total) usage = { ...started, ...total };
        } catch { /* Not JSON, such as [DONE]. */ }
      };
      const end = () => {
        const usd = usage ? cost(price, usage) * rate : worst;
        settle(Number.isFinite(usd) ? usd : worst);
      };
      // Cancelled when either side hangs up before the end, which the DOM's type does not know yet.
      const meter: Transformer<Uint8Array, Uint8Array> & { cancel(): void } = {
        transform(chunk, controller) {
          controller.enqueue(chunk);
          const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
          rest = lines.pop()!;
          lines.forEach(read);
        },
        flush: end,
        cancel: end,
      };
      return new Response(answer.body.pipeThrough(new TransformStream(meter)), { status: answer.status, headers: answer.headers });
    } catch (error) {
      settle(worst);
      throw error;
    }
  };
  return {
    /** A connection that also knows what went through it alone. */
    connect() {
      const own = { spent: 0, waited: false };
      const connection: ProviderConnection = { ...live, send: (mode, path, request) => send(mode, path, request, own) };
      return { connection, spent: () => own.spent, waited: () => own.waited };
    },
    spent: () => spent, ranOut: () => ranOut,
  };
}

/**
 * The models of one command run: `scripts` by name, and the paid ones through
 * `live`, which together spend at most `maxUsd`.
 */
export function sideModels(scripts: Record<string, Script>, live: ProviderConnection, maxUsd?: number) {
  const budget = withinBudget(live, maxUsd ?? 0);
  return {
    /**
     * What `startRelay` needs for one Relay with the model, what that has cost,
     * and whether a request of it had to wait for room under the limit. Throws
     * for a name it does not know, and for a paid one without a limit.
     */
    model(name: string): { provider: LiveMode; model: string; connection: ProviderConnection; spent(): number; waited(): boolean } {
      if (Object.hasOwn(scripts, name)) return { provider: "deepseek", model: name, connection: scripted(scripts[name]), spent: () => 0, waited: () => false };
      if (!Object.hasOwn(prices, name))
        throw new Error(`Unknown model ${name}. Known: ${[...Object.keys(scripts), ...Object.keys(prices)].join(", ")}.`);
      if (!maxUsd) throw new Error(`${name} costs money: give a spending limit.`);
      return { provider: prices[name].provider, model: name, ...budget.connect() };
    },
    /** What all of them have cost so far, in USD, with the worst case of each request under way. */
    spent: budget.spent,
    /** Whether the limit has stopped a request, so that runs under way are not to be judged. */
    ranOut: budget.ranOut,
  };
}
