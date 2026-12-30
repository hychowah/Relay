import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWorkspace } from "../server/app.ts";
import { addBugReports } from "../server/bug-reports.ts";
import { Store } from "../server/store.ts";

test("bug reports save the recording with the server's conversation and without API keys, then list and open", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-bug-reports-"));
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  addBugReports(workspace.app, dir, store);
  const conversation = store.createConversation("Desk question", "session-1", null);
  const post = (body: unknown) => workspace.app.request("/api/bug-reports", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    const local = "http://relay.localhost:9766/private-link?token=1#part";
    const response = await post({
      description: "Stop did nothing",
      conversationId: conversation.id,
      screenshot: Buffer.from("png bytes").toString("base64"),
      pictures: { 3: Buffer.from("jpeg bytes").toString("base64") },
      events: [
        { type: "action", name: "open in new tab", url: "http://127.0.0.1:9766/private-link", openedBy: local },
        { type: "page", url: local, page: { address: local, waitingFor: [`img ${local}`, "img https://public.example/a"] } },
        { type: "request", method: "POST", path: "/api/settings/provider", body: { mode: "deepseek", apiKey: "sk-private" } },
        { type: "picture", picture: 3, tab: "Desk" },
      ],
    });
    assert.equal(response.status, 201);
    const { id, file } = await response.json() as { id: string; file: string };
    assert.equal(file, `bug-reports/${id}.json`);
    assert.deepEqual((await readdir(dir)).sort(), [`${id}-3.jpg`, `${id}.json`, `${id}.png`]);
    const text = await readFile(join(dir, `${id}.json`), "utf8");
    assert.doesNotMatch(text, /sk-private|private-link|token=1|#part/);
    const report = JSON.parse(text);
    assert.equal(report.description, "Stop did nothing");
    assert.equal(report.events[0].url, "http://127.0.0.1:9766/[redacted]");
    assert.deepEqual(report.events[1].page.waitingFor, ["img http://relay.localhost:9766/[redacted]", "img https://public.example/a"]);
    assert.equal(report.events[2].body.apiKey, "[redacted]");
    assert.equal(report.screenshot, `${id}.png`);
    assert.equal(report.serverConversation.conversation.title, "Desk question");
    assert.equal(await readFile(join(dir, `${id}.png`), "utf8"), "png bytes");
    assert.equal(report.pictures, undefined);
    assert.deepEqual(report.events[3], { type: "picture", picture: 3, tab: "Desk", file: `${id}-3.jpg` });
    const jpeg = await workspace.app.request(`/api/bug-reports/${id}/pictures/3`);
    assert.equal(jpeg.headers.get("content-type"), "image/jpeg");
    assert.equal(await jpeg.text(), "jpeg bytes");
    assert.equal((await workspace.app.request(`/api/bug-reports/${id}/pictures/4`)).status, 404);

    assert.equal((await post({ events: [] })).status, 400);
    assert.equal((await post({ description: "x", category: "idea", events: [] })).status, 400);

    const list = await (await workspace.app.request("/api/bug-reports")).json();
    assert.deepEqual(list, [{ id, savedAt: report.savedAt, description: "Stop did nothing", category: "bug", status: "open", events: 4, screenshot: true }]);
    const saved = await workspace.app.request(`/api/bug-reports/${id}`);
    assert.equal((await saved.json()).events[2].body.apiKey, "[redacted]");
    const picture = await workspace.app.request(`/api/bug-reports/${id}/screenshot`);
    assert.equal(picture.headers.get("content-type"), "image/png");
    assert.equal(await picture.text(), "png bytes");
    assert.equal((await workspace.app.request("/api/bug-reports/..%2Frelay")).status, 404);

    const change = (body: unknown) => workspace.app.request(`/api/bug-reports/${id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const attempt = { appId: "helper", requestId: "one", outcome: "unknown" };
    const intent = { viewId: "work", state: { id: "entry" } };
    assert.equal((await change({ attempt })).status, 200);
    assert.equal((await change({ attempt: { ...attempt, outcome: "started", intent } })).status, 200);
    assert.equal((await change({ attempt })).status, 409);
    assert.equal((await change({ attempt: { ...attempt, requestId: "two", outcome: "failed" } })).status, 200);
    const linked = await (await workspace.app.request(`/api/bug-reports/${id}`)).json();
    assert.equal(linked.status, "open");
    assert.deepEqual(linked.attempts[0].intent, intent);
    assert.equal(linked.attempts[1].outcome, "failed");
    assert.equal((await change({ status: "fixed" })).status, 400);
    assert.equal((await change({ category: "idea" })).status, 400);
    assert.equal((await change({ status: "solved" })).status, 200);
    assert.equal((await change({ category: "request" })).status, 200);
    const [solved] = await (await workspace.app.request("/api/bug-reports")).json();
    assert.equal(solved.status, "solved");
    assert.equal(solved.category, "request");
    const kept = JSON.parse(await readFile(join(dir, `${id}.json`), "utf8"));
    assert.equal(kept.events.length, 4);

    assert.equal((await workspace.app.request(`/api/bug-reports/${id}`, { method: "DELETE" })).status, 204);
    assert.deepEqual(await readdir(dir), []);
    assert.equal((await workspace.app.request(`/api/bug-reports/${id}`, { method: "DELETE" })).status, 404);

    assert.equal((await post({ description: "Show tab sizes", category: "request", events: [] })).status, 201);
    const [request] = await (await workspace.app.request("/api/bug-reports")).json();
    assert.equal(request.category, "request");

    // Reports saved before categories existed are listed as bugs.
    const old = JSON.parse(await readFile(join(dir, `${request.id}.json`), "utf8"));
    delete old.category;
    await writeFile(join(dir, `${request.id}.json`), JSON.stringify(old));
    const [listed] = await (await workspace.app.request("/api/bug-reports")).json();
    assert.equal(listed.category, "bug");
  } finally {
    await workspace.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the steps of a session start are kept apart from the reports, by name only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-bug-reports-"));
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  addBugReports(workspace.app, join(dir, "bug-reports"), store);
  const send = (body: unknown) => workspace.app.request("/api/bug-reports/starts", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const kept = async () => (await readFile(join(dir, "bug-reports", "starts.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  try {
    assert.equal((await send({ notes: [{ step: "form shown", dialog: "one" }, { step: "start pressed", requestId: "r".repeat(5000) }] })).status, 204);
    assert.equal((await send({ notes: [{ step: "error", description: "private", outcome: { text: "private" } }] })).status, 204);
    assert.deepEqual(await kept(), [
      { dialog: "one", step: "form shown" },
      { step: "start pressed", requestId: "r".repeat(200) },
      { step: "error" },
    ]);
    assert.equal((await send({})).status, 400);
    assert.deepEqual(await (await workspace.app.request("/api/bug-reports")).json(), []);
  } finally {
    await workspace.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
