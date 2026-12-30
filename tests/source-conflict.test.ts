// Two sources disagree on what the user asked, and nobody says so. The scripted
// model shows what reaches a model and what it can call, not what a real one does.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, type RegisteredApp } from "../server/app.ts";
import { createBrowser } from "../server/browser.ts";
import { Harness } from "../server/harness.ts";
import { startProviderGateway } from "../server/provider-gateway.ts";
import { createPublicWeb, freeSend } from "../server/public-web.ts";
import { Store } from "../server/store.ts";
import { found, page, startParallel } from "./fixtures/parallel.ts";
import { wires } from "./fixtures/wire.ts";

const question = "What is the maximum pressure of the Orrin P7 pump?";
const url = "https://example.com/orrin-p7";
const values = { catalogue: "6 bar (Catalogue, revision 2)", manual: "8 bar (Manual, revision 5)" };
const app = (id: keyof typeof values): RegisteredApp => ({
  id, name: id, description: "Made-up pumps", protocolVersion: 2,
  integration: { discover: async () => ({ operations: [] }), call: async () => ({ data: { maximumPressure: values[id] } }) },
});
const call = (appId: string, operation: string, args: object = {}) => ({ tool: "app_call", input: { appId, operation, arguments: args } });
const systemOf = (body: any): string => body.messages.filter(({ role }: { role: string }) => role === "system").map(({ content }: { content: string }) => content).join("\n");

/** Relay's agent with the two apps and the Browser, or with only the apps that `allowed` names. */
async function answered(t: TestContext, allowed?: string[]) {
  const dir = await mkdtemp(join(tmpdir(), "relay-sources-")), parallel = await startParallel(() => found(page(url, "Rated for at most 8 bar.")));
  const browser = createBrowser(createPublicWeb({ requireNetwork: async () => {}, send: freeSend(parallel.origin) }));
  // Reads both apps, then does what the text it was given says about sources that disagree.
  const { sent, connection } = wires(({ body, check, results }) => {
    if (check) return { text: '{"memories":[]}' };
    const system = systemOf(body), told = /sources[^.]*disagree/.test(system), web = /"allowedApps":\[[^\]]*"id":"browser"/.test(system);
    if (!results) return { calls: [call("catalogue", "pump.read"), call("manual", "pump.read")] };
    if (told && web && results === 2) return { calls: [call("browser", "browser.search", { objective: "Maximum pressure of the Orrin P7 pump", queries: ["Orrin P7 maximum pressure"] })] };
    return { text: !told ? values.catalogue : `${values.catalogue} and ${values.manual} disagree. ${web ? `The web says 8 bar: ${url}` : "I could not check the web."}` };
  });
  const gateway = await startProviderGateway("deepseek", connection), store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [browser.app, app("catalogue"), app("manual")], { mode: "deepseek", model: "deepseek-flash" });
  let harness: Harness | undefined;
  t.after(async () => {
    await workspace.close(); await harness?.close(); await gateway.close();
    browser.close(); await parallel.close(); store.close();
    await rm(dir, { recursive: true, force: true });
  });
  harness = await Harness.start({ dataDir: dir, mode: "deepseek", model: "deepseek-flash", gateway, toolHandler: workspace.toolHandler, contextHandler: workspace.agentContext });
  workspace.setHarness(harness);
  const post = async (path: string, body: object) => (await workspace.app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  const bot = allowed && await post("/api/bots", { name: "Pumps", objective: "Help with pumps", scope: "", appIds: allowed });
  const { id } = await post("/api/conversations", { botId: bot?.id });
  await post(`/api/conversations/${id}/messages`, { text: question, deviceId: "device", tabId: "tab" });
  while (store.activeRun(id)) await delay(50);
  const { messages, tools } = store.snapshot(id)!;
  return { text: messages.at(-1)!.text, tools, searches: parallel.calls.length, bodies: sent.map(({ body }) => body).filter((body) => !JSON.stringify(body).includes("<relay_memory_check>")) };
}

test("today nothing tells the agent what to do when its sources disagree, so one value stands alone", { timeout: 30_000 }, async (t) => {
  const { text, tools, searches, bodies } = await answered(t);
  assert.deepEqual([text, tools.length, searches], [values.catalogue, 2, 0]);
  const last = JSON.stringify(bodies.at(-1));
  assert.ok(last.includes(values.catalogue) && last.includes(values.manual), "The model had both");
  for (const body of bodies) {
    assert.ok(!/\bsources?\b[^.]*(conflict|disagree)/i.test(JSON.stringify(body)), "Only memory has a rule, for its own values");
    assert.ok(/Do not search for [^.]*what the user's apps already show\./.test(systemOf(body)), "It is told not to search for this");
  }
});
