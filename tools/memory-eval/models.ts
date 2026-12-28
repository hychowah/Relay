// The models a side can name, each as the connection `startRelay` answers
// Relay's provider requests with: scripted, or paid within one budget.
import { setTimeout as delay } from "node:timers/promises";
import { prices, withinBudget } from "../../server/provider-budget.ts";
import type { LiveMode, ProviderConnection } from "../../server/provider-connection.ts";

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
/** `wait`: lets time pass, which a replay only counts. */
export type Script = (asked: Asked, wait: (ms: number) => Promise<unknown>) => Answer | Promise<Answer>;

/** Answers as DeepSeek does, so a script's model runs as that provider. */
export function scripted(script: Script): ProviderConnection {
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
      }, delay);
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

/**
 * The models of one command run: `scripts` by name, and the paid ones through
 * `live`, which together spend at most `maxUsd`.
 */
export function sideModels(scripts: Record<string, Script>, live: ProviderConnection, maxUsd?: number) {
  const budget = withinBudget(live, maxUsd ?? 0);
  return {
    /** What `startRelay` needs for one Relay with the model, and what that has cost. Throws for a name it does not know, and for a paid one without a limit. */
    model(name: string): { provider: LiveMode; model: string; connection: ProviderConnection; spent(): number } {
      if (Object.hasOwn(scripts, name)) return { provider: "deepseek", model: name, connection: scripted(scripts[name]), spent: () => 0 };
      if (!Object.hasOwn(prices, name))
        throw new Error(`Unknown model ${name}. Known: ${[...Object.keys(scripts), ...Object.keys(prices)].join(", ")}.`);
      if (!maxUsd) throw new Error(`${name} costs money: give a spending limit.`);
      return { provider: prices[name].provider, model: name, ...budget.connect() };
    },
    /** What all of them have cost so far, in USD, with the worst case of each request under way. */
    spent: budget.spent,
    /** Why no new paid run may start with this provider: a request did not fit under the limit, or the connection refused to send one. */
    stopped: (provider: LiveMode) => budget.stopped(provider)?.reason,
  };
}
