import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { ownerOnly } from "./owner-only.ts";
import { Store } from "./store.ts";
import { createWorkspace, type ReadScreen, type RegisteredApp } from "./app.ts";
import { addBugReports } from "./bug-reports.ts";
import { addBrowserHistory, browserHistoryData } from "./browser-history.ts";
import { addHighlights, highlightsData } from "./highlights.ts";
import { addTabSearch } from "./tab-search.ts";
import { tabSearchEngine } from "./tab-search-engine.ts";
import { addDevices } from "./devices.ts";
import { addVpnSites } from "./vpn-sites.ts";
import { addWrongAnswers } from "./wrong-answers.ts";
import { addStoredData } from "./stored-data.ts";
import { addConversationPins, conversationsData } from "./conversation-retention.ts";
import { createDirectConnection } from "./provider-connection.ts";
import { createKeyGate } from "./key-gate.ts";
import { paidModels } from "./provider-budget.ts";
import { startProviderGateway } from "./provider-gateway.ts";
import { agentPrompt, Harness } from "./harness.ts";
import { stepNamed } from "./run-steps.ts";
import { listProviderModels } from "./provider-models.ts";
import { ProviderSettingsStore } from "./provider-settings.ts";
import { shownModel } from "../shared/provider.ts";
import type { ProviderMode, ProviderSettings, ProviderUpdate } from "../shared/types.ts";

export function providerConnection(dataDir: string) {
  switch (process.env.RELAY_PROVIDER_ACCESS) {
    case undefined:
    case "key-gate": return createKeyGate(dataDir);
    case "direct": return createDirectConnection(dataDir);
    default: throw new Error("RELAY_PROVIDER_ACCESS must be key-gate or direct.");
  }
}

export async function startWorkspace(dataDir: string, apps: () => RegisteredApp[], readScreen?: ReadScreen,
  /** `cases`: false in a Relay that is itself part of a test, so that a test makes no tests. */
  { cases = true } = {}) {
  // Chats, memories, passes and page pictures: nobody else on this computer reads them.
  mkdirSync(dataDir, { recursive: true });
  ownerOnly([dataDir], 0o700);
  const settings = new ProviderSettingsStore(dataDir);
  const connection = providerConnection(dataDir);
  let configuration = settings.status();
  const { mode, model } = configuration;
  // The selected provider's saved settings, and for a live mode whether a key is configured.
  const providerStatus = async (mode?: ProviderMode): Promise<ProviderSettings> => {
    const saved = settings.status(mode);
    return saved.mode === "fixture" ? {...saved, hasKey: false} : {...saved, ...await connection.status(saved.mode)};
  };

  const store = new Store(resolve(dataDir, "relay.sqlite"), { cases });
  store.recover();
  const workspace = createWorkspace(
    store,
    apps,
    {
      mode,
      model: shownModel(mode, model),
    },
    {
      get: providerStatus, update: changeProvider,
      models: async (input, signal) => {
        settings.prepare({...input, model: settings.status(input.mode).model});
        return listProviderModels(input.mode, connection, signal);
      },
    },
    readScreen,
  );
  addBugReports(workspace.app, resolve(dataDir, "bug-reports"), store);
  addBrowserHistory(workspace.app, store);
  const tabSearch = tabSearchEngine(dataDir);
  addTabSearch(workspace.app, tabSearch);
  addHighlights(workspace.app, store);
  addDevices(workspace.app, store);
  workspace.app.route("/", store.memory.routes());
  addWrongAnswers(workspace.app, store);
  workspace.app.route("/", store.evaluation.routes(paidModels(connection)));
  workspace.app.route("/", store.releases.routes());
  addVpnSites(workspace.app, dataDir);
  addConversationPins(workspace.app, store);
  const stored = addStoredData(workspace.app, store, [
    conversationsData(store, () => void workspace.purgeTrash()), browserHistoryData(store), highlightsData(store), store.evaluation.stored(),
  ]);
  // A clean-up that fails must not stop the server or its start.
  const cleanStoredData = () => {
    try { stored(); }
    catch (error) { console.warn("Stored data clean-up failed.", error); }
  };
  cleanStoredData();
  const cleanTimer = setInterval(cleanStoredData, 60 * 60_000);
  cleanTimer.unref();

  async function startAgent({ mode, model, reasoningEffort }: ProviderUpdate) {
    const gateway = mode === "fixture" ? undefined : await startProviderGateway(mode, connection, (step, delivery) => store.steps.answered(stepNamed(step), delivery));
    try {
      const harness = await Harness.start({
        dataDir: resolve(dataDir, "harness"),
        mode, model, reasoningEffort,
        gateway: gateway && { url: gateway.url, token: gateway.token },
        apps,
        toolHandler: workspace.toolHandler,
        contextHandler: workspace.agentContext,
      });
      return {
        harness,
        async close() {
          try { await harness.close(); }
          finally { await gateway?.close(); }
        },
      };
    } catch (error) {
      await gateway?.close();
      throw error;
    }
  }

  // Once the agent has started with it. A switch that fails goes back to the release before it, which still has its name.
  const nowRuns = ({ mode, model, reasoningEffort = "default" }: ProviderUpdate) =>
    store.releases.use({ provider: mode, model: shownModel(mode, model), effort: reasoningEffort, prompt: agentPrompt }, store.memory.describe());

  let agent = await startAgent(configuration);
  nowRuns(configuration);
  workspace.setHarness(agent.harness);
  await workspace.purgeTrash();
  const trashTimer = setInterval(() => void workspace.purgeTrash(), 60_000);
  trashTimer.unref();

  const caseTimer = setInterval(() => { if (workspace.idle()) store.evaluation.prepare(); }, 2000);
  caseTimer.unref();

  async function changeProvider(input: ProviderUpdate) {
    const next = settings.prepare(input);
    const previous = configuration;
    await agent.close();
    try {
      const replacement = await startAgent(next);
      try {
        settings.save(next);
      } catch (error) {
        await replacement.close();
        throw error;
      }
      agent = replacement;
      configuration = next;
    } catch {
      try {
        agent = await startAgent(previous);
        workspace.setHarness(agent.harness);
      } catch {
        throw new Error(
          "The agent could not restart. Settings were not saved; restart Relay to retry.",
        );
      }
      throw new Error(
        "Provider settings could not be applied. Previous settings are still active.",
      );
    }
    nowRuns(configuration);
    workspace.setHarness(agent.harness);
    return providerStatus();
  }

  return {
    ...workspace,
    async close() {
      clearInterval(trashTimer);
      clearInterval(cleanTimer);
      clearInterval(caseTimer);
      await workspace.close();
      await agent.close();
      await tabSearch.close();
      store.close();
    },
  };
}
