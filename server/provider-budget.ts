// Paid requests to a provider within one limit, for the memory evaluation: its
// made-up suite (`tools/memory-eval/models.ts`), and the private comparisons
// and studies that the user allowed (`server/evaluation/permission.ts` and
// `study-permission.ts`).
import { type LiveMode, type ProviderConnection, refusal, refuse, type Service } from "./provider-connection.ts";

interface Price {
  provider: LiveMode;
  /** The day the prices were read on the provider's own page. */
  checked: string;
  /** USD per million tokens: `write` and `read` for input written to and read from its cache. */
  input: number; output: number; write: number; write1h: number; read: number;
  /** The most tokens that one picture can count as. Without it the model is given none. */
  picture?: number;
}

/** The paid models that a memory evaluation can name. Add one with its prices; without them it cannot be kept within a budget. */
export const prices: Record<string, Price> = {
  // The off-peak prices; `rateNow` doubles them in peak hours.
  // Looked up on 2026-12-30: it makes a larger picture smaller, to 1,024 tokens. https://api-docs.deepseek.com/guides/vision/
  "deepseek-flash": { provider: "deepseek", checked: "2026-12-26", input: 0.15, output: 0.6, write: 0.15, write1h: 0.15, read: 0.003, picture: 1_024 },
  // Looked up on 2026-12-29: OpenAI refuses a picture of more than 30,000 patches, and a patch counts as 1.2 tokens with
  // the current models that its guide lists, which does not list this one. Claude makes a larger picture smaller, to 4,784.
  // https://developers.openai.com/api/docs/guides/images-vision, https://platform.claude.com/docs/en/build-with-claude/vision
  "gpt-6.2-sol": { provider: "openai", checked: "2026-12-26", input: 2, output: 10, write: 2.5, write1h: 2.5, read: 0.1, picture: 36_000 },
  "claude-sonnet-5-6": { provider: "anthropic", checked: "2026-12-26", input: 2, output: 10, write: 2.5, write1h: 4, read: 0.1, picture: 4_784 },
};

/** What DeepSeek's prices are multiplied by in its peak hours. */
const peak = 2;
/** DeepSeek costs double in peak hours, 01:00 to 04:00 and 06:00 to 10:00 UTC from Monday to Friday. Chinese holidays, which are off-peak, count as peak. */
function rateNow({ provider }: Price): number {
  const now = new Date(), day = now.getUTCDay(), hour = now.getUTCHours();
  return provider === "deepseek" && day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10)) ? peak : 1;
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

/** Input and output tokens as the provider counted them, those from and to its cache too. */
function counted({ provider }: Price, usage: any): { input: number; output: number } {
  if (provider === "deepseek") return { input: usage.prompt_tokens, output: usage.completion_tokens };
  return { input: usage.input_tokens + (provider === "anthropic" ? (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) : 0), output: usage.output_tokens };
}

/**
 * The length of each picture that the user's messages hold as base64, which counts by its size in pixels and not by its bytes.
 * So does one in a tool's result for Claude, as its guides said on 2026-12-30:
 * https://platform.claude.com/docs/en/build-with-claude/vision and .../agents-and-tools/tool-use/overview#pricing.
 * For DeepSeek the agent puts one from a tool in a user's message.
 * OpenAI's guides did not say how one in a tool's result counts, so there its bytes do.
 */
function picturesIn(sent: any): number[] {
  const messages: any[] = [sent.messages, sent.input].find(Array.isArray) ?? [];
  return messages.flatMap((message) => message?.role === "user" && Array.isArray(message.content) ? message.content : [])
    .flatMap((part: any) => part?.type === "tool_result" && Array.isArray(part.content) ? part.content : [part]).flatMap((part: any) =>
    part?.type === "image" && typeof part.source?.data === "string" ? [part.source.data.length]
      : part?.type === "input_image" && typeof part.image_url === "string" && part.image_url.startsWith("data:") ? [part.image_url.length]
      : part?.type === "image_url" && typeof part.image_url?.url === "string" && part.image_url.url.startsWith("data:") ? [part.image_url.url.length] : []);
}

/** The most that a request can cost: what is sent alone, and with the longest answer. No token is less than a byte, and in tables of numbers or rare characters many are hardly more. */
function worstCase(price: Price, bytes: number, pictures: number, longestAnswer: number, rate: number) {
  const input = (bytes + pictures * (price.picture ?? 0)) * price.write1h;
  return { input: input / 1e6 * rate, all: (input + longestAnswer * price.output) / 1e6 * rate };
}

/** How long an answer may be, in tokens, where the caller does not say: no longer, so that the worst case is a real one. */
const usualLongest = 1500;
/** What went through one connection. `refused`: the connection and not the provider answered, and whether the request can have left all the same. */
interface Own { spent: number; used?: { input: number; output: number }; refused?: { sent: boolean } }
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
  const send = async (mode: Service, path: string, request: Parameters<ProviderConnection["send"]>[2], own: Own, leaving: (usd: number) => void, longestAnswer: number) => {
    const sent = JSON.parse(Buffer.from(request.body!).toString());
    const price = prices[sent.model];
    if (!price) return refuse(`The memory evaluation has no price for the model ${sent.model}.`);
    const length = price.provider === "openai" ? "max_output_tokens" : "max_tokens";
    const asked = Number.isInteger(sent[length]) && sent[length] > 0 ? sent[length] : longestAnswer;
    for (const name of lengths) delete sent[name];
    sent[length] = Math.min(asked, longestAnswer);
    const body = new TextEncoder().encode(JSON.stringify(sent));
    const pictures = price.picture ? picturesIn(sent) : [], rate = rateNow(price);
    const worst = worstCase(price, body.length - pictures.reduce((sum, length) => sum + length, 0), pictures.length, sent[length], rate).all;
    if (spent + worst > maxUsd) return refuse(overLimit = "The memory evaluation's spending limit is reached.");
    const charge = (usd: number) => { spent += usd; own.spent += usd; };
    leaving(worst);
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
        const sent = !refused?.reason.includes("No API request was sent.");
        if (refused) own.refused = { sent };
        settle(!answer.ok && (!refused || !sent) ? 0 : worst);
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
        if (usage) own.used = counted(price, usage);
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
    /** A connection that also counts what went through it alone. `leaving` hears the most that a request can cost just before it goes; when it throws, the request does not go. `longestAnswer`: where an answer is cut, in tokens. */
    connect(leaving: (usd: number) => void = () => {}, longestAnswer = usualLongest) {
      const own: Own = { spent: 0 };
      const connection: ProviderConnection = { ...live, send: (mode, path, request) => send(mode, path, request, own, leaving, longestAnswer) };
      return { connection, spent: () => own.spent, used: () => own.used, refused: () => own.refused };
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
  /** At the dearest hours of the provider. */
  atMost: (model: string, bytes: number, pictures: number, longestAnswer: number) => worstCase(prices[model], bytes, pictures, longestAnswer, prices[model].provider === "deepseek" ? peak : 1),
  budget: (maxUsd: number) => withinBudget(live, maxUsd),
});
