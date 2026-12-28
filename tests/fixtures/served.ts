import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "@hono/node-server";
import type { ComparisonView } from "../../server/evaluation/index.ts";
import { checkout } from "./builds.ts";
import type { open } from "./invented-cases.ts";

type Relay = ReturnType<typeof open>;

/** Allows what a command that runs waits for, as the user does in Relay. Ends with the command when it asks for nothing. */
export async function allow(request: (method: string, route: string, body?: object) => Promise<any>, done: Promise<unknown>, maxUsd = 1) {
  let over = false;
  void done.then(() => { over = true; });
  while (!over) {
    const [newest] = await request("GET", "/api/comparisons");
    if (newest?.permission?.state === "waiting") return request("POST", `/api/comparisons/${newest.id}/allow`, { provider: newest.sides.find(({ provider }: ComparisonView["sides"][number]) => provider).provider, cases: newest.permission.cases, maxUsd });
    await delay(50);
  }
}

/** Serves an invented Relay on a port of its own, and gives what runs the command on it. */
export async function served(t: TestContext, db: Relay, env: Record<string, string> = {}) {
  const asked: string[] = [], server = serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => {
    const { pathname, search } = new URL(request.url);
    asked.push(`${request.method} ${pathname}`);
    return request.method === "GET" && pathname.startsWith("/api/releases/") ? db.store.releases.routes().fetch(request) : db.fetch(new Request(`http://relay${pathname}${search}`, request));
  } });
  if (!server.listening) await once(server, "listening");
  // A killed command leaves its copies of the sources, which hold nothing private.
  const temporary = mkdtempSync(join(tmpdir(), "relay-private-test-"));
  t.after(() => { server.close(); rmSync(temporary, { recursive: true, force: true }); });
  const start = (...args: string[]) => {
    const child = spawn(process.execPath, ["--import", "tsx", join(checkout, "tools/memory-eval.ts"), ...args], { cwd: checkout, env: { ...process.env, PORT: String((server.address() as AddressInfo).port), TMPDIR: temporary, ...env } });
    let shown = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => { shown += text; });
    return { child, done: once(child, "close").then(([code]) => ({ code: code as number | null, shown })) };
  };
  /** Runs the command with a real model, which the user allows. */
  const allowed = async (maxUsd: number, ...args: string[]) => {
    const { done } = start(...args);
    await allow(db.request, done, maxUsd);
    return done;
  };
  return { asked, temporary, allowed, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, start, run: (...args: string[]) => start(...args).done, comparison: (shown: string) => db.request("GET", `/api/comparisons/${/omparison ([0-9a-f-]{36})/.exec(shown)![1]}`) as Promise<ComparisonView> };
}
