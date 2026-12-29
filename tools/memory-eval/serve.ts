// One throwaway Relay, as relay.ts's child: `serve.ts <checkout> <data folder>
// <provider address>`. The only file that knows a version's code: `startWorkspace`
// in its server/runtime.ts and, only when relay.ts names an apps file, the parts of
// which its server/index.ts makes the app list. It is told to make no
// private test cases, since the evaluation marks every answer. relay.ts gives it
// what a version reads: its environment and the pass in its data folder.
// It ends, and its data folder goes, when its parent ends or lets go of it.
import { subscribe } from "node:diagnostics_channel";
import { readFileSync, rmSync } from "node:fs";
import type { AddressInfo, Server } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";

const [checkout, dataDir, provider] = process.argv.slice(2), appsFile = process.env.RELAY_APPS_FILE;
const parentGone = new Promise<void>((resolve) => {
  process.once("disconnect", resolve);
  if (!process.connected) resolve();
});

// Relay reaches its provider through key-gate, whose address is fixed. Here that
// is the parent. Else this process reaches only the apps that it is given and
// itself, which is every port that it has listened on: its agent service gets one
// that it tried first.
const keyGate = "http://127.0.0.1:3280";
const reachable = new Set<string>(appsFile ? (JSON.parse(readFileSync(appsFile, "utf8")) as Array<{ serverUrl: string }>).map(({ serverUrl }) => new URL(serverUrl).origin) : []);
subscribe("tracing:net.server.listen:asyncEnd", (message) => {
  const address = (message as { server: Server }).server.address();
  if (address && typeof address === "object") reachable.add(`http://127.0.0.1:${address.port}`);
});
const outside = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === keyGate) return outside(provider + url.pathname + url.search, init);
  // As a failed fetch, so that Relay tells the agent what it does when there is no network.
  if (!reachable.has(url.origin)) throw new TypeError(`The memory evaluation refused a request to ${url.origin}.`, { cause: { code: "ENETUNREACH" } });
  return outside(input, init);
};

/** A file of the version. */
const load = (path: string) => import(pathToFileURL(join(checkout, path)).href);

/** The app list as the version's own service makes it. */
async function appList() {
  const [{ appRegistry }, { createBrowser }, { createFiles }, { configuredWeb }, { providerConnection }] = await Promise.all(["app-registry", "browser", "files", "public-web", "runtime"].map((name) => load(`server/${name}.ts`)));
  const browser = createBrowser(configuredWeb(providerConnection(dataDir)));
  return [appRegistry(appsFile, [browser.app, createFiles(dataDir).app]), browser.readScreen];
}

try {
  const { startWorkspace } = await load("server/runtime.ts"), [apps, readScreen] = appsFile ? await appList() : [() => []];
  const workspace = await startWorkspace(dataDir, apps, readScreen, { cases: false });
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
