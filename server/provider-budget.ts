// Paid requests to a provider within one limit, for the memory evaluation: its
// made-up suite (`tools/memory-eval/models.ts`) and the private comparisons
// that the user allowed (`server/evaluation/permission.ts`).
import { type LiveMode, type ProviderConnection, refusal, refuse, type Service } from "./provider-connection.ts";

interface Price {
  provider: LiveMode;
  /** The day the prices were read on the provider's own page. */
  checked: string;
  /** USD per million tokens: `write` and `read` for input written to and read from its cache. */
  input: number; output: number; write: number; write1h: number; read: number;
}

/** The paid models that a memory evaluation can name. Add one with its prices; without them it cannot be kept within a budget. */
export const prices: Record<string, Price> = {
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
/** What the providers call it. Only the one that a provider heeds is sent. */
const lengths = ["max_tokens", "max_output_tokens", "max_completion_tokens"];

/**
 * `live`, for the models in the price table, within one limit. A request is sent
 * only when all that was spent, the worst case of each request under way and its
 * own still fit in it. An answer whose cost it cannot tell costs its worst case.
 */
export function withinBudget(live: ProviderConnection, maxUsd: number) {
  // A request under way counts at its worst case.
  let spent = 0, overLimit: string | undefined;
  /** Why the connection sends nothing more to a provider. */
  const refusedBy = new Map<Service, string>();
  const send = async (mode: Service, path: string, request: Parameters<ProviderConnection["send"]>[2], own: { spent: number }) => {
    const sent = JSON.parse(Buffer.from(request.body!).toString());
    const price = prices[sent.model];
    if (!price) return refuse(`The memory evaluation has no price for the model ${sent.model}.`);
    const length = price.provider === "openai" ? "max_output_tokens" : "max_tokens";
    const asked = Number.isInteger(sent[length]) && sent[length] > 0 ? sent[length] : longestAnswer;
    for (const name of lengths) delete sent[name];
    sent[length] = Math.min(asked, longestAnswer);
    const body = new TextEncoder().encode(JSON.stringify(sent));
    // ASCII text has at least 2.5 bytes to a token. Other text can come near a token for each byte.
    const tokens = body.reduce((sum, byte) => sum + (byte < 128 ? 1 / 2.5 : 1), 0);
    const rate = rateNow(price), worst = (tokens * price.write1h + longestAnswer * price.output) / 1e6 * rate;
    if (spent + worst > maxUsd) return refuse(overLimit = "The memory evaluation's spending limit is reached.");
    const charge = (usd: number) => { spent += usd; own.spent += usd; };
    charge(worst);
    let settled = false;
    const settle = (usd: number) => {
      if (settled) return;
      settled = true;
      charge(usd - worst);
    };
    try {
      const answer = await live.send(mode, path, { ...request, body });
      if (!answer.ok || !answer.body) {
        const text = await answer.text();
        const again = new Response(text, { status: answer.status, headers: answer.headers });
        // Providers charge nothing for an error of their own; the connection's says when nothing was sent.
        const refused = await refusal(again.clone());
        if (refused && !refused.retry) refusedBy.set(mode, refused.reason);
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
    /** A connection that also counts what went through it alone. */
    connect() {
      const own = { spent: 0 };
      const connection: ProviderConnection = { ...live, send: (mode, path, request) => send(mode, path, request, own) };
      return { connection, spent: () => own.spent };
    },
    spent: () => spent,
    /** Why it sends nothing more to a provider. `limit`: a request did not fit. If not, the connection refused to send one. */
    stopped(provider: Service): { limit: boolean; reason: string } | undefined {
      const reason = overLimit ?? refusedBy.get(provider);
      return reason === undefined ? undefined : { limit: overLimit !== undefined, reason };
    },
  };
}

/** The priced models of a connection, for whoever asks the user for a limit first. */
export const paidModels = (live: ProviderConnection) => ({
  providerOf: (model: string): LiveMode | undefined => Object.hasOwn(prices, model) ? prices[model].provider : undefined,
  budget: (maxUsd: number) => withinBudget(live, maxUsd),
});
