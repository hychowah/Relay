import type { Chat, MemoryHost } from "../memory/index.ts";

/** What evaluation needs from Relay. They share a database, but its queries reach Relay's own records only through this. */
export interface EvaluationHost extends Pick<MemoryHost, "transaction" | "clock"> {
  /** Undefined when it is deleted or, without `trashToo`, in Trash. */
  chat(id: string, trashToo?: boolean): Chat | undefined;
  /** The chat a message is in, also one in Trash. Undefined when it is deleted. */
  chatOf(messageId: string): string | undefined;
}
