import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { serve } from "@hono/node-server";
import { type ChatRun, openStudy, type Study, type StudyModels, type StudyRun } from "../../server/evaluation/index.ts";
import { paidModels } from "../../server/provider-budget.ts";
import type { ProviderConnection } from "../../server/provider-connection.ts";
import { offeredBy, takeEvidence } from "../../tools/memory-eval/app-source.ts";
import { planAnswers } from "../../tools/memory-eval/answers.ts";
import { planChats } from "../../tools/memory-eval/chats.ts";
import { handbook, handbookStudy } from "./memory-eval/handbook.ts";

/** The example study in a private folder, with its invented app on a port of its own. `state.answer` can stand in for the app. */
export async function inventedStudy(t: TestContext) {
  const { app, editions } = handbook(), folder = mkdtempSync(join(tmpdir(), "relay-study-"));
  const state: { answer: (request: Request) => Response | Promise<Response> } = { answer: (request) => app.fetch(request) };
  const server = serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => state.answer(request) });
  if (!server.listening) await once(server, "listening");
  t.after(() => { server.close(); rmSync(folder, { recursive: true, force: true }); });
  cpSync(handbookStudy, folder, { recursive: true });
  chmodSync(folder, 0o700);
  const file = join(folder, "study.json");
  /** Changes study.json as whoever drafts it does. */
  const edit = (change: (study: any) => void) => {
    const study = JSON.parse(readFileSync(file, "utf8"));
    change(study);
    writeFileSync(file, JSON.stringify(study));
  };
  edit(({ source }) => { source.app.serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
  return { folder, editions, state, fetch: app.fetch, edit, close: () => { server.close(); } };
}

export function confirmAll(study: Study) {
  for (const [id, { stamp }] of study.draft().reviews) study.review(id, stamp, "confirmed");
}

/** The example study with its evidence captured. A test may change `code`, which stands in for the checkout. */
export async function capturedStudy(t: TestContext, change: (study: any) => void = () => {}) {
  const invented = await inventedStudy(t), code = { trees: "made up", uncommitted: false };
  invented.edit(change);
  const reopen = () => openStudy(invented.folder, () => code), study = reopen();
  confirmAll(study);
  const { app, taken } = await takeEvidence(study.freeze(study.draft().fingerprint));
  study.keep(app, taken);
  return { ...invented, code, study, reopen };
}

/** The real models by name and price, at a made-up provider. */
export const paidAt = (connection: ProviderConnection): StudyModels => ({ paid: paidModels(connection), free: {} });
/** A run of the example, whose seven questions two models share. */
export const planned = (study: Study, models: StudyModels, wanted = ["deepseek-flash=5", "claude-sonnet-5-6=2"]) => planAnswers(study, wanted, models);
/** A run of the example's seven chat checks on each side, which knows what the app offers now. */
export async function plannedChats(study: Study, models: StudyModels, wanted: string[]) {
  const offered = await offeredBy(study.frozen()!.source), run = planChats(study, wanted, offered, models);
  run.offers(offered);
  return run;
}
export const allow = (run: StudyRun | ChatRun, models: StudyModels, maxUsd: number) => run.allow(models, { stamp: run.asking(models).stamp, maxUsd });

/** Asks for one place as Relay's agent does, but without starting it. `more` goes into the request. */
export async function askFor(run: StudyRun, models: StudyModels, id: string, more: object = {}) {
  const place = run.plan.places.find((one) => one.id === id)!, { prompt, pictures } = run.given(place), { provider } = run.plan.models[place.model], shown = pictures.map((picture) => picture.toString("base64"));
  const [path, headers, body] = {
    deepseek: () => ["/v1/chat/completions", {}, { model: place.model, stream: true, max_tokens: 64_000, messages: [{ role: "user", content: shown.length ? [{ type: "text", text: prompt }, ...shown.map((data) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } }))] : prompt }] }] as const,
    anthropic: () => ["/v1/messages?beta=true", { "anthropic-version": "2023-06-01" }, { model: place.model, stream: true, max_tokens: 8192,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }, ...shown.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } }))] }] }] as const,
    openai: () => ["/v1/responses", {}, { model: place.model, stream: true, store: false,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: prompt }, ...shown.map((data) => ({ type: "input_image", image_url: `data:image/png;base64,${data}` }))] }] }] as const,
  }[provider]();
  return run.connect(models, id).send(provider, path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: new TextEncoder().encode(JSON.stringify({ ...body, ...more })), signal: AbortSignal.timeout(5000) });
}

/** Asks once for a chat, on the way that all its requests go, as Relay's agent does at Claude. `more` goes into the request. */
export const askInChat = (way: ReturnType<ChatRun["connect"]>, model: string, text: string, more: object = {}) => way.send("anthropic", "/v1/messages?beta=true", {
  method: "POST", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(5000),
  body: new TextEncoder().encode(JSON.stringify({ model, stream: true, max_tokens: 8192, messages: [{ role: "user", content: [{ type: "text", text }] }], ...more })),
});
