import type { Bot, Message, Run } from "../../shared/types.ts";
import type { Chat, Memory, MemoryHost } from "../memory/index.ts";

/** What evaluation needs from Relay. They share a database, but its queries reach Relay's own records only through this. */
export interface EvaluationHost extends Pick<MemoryHost, "transaction" | "clock" | "erased" | "rewriteTools"> {
  readonly memory: Pick<Memory, "eraseUnneeded" | "pages" | "position" | "projectName" | "record" | "stateAt" | "values">;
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
