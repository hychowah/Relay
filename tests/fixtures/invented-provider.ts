import { paidModels } from "../../server/provider-budget.ts";
import type { ProviderConnection } from "../../server/provider-connection.ts";
import { type Script, scripted } from "../../tools/memory-eval/models.ts";

/** A made-up provider in place of the real ones, whose every answer uses 1,000 tokens in and 100 out: $0.00021 for DeepSeek, or double in its peak hours. `sent`: the body of each request that reached it. */
export function inventedProvider(script: Script, meets: (body: string) => Response | undefined | Promise<Response | undefined> = () => undefined) {
  const sent: string[] = [], model = scripted(script);
  const connection: ProviderConnection = { ...model, async send(mode, path, request) {
    const body = Buffer.from(request.body!).toString();
    sent.push(body);
    const instead = await meets(body);
    if (instead) return instead;
    const usage = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } })}\n\n`, answer = await model.send(mode, path, request);
    return new Response(usage + await answer.text(), { headers: answer.headers });
  } };
  return { sent, connection, models: paidModels(connection) };
}
/** One request as a side's agent sends it. */
export const request = (text: string, model = "deepseek-flash") => ({ path: "/v1/chat/completions", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content: text }] }) });
