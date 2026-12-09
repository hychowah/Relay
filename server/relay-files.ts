import type { OperationImage, OperationResult } from "../shared/types.ts";
import type { ResultFile } from "./app.ts";
import type { Store } from "./store.ts";

// Images the agent hands to an app by id, from its own conversation: a tool
// record's kept file (a Browser copy, another app's result image), whose id is
// the tool's, or a message's screenshot, whose id is the message's.
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const largestImage = 10 * 1024 * 1024;

/**
 * The file an app_call result keeps, and whether the chat shows it: a built-in
 * app's file is shown, as before; another app's result image only goes to the
 * model, so it is kept unseen for the agent to pass on.
 */
export function keptFile(result: OperationResult, file?: ResultFile): { file: ResultFile; shown: boolean } | undefined {
  if (file) return { file, shown: true };
  const image: OperationImage | undefined = result.image;
  if (image) return { file: { name: "image.png", mimeType: image.mimeType, bytes: Buffer.from(image.base64, "base64") }, shown: false };
}

function conversationImage(store: Store, conversationId: string, id: string): ResultFile | undefined {
  const file = store.toolFile(conversationId, id);
  if (file) return file;
  const png = store.capture(conversationId, id);
  if (png) return { name: "screenshot.png", mimeType: "image/png", bytes: png };
}

/** Replaces each {"relayFile": id} in app_call arguments with that image's {name, mimeType, base64}. */
export function withRelayFiles(store: Store, conversationId: string, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => withRelayFiles(store, conversationId, item));
  if (!value || typeof value !== "object") return value;
  const fields = value as Record<string, unknown>;
  if (!Object.hasOwn(fields, "relayFile"))
    return Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, withRelayFiles(store, conversationId, item)]));
  const id = fields.relayFile;
  const file = typeof id === "string" ? conversationImage(store, conversationId, id) : undefined;
  if (!file) throw new Error(`This chat has no image with relayFile ${JSON.stringify(id)}. ` +
    "Use the relayFile id from a browser.copyImage or app result, or from the user's screenshot, in this chat.");
  if (!imageTypes.has(file.mimeType) || file.bytes.length > largestImage)
    throw new Error(`relayFile ${JSON.stringify(id)} is not a PNG, JPEG, GIF or WebP image of at most 10 MiB.`);
  return { name: file.name, mimeType: file.mimeType, base64: Buffer.from(file.bytes).toString("base64") };
}
