import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { serve } from "@hono/node-server";
import type { Study } from "../../server/evaluation/index.ts";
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
