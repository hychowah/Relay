// The Relay service: one backend for the Flutter app and the web page, so
// both clients share one set of records.
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { addAdBlock } from "./ad-block.ts";
import { appRegistry } from "./app-registry.ts";
import { addAppServers } from "./app-servers.ts";
import { attachBrowserProxy } from "./browser-proxy.ts";
import { createBrowser } from "./browser.ts";
import { createFiles } from "./files.ts";
import { flutterReleases } from "./flutter-releases.ts";
import { configuredWeb } from "./public-web.ts";
import { onlyRelayHosts, relayHosts } from "./relay-hosts.ts";
import { providerConnection, startWorkspace } from "./runtime.ts";

const dataDir = resolve(process.env.RELAY_DATA_DIR ?? "runtime");
mkdirSync(dataDir, { recursive: true });
const browser = createBrowser(configuredWeb(providerConnection(dataDir)));
const files = createFiles(dataDir);
const apps = appRegistry(process.env.RELAY_APPS_FILE, [browser.app, files.app]);
const workspace = await startWorkspace(dataDir, apps, browser.readScreen);
workspace.app.route("/", flutterReleases(resolve(dataDir, "releases")));
files.addRoutes(workspace.app);
addAppServers(workspace.app, process.env.RELAY_SERVERS_FILE);
// The Browser's ad blocking rules (desktop only). Hourly, so a first start
// without the network gets the lists soon after it is back. RELAY_AD_BLOCK=off
// fetches no lists, for a test or a measurement that must not use the network.
const refreshAdBlock = addAdBlock(workspace.app, resolve(dataDir, "ad-block"));
let adBlockTimer: NodeJS.Timeout | undefined;
if (process.env.RELAY_AD_BLOCK !== "off") {
  void refreshAdBlock();
  adBlockTimer = setInterval(() => void refreshAdBlock(), 60 * 60_000);
  adBlockTimer.unref();
}
workspace.app.use("/flutter-host.html", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});
// `public` first: the build copies it into `dist`, and a checkout that has
// not been built since must still serve the current bridge and host page.
workspace.app.use("/*", serveStatic({ root: "./public" }));
workspace.app.use("/*", serveStatic({ root: "./dist" }));
workspace.app.get("/", serveStatic({ path: "./dist/index.html" }));
const host = process.env.RELAY_HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3250);
// RELAY_ORIGIN is the address other devices use, such as a tailnet forward.
const fetch = onlyRelayHosts(workspace.app.fetch, relayHosts(port, process.env.RELAY_ORIGIN));
const server = serve({ fetch, hostname: host, port }, () => {
  console.log(`Relay: http://${host}:${port}`);
});
browser.attach(server);
const proxy = attachBrowserProxy(server);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(adBlockTimer);
  server.close();
  browser.close();
  proxy.close();
  await workspace.close();
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
