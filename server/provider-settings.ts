import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HTTPException } from "hono/http-exception";
import type { ProviderMode, ProviderUpdate } from "../shared/types.ts";
import { defaultModels, isProviderMode, liveProviders, providerNames, effortChoices, supportsReasoningEffort } from "../shared/provider.ts";
import { ownerOnly } from "./owner-only.ts";

const alternatives = new Intl.ListFormat("en-GB", { type: "disjunction" });

type Connection = Omit<ProviderUpdate, "mode">;

// Mode, model and thinking effort per provider, in provider.json. It holds no
// keys. Only the backend connection reads credentials.
export class ProviderSettingsStore {
  private file: string;
  private mode: ProviderMode;
  private connections: Partial<Record<ProviderMode, Connection>> = {};
  private env: NodeJS.ProcessEnv;

  constructor(dataDir: string, env: NodeJS.ProcessEnv = process.env) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "provider.json");
    this.env = env;
    const mode = env.RELAY_PROVIDER || "fixture";
    if (!isProviderMode(mode))
      throw new Error(`RELAY_PROVIDER must be ${alternatives.format(Object.keys(providerNames))}.`);
    this.mode = mode;
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8"));
      this.mode = saved.mode;
      this.connections = saved.connections ?? {};
      // Files saved before key-gate hold provider keys: drop them at once.
      const legacy = Object.values(this.connections) as Array<Connection & {apiKey?: unknown}>;
      if (legacy.some(connection => connection && "apiKey" in connection)) {
        for (const connection of legacy) delete connection?.apiKey;
        this.write(this.mode, this.connections);
      }
      ownerOnly([this.file], 0o600);
    }
  }

  private defaultModel(mode: ProviderMode): string {
    return this.env[(mode === "fixture" ? "DEEPSEEK" : liveProviders[mode].envPrefix) + "_MODEL"] || defaultModels[mode];
  }

  private connection(mode: ProviderMode): Connection {
    return this.connections[mode] ?? { model: this.defaultModel(mode) };
  }

  private write(mode: ProviderMode, connections: Partial<Record<ProviderMode, Connection>>) {
    const temporary = this.file + ".tmp";
    writeFileSync(temporary, JSON.stringify({mode, connections}) + "\n", {mode: 0o600});
    ownerOnly([temporary], 0o600);
    renameSync(temporary, this.file);
  }

  /** The saved settings of [mode], by default the selected provider. */
  status(mode: ProviderMode = this.mode): ProviderUpdate {
    const connection = this.connection(mode);
    return {
      mode, model: connection.model,
      ...(connection.reasoningEffort ? {reasoningEffort: connection.reasoningEffort} : {}),
    };
  }

  prepare(input: ProviderUpdate): ProviderUpdate {
    if (!input || !isProviderMode(input.mode))
      throw new HTTPException(400, {message: `Choose ${alternatives.format([
        ...Object.values(liveProviders).map(provider => provider.name).sort(), "scripted demo",
      ])}.`});
    // Relay 0.0.27 clients still send a typed key. Remove this check once no
    // such client is in use.
    if ((input as {apiKey?: unknown}).apiKey !== undefined)
      throw new HTTPException(400, {message: "Configure credentials on the Relay server, then clear the key field."});
    if (typeof input.model !== "string" || !input.model.trim())
      throw new HTTPException(400, {message: "Enter a model name."});
    const choices = effortChoices(input.mode, input.model);
    const effortSupported = supportsReasoningEffort(input.mode, input.model);
    if (input.reasoningEffort && input.reasoningEffort !== "default" && !effortSupported) {
      const models = Object.values(liveProviders).flatMap(provider => provider.effortModels);
      throw new HTTPException(400, {message: `Thinking effort is supported for ${new Intl.ListFormat("en-GB").format(models)}.`});
    }
    if (input.reasoningEffort !== undefined && !choices.includes(input.reasoningEffort))
      throw new HTTPException(400, {message: "Choose a supported thinking effort."});
    const previous = this.connections[input.mode] ?? (input.mode === "fixture" ? this.connection(this.mode) : undefined);
    const reasoningEffort = input.reasoningEffort ?? (effortSupported && previous?.reasoningEffort && choices.includes(previous.reasoningEffort) ? previous.reasoningEffort : undefined);
    return {
      mode: input.mode, model: input.model.trim(),
      ...(reasoningEffort ? {reasoningEffort} : {}),
    };
  }

  save(settings: ProviderUpdate) {
    const {mode, ...connection} = settings;
    const connections = {...this.connections, [mode]: connection};
    this.write(mode, connections);
    this.connections = connections;
    this.mode = mode;
  }
}
