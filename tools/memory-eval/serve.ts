// One throwaway Relay, as relay.ts's child: `serve.ts <checkout> <data folder>
// <provider address>`. The only file that knows a version's code, which is one
// function: `startWorkspace` in its server/runtime.ts. It is told to make no
// private test cases, since the evaluation marks every answer. relay.ts gives it
// what a version reads: its environment and the pass in its data folder.
// It ends, and its data folder goes, when its parent ends or lets go of it.
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";

const [checkout, dataDir, provider] = process.argv.slice(2);
const parentGone = new Promise<void>((resolve) => {
  process.once("disconnect", resolve);
  if (!process.connected) resolve();
});

// Relay reaches its provider through key-gate, whose address is fixed. Here that
// is the parent, and nothing else off this computer can be reached.
const keyGate = "http://127.0.0.1:3280";
const outside = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === keyGate) return outside(provider + url.pathname + url.search, init);
  if (url.hostname !== "127.0.0.1") throw new Error(`The memory evaluation refused a request to ${url.origin}.`);
  return outside(input, init);
};

try {
  const { startWorkspace } = await import(pathToFileURL(join(checkout, "server/runtime.ts")).href);
  const workspace = await startWorkspace(dataDir, () => [], undefined, { cases: false });
  try {
    serve({ fetch: workspace.app.fetch, hostname: "127.0.0.1", port: 0 }, (info: AddressInfo) => {
      if (process.connected) process.send!({ port: info.port });
    });
    await parentGone;
  } finally {
    await workspace.close();
  }
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}
process.exit();
