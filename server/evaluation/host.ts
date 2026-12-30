import type { liveProviders } from "../../shared/provider.ts";
import type { Bot, Message, Run } from "../../shared/types.ts";
import type { Chat, Memory, MemoryHost } from "../memory/index.ts";

/** What evaluation needs from Relay. They share a database, but its queries reach Relay's own records only through this. */
export interface EvaluationHost extends Pick<MemoryHost, "transaction" | "clock" | "erased" | "rewriteTools"> {
  readonly memory: Pick<Memory, "changes" | "describe" | "eraseUnneeded" | "pages" | "position" | "projectName" | "record" | "stateAt" | "values">;
  /** The model steps of a run: the number of the last change to memory when each began, and the message it wrote, or null when that is not recorded. */
  readonly steps: { of(runId: string): Array<{ step: number; at: string; seq: number; messageId: string | null }> };
  /** Undefined when it is deleted or, without `trashToo`, in Trash. */
  chat(id: string, trashToo?: boolean): Chat | undefined;
  /** The best matches for `query` in the chats that a question of this one in that project may read. `before`: only what was said before this message. */
  searchHistory(reader: { conversationId: string; projectId: string | null }, query: string, before?: string): Array<{ message: Pick<Message, "id"> }>;
  /** The chat a message is in, also one in Trash. Undefined when it is deleted. */
  chatOf(messageId: string): string | undefined;
  /** Every message, the oldest first, then every bot and every call of a tool for memory, projects or earlier chats, each with its chat if it has one and what a user or a model wrote there. Only a message has `role` and `at`. */
  texts(): Iterable<{ id: string; chatId: string | null; text: string; role?: Message["role"]; at?: string }>;
  /** The runs under way, whose replies are still to be stored. */
  openRuns(): Array<{ id: string; chatId: string }>;
  run(id: string): Run | undefined;
  bot(id: string): Bot | undefined;
}

export type LiveProvider = keyof typeof liveProviders;

/** How a request reaches a provider. */
export interface Sending { send(provider: LiveProvider, path: string, request: { method: string; headers: Record<string, string>; body: Uint8Array<ArrayBuffer>; signal: AbortSignal }): Promise<Response> }

/** The models that cost money and give the user's text to a company, which a comparison or a study asks only with the user's permission. */
export interface PaidModels {
  /** Undefined for a model without a price, which no limit could hold. */
  providerOf(model: string): LiveProvider | undefined;
  /** The most in US dollars that a request can cost, with this many bytes beside its pictures: what is sent alone, and with an answer of this many tokens. */
  atMost(model: string, bytes: number, pictures: number, longestAnswer: number): { input: number; all: number };
  /** Sends within one limit in US dollars, and nothing that could go past it. */
  budget(maxUsd: number): {
    /** A way to a provider that also counts what went through it alone, in dollars and in the tokens of the last answer. `leaving` hears the most that a request can cost just before it goes, and stops it by throwing. `longestAnswer`: where an answer is cut, in tokens, when not at the usual 1,500. `refused`: that the connection and not the provider answered a request, and whether that can have gone out all the same. */
    connect(leaving?: (usd: number) => void, longestAnswer?: number): { connection: Sending; spent(): number; used(): { input: number; output: number } | undefined; refused(): { sent: boolean } | undefined };
    /** Why it sends nothing more. `limit`: a request did not fit. If not, the provider cannot be reached. */
    stopped(provider: LiveProvider): { limit: boolean } | undefined;
  };
}
