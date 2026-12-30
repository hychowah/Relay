// Only the backend connection supplies the credential for this auth header.
export const liveProviders = {
  deepseek: {
    name: "DeepSeek", defaultModel: "deepseek-flash",
    effortModels: ["deepseek-flash", "deepseek-v4-pro"],
    // `deepseek-v4-pro` takes none: https://api-docs.deepseek.com/quick_start/pricing/, looked up on 2026-12-30.
    imageModels: ["deepseek-flash"],
    // The thinking counts too, and at 8,192 it could leave no room for an answer. At most 393,216:
    // https://api-docs.deepseek.com/api/create-chat-completion, looked up on 2026-12-30.
    limit: { context: 1048576, output: 64000 },
    envPrefix: "DEEPSEEK", package: "@opencode/ai/providers/deepseek",
    basePath: "/v1",
    auth: { header: "authorization", prefix: "Bearer " },
    models: { headers: undefined, paginated: false },
  },
  anthropic: {
    name: "Claude", defaultModel: "claude-sonnet-5-5",
    effortModels: [] as string[],
    limit: { context: 200000, output: 8192 },
    envPrefix: "ANTHROPIC", package: "@opencode/ai/providers/anthropic",
    basePath: "/v1",
    auth: { header: "x-api-key", prefix: "" },
    models: { headers: { "anthropic-version": "2023-06-01" }, paginated: true },
  },
  openai: {
    name: "OpenAI", defaultModel: "gpt-6.2-sol",
    effortModels: ["gpt-6.1-terra"],
    limit: { context: 200000, output: 8192 },
    envPrefix: "OPENAI", package: "@opencode/ai/providers/openai",
    basePath: "/v1",
    auth: { header: "authorization", prefix: "Bearer " },
    models: { headers: undefined, paginated: false },
  },
};

const providers = { fixture: { name: "Demo", defaultModel: "deepseek-flash" }, ...liveProviders };
export type ProviderMode = keyof typeof providers;
export const providerNames = Object.fromEntries(Object.entries(providers).map(([mode, provider]) => [mode, provider.name])) as Record<ProviderMode, string>;
export const defaultModels = Object.fromEntries(Object.entries(providers).map(([mode, provider]) => [mode, provider.defaultModel])) as Record<ProviderMode, string>;

export const knownEfforts = ["default", "none", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = typeof knownEfforts[number];

export const effortLabels: Record<ReasoningEffort, string> = {
  default: "Provider default", none: "Off", low: "Low", medium: "Medium",
  high: "High", xhigh: "Extra high", max: "Max",
};

export function effortChoices(mode: ProviderMode, model: string): readonly ReasoningEffort[] {
  if (!supportsReasoningEffort(mode, model)) return ["default"];
  return mode === "openai" ? knownEfforts : ["default", "none", "low", "high", "max"];
}

/** The model as Relay's records and screens name it. */
export const shownModel = (mode: ProviderMode, model: string) => mode === "fixture" ? "Scripted local fixture" : model;

/** The effort a question gets: the one chosen for its chat, else the saved one, where the model has it. */
export function effortFor(mode: ProviderMode, model: string, chosen: ReasoningEffort | null | undefined, saved: ReasoningEffort | undefined): ReasoningEffort {
  const choices = effortChoices(mode, model);
  return [chosen, saved].find((effort) => effort && choices.includes(effort)) ?? "default";
}

// A provider's list can include models that cannot chat (OpenAI lists embedding and
// speech models), so an unlisted choice falls back to the default, never the first entry.
export function pickListedModel(mode: ProviderMode, current: string, models: {id: string}[]): string {
  return [current, defaultModels[mode]].find(id => models.some(model => model.id === id)) ?? "";
}

/** Whether the model takes pictures. Claude's and OpenAI's chat models all count as taking them. */
export function supportsImageInput(mode: ProviderMode, model: string): boolean {
  return mode === "deepseek" ? liveProviders.deepseek.imageModels.includes(model.trim()) : mode !== "fixture";
}

export function supportsReasoningEffort(mode: ProviderMode, model: string): boolean {
  // The fixture exercises the DeepSeek effort wire format with any model name.
  return mode === "fixture" || liveProviders[mode].effortModels.includes(model.trim());
}

export function isProviderMode(value: unknown): value is ProviderMode {
  return typeof value === "string" && Object.hasOwn(providers, value);
}
