import { HTTPException } from "hono/http-exception";
import type { ProviderMode, ProviderModel } from "../shared/types.ts";
import { defaultModels, liveProviders, providerNames } from "../shared/provider.ts";
import { type ProviderConnection, refusal } from "./provider-connection.ts";

// Discovery returns the provider's model IDs and labels, never a hard-coded list
// presented as account access. Discovery uses the same connection as chat.
export async function listProviderModels(mode: ProviderMode, connection: ProviderConnection, signal?: AbortSignal): Promise<ProviderModel[]> {
  if (mode === "fixture") return [{id: defaultModels.fixture, name: "Scripted demo"}];
  const provider = liveProviders[mode];
  const query = new URLSearchParams();
  if (provider.models.paginated) query.set("limit", "100");
  const models = new Map<string, ProviderModel>();
  const cursors = new Set<string>();
  try {
    while (true) {
      const timeout = AbortSignal.timeout(15000);
      const response = await connection.send(mode, `${provider.basePath}/models${query.size ? "?" + query : ""}`, {
        method: "GET", headers: provider.models.headers,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const refused = await refusal(response);
      if (refused) throw new HTTPException(refused.retry ? 502 : 403, {message: refused.reason});
      if (!response.ok) throw new HTTPException(response.status === 401 || response.status === 403 ? 400 : 502, {
        message: response.status === 401 || response.status === 403
          ? `${providerNames[mode]} did not accept the configured API key.`
          : `${providerNames[mode]} could not list models (${response.status}).`,
      });
      const result = await response.json();
      if (!Array.isArray(result.data)) throw new Error("Invalid model list");
      for (const row of result.data) {
        if (!row || typeof row.id !== "string" || !row.id.trim()) throw new Error("Invalid model ID");
        if (row.lifecycle === "retired") continue;
        const name = row.display_name || row.name;
        models.set(row.id, {id: row.id, name: typeof name === "string" && name.trim() ? name : row.id});
      }
      if (!provider.models.paginated || !result.has_more) break;
      if (typeof result.last_id !== "string" || !result.last_id || cursors.has(result.last_id)) throw new Error("Invalid model cursor");
      cursors.add(result.last_id);
      query.set("after_id", result.last_id);
    }
    return [...models.values()];
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(502, {message: `Could not load ${providerNames[mode]} models. Check the connection and try again.`});
  }
}
