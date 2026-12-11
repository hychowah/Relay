// Public provider metadata. key-gate holds the providers' keys and origins;
// `basePath` is the API path an adapter sends under, and `auth` is where the
// provider takes its key, so where Relay puts its key-gate pass.
export const liveProviders = {
  deepseek: {
    name: "DeepSeek", defaultModel: "deepseek-flash",
    effortModels: ["deepseek-flash", "deepseek-v4-pro"],
    limit: { context: 1048576, output: 8192 },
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
    effortModels: [] as string[],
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

export const reasoningEfforts = ["default", "none", "low", "high", "max"] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];

// A provider's list can include models that cannot chat (OpenAI lists embedding and
// speech models), so an unlisted choice falls back to the default, never the first entry.
export function pickListedModel(mode: ProviderMode, current: string, models: {id: string}[]): string {
  return [current, defaultModels[mode]].find(id => models.some(model => model.id === id)) ?? "";
}

export function supportsImageInput(mode: ProviderMode): boolean {
  return mode === "anthropic" || mode === "openai";
}

export function supportsReasoningEffort(mode: ProviderMode, model: string): boolean {
  // The fixture exercises the DeepSeek effort wire format with any model name.
  return mode === "fixture" || liveProviders[mode].effortModels.includes(model.trim());
}

export function isProviderMode(value: unknown): value is ProviderMode {
  return typeof value === "string" && Object.hasOwn(providers, value);
}
