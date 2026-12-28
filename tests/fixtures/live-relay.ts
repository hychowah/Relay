// A whole Relay of one checkout that stands for the user's own in the acceptance
// test: `live-relay.ts <checkout> <data folder> <provider address>`. Its cases
// and its data stay when it ends, unlike those of tools/memory-eval/serve.ts.
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";

const [checkout, dataDir, provider] = process.argv.slice(2), outside = globalThis.fetch;
// Its key-gate is made up too, and nothing off this computer can be reached.
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === "http://127.0.0.1:3280") return outside(provider + url.pathname + url.search, init);
  if (url.hostname !== "127.0.0.1") throw new Error("Nothing off this computer.");
  return outside(input, init);
};
const { startWorkspace } = await import(pathToFileURL(join(checkout, "server/runtime.ts")).href) as typeof import("../../server/runtime.ts");
const workspace = await startWorkspace(dataDir, () => []);
serve({ fetch: workspace.app.fetch, hostname: "127.0.0.1", port: 0 }, (info: AddressInfo) => { process.send!({ port: info.port }); });
process.once("disconnect", async () => {
  await workspace.close();
  process.exit();
});
