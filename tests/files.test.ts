import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createWorkspace, type AgentHarness } from "../server/app.ts";
import { createFiles } from "../server/files.ts";
import { pdfText } from "../server/pdf-text.ts";
import { Store } from "../server/store.ts";

/** A PDF with one line of Helvetica text per page, at [size] points. */
function pdf(pages: string[], size = 12) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pages.forEach((line, i) => {
    const stream = `BT /F1 ${size} Tf 1 720 Td (${line}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  return out + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

// "zebra" appears only where the agent must not look.
const long = "Ünïcødé line with € and 日本語 text.\n".repeat(1500);
function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), "relay-files-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const shared = join(base, "shared");
  const write = (path: string, content: string | Buffer) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  };
  write(join(shared, "notes.md"), "# Notes\nThe quarterly budget review is on Friday.\n");
  write(join(shared, "long.txt"), long);
  write(join(shared, "data", "report.csv"), "item,cost\nlamp,40\n");
  write(join(shared, "sub", "deep", "plan.txt"), "Plan for the move.\n");
  write(join(shared, "paper.pdf"), pdf(["Photosynthesis in leaves", "Second page about chlorophyll"]));
  // One search reads every PDF in one worker, past a damaged one.
  write(join(shared, "a-broken.pdf"), "%PDF-1.4 junk");
  write(join(shared, "memo.pdf"), pdf(["Walrus notes on leaves"]));
  write(join(shared, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  write(join(shared, ".env"), "TOKEN=zebra\n");
  write(join(shared, ".git", "config"), "zebra\n");
  write(join(shared, "old-relay", "relay.sqlite"), "");
  write(join(shared, "old-relay", "chat.txt"), "zebra\n");
  write(join(base, "outside", "secret.txt"), "zebra\n");
  symlinkSync(join(base, "outside"), join(shared, "escape"));
  symlinkSync(join(shared, "data"), join(shared, "linked-data"));
  // The service's own data directory, inside the shared folder.
  const dataDir = join(shared, "relay-data");
  write(join(dataDir, "provider.json"), "{\"zebra\":true}\n");
  const files = createFiles(dataDir);
  // The real workspace, whose own checks (such as JSON-only POST) run first.
  const store = new Store(":memory:");
  const notes = { id: "notes", name: "Notes", description: "Synthetic app", integration: {} };
  const workspace = createWorkspace(store, () => [files.app, notes], { mode: "fixture", model: "fixture" });
  let sessions = 0;
  const harness: AgentHarness = {
    complete: async () => "",
    async createSession() { return `session-${++sessions}`; },
    async deleteSession() {},
    async prompt() {},
    async inspect() { return { messages: [], status: "running" }; },
    async interrupt() {},
  };
  workspace.setHarness(harness);
  t.after(async () => { await workspace.close(); store.close(); });
  files.addRoutes(workspace.app);
  const request = (method: string, path: string, body?: unknown, host = "relay.test:3250", headers: Record<string, string> = {}) =>
    workspace.app.request(`http://${host}${path}`, {
      method, headers: { "Content-Type": "application/json", Host: host, ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const call = async (operation: string, args: Record<string, unknown>) =>
    (await files.app.integration.call!(operation, args, {})).data as Record<string, any>;
  const failure = (operation: string, args: Record<string, unknown>) =>
    call(operation, args).then(() => assert.fail("expected a refusal"), (error: Error) => error.message);
  return { base, shared, dataDir, files, workspace, request, call, failure };
}

test("shared folders are added as existing absolute folders, kept on disk, removed, and changed only from Relay's own page", async (t) => {
  const f = fixture(t);
  for (const path of ["shared", join(f.base, "missing"), join(f.shared, "notes.md"), f.dataDir, join(f.shared, "old-relay")])
    assert.equal((await f.request("POST", "/api/settings/folders", { path })).status, 400, path);
  assert.equal((await f.request("POST", "/api/settings/folders", { path: f.shared + "/" })).status, 200);
  // The same folder by another path is kept once.
  symlinkSync(f.shared, join(f.base, "shared-link"));
  assert.equal((await f.request("POST", "/api/settings/folders", { path: join(f.base, "shared-link") })).status, 200);
  assert.deepEqual(await (await f.request("GET", "/api/settings/folders")).json(), { folders: [f.shared] });
  assert.deepEqual(await createFiles(f.dataDir).app.integration.call!("files.list", {}, {}), { data: { folders: [f.shared] } });
  const removed = await f.request("DELETE", `/api/settings/folders?path=${encodeURIComponent(f.shared)}`);
  assert.deepEqual(await removed.json(), { folders: [] });
  // Another site's page reaches Relay's real address with its own Origin; a
  // plain-text form post needs no preflight.
  const evil = { Origin: "https://evil.example" };
  assert.equal((await f.request("POST", "/api/settings/folders", { path: f.shared }, undefined, evil)).status, 403);
  assert.equal((await f.request("POST", "/api/settings/folders", { path: f.shared }, undefined, { ...evil, "Content-Type": "text/plain" })).status, 415);
  assert.equal((await f.request("DELETE", "/api/settings/folders?path=x", undefined, undefined, evil)).status, 403);
  assert.deepEqual(await (await f.request("GET", "/api/settings/folders")).json(), { folders: [] });
});

test("a damaged folders file shares nothing and is kept aside", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.dataDir, "folders.json"), "{");
  assert.deepEqual((await createFiles(f.dataDir).app.integration.call!("files.list", {}, {})).data,
    { folders: [], note: "No folders are shared. The user can add them in Workspace menu → Shared folders." });
  const aside = readdirSync(f.dataDir).filter((name) => name.startsWith("folders.json.damaged-"));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(f.dataDir, aside[0]), "utf8"), "{", "the user's list is not lost");
  assert.equal(existsSync(join(f.dataDir, "folders.json")), false);
});

test("listing, search and reading stay inside shared folders and skip hidden names and Relay's records", async (t) => {
  const f = fixture(t);
  await f.request("POST", "/api/settings/folders", { path: f.shared });

  const listed = await f.call("files.list", { path: f.shared });
  assert.deepEqual(listed.entries.map((entry: { name: string }) => entry.name),
    ["a-broken.pdf", "data", "image.png", "linked-data", "long.txt", "memo.pdf", "notes.md", "paper.pdf", "sub"]);
  assert.deepEqual(listed.entries.find((entry: { name: string }) => entry.name === "image.png"),
    { name: "image.png", path: join(f.shared, "image.png"), kind: "file", size: 8, readable: false });

  assert.deepEqual((await f.call("files.search", { query: "PLAN" })).matches, [{ path: join(f.shared, "sub", "deep", "plan.txt"), match: "name" }]);
  const budget = (await f.call("files.search", { query: "budget quarterly" })).matches;
  assert.equal(budget.length, 1);
  assert.equal(budget[0].path, join(f.shared, "notes.md"));
  assert.match(budget[0].snippet, /quarterly budget review/);
  assert.deepEqual((await f.call("files.search", { query: "chlorophyll" })).matches.map((match: { path: string }) => match.path),
    [join(f.shared, "paper.pdf")]);
  assert.deepEqual((await f.call("files.search", { query: "leaves" })).matches.map((match: { path: string; snippet: string }) =>
    [match.path, match.snippet]), [[join(f.shared, "memo.pdf"), "Walrus notes on leaves"], [join(f.shared, "paper.pdf"),
    "Photosynthesis in leaves Second page about chlorophyll"]]);
  // The [Page N] lines that files.read shows are not searched.
  assert.deepEqual((await f.call("files.search", { query: "page 1" })).matches, []);
  assert.deepEqual((await f.call("files.search", { query: "zebra" })).matches, []);

  assert.match((await f.call("files.read", { path: join(f.shared, "notes.md") })).text, /quarterly budget/);
  const paper = await f.call("files.read", { path: join(f.shared, "paper.pdf") });
  assert.equal(paper.pages, 2);
  assert.match(paper.text, /\[Page 1\]\nPhotosynthesis in leaves[\s\S]*\[Page 2\]\nSecond page about chlorophyll/);
  assert.equal((await f.call("files.read", { path: join(f.shared, "linked-data", "report.csv") })).text, "item,cost\nlamp,40\n");

  // Outside, escaping, hidden, Relay's records and missing paths all get one
  // answer, so a guessed path cannot be told apart from a missing one.
  const refusals = new Set<string>();
  for (const path of [join(f.shared, "..", "outside", "secret.txt"), join(f.shared, "escape", "secret.txt"), "/etc/hostname",
    join(f.shared, ".env"), join(f.shared, ".git", "config"), join(f.shared, ".missing"), join(f.shared, "missing.txt"),
    join(f.dataDir, "provider.json"), join(f.shared, "old-relay", "chat.txt"), join(f.shared, "old-relay")])
    refusals.add(await f.failure("files.read", { path }));
  assert.deepEqual([...refusals], ["This path does not exist in the shared folders."]);
  assert.match(await f.failure("files.read", { path: "notes.md" }), /absolute path/);
  assert.match(await f.failure("files.read", { path: join(f.shared, "image.png") }), /listed by name only/);
});

test("a shared file opens at its address as a PDF, a picture or plain text, under the agent's rules", async (t) => {
  const f = fixture(t);
  await f.request("POST", "/api/settings/folders", { path: f.shared });
  writeFileSync(join(f.shared, "page.html"), "<script>alert(1)</script>");
  writeFileSync(join(f.shared, "tool.js"), "alert(1)");
  writeFileSync(join(f.shared, "my notes.txt"), "spaced");
  writeFileSync(join(f.shared, "logo.svg"), "<svg onload=\"alert(1)\"/>");
  writeFileSync(join(f.shared, "archive.zip"), "PK");
  const open = (path: string, headers: Record<string, string> = {}) =>
    f.request("GET", "/files" + path.split("/").map(encodeURIComponent).join("/"), undefined, undefined, headers);

  for (const [name, type] of [["paper.pdf", "application/pdf"], ["image.png", "image/png"], ["notes.md", "text/plain; charset=utf-8"],
    ["page.html", "text/plain; charset=utf-8"], ["tool.js", "text/plain; charset=utf-8"], ["my notes.txt", "text/plain; charset=utf-8"]]) {
    const response = await open(join(f.shared, name));
    assert.equal(response.status, 200, name);
    assert.equal(response.headers.get("content-type"), type, name);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", name);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(join(f.shared, name)), name);
  }
  for (const path of [join(f.shared, "logo.svg"), join(f.shared, "archive.zip"), join(f.shared, "data")])
    assert.equal((await open(path)).status, 415, path);

  // Refused paths answer as missing ones do.
  for (const path of [join(f.shared, ".env"), join(f.shared, "escape", "secret.txt"), join(f.base, "outside", "secret.txt"),
    join(f.dataDir, "provider.json"), join(f.shared, "old-relay", "chat.txt"), join(f.shared, "missing.txt")]) {
    const response = await open(path);
    assert.deepEqual([response.status, await response.text()], [404, "This file is not in your shared folders."], path);
  }
  writeFileSync(join(f.shared, "empty.txt"), "");
  const empty = await open(join(f.shared, "empty.txt"));
  assert.deepEqual([empty.status, await empty.text()], [200, ""]);
  const head = await f.request("HEAD", "/files" + join(f.shared, "paper.pdf"));
  assert.deepEqual([head.status, head.headers.get("content-length"), await head.text()],
    [200, String(readFileSync(join(f.shared, "paper.pdf")).length), ""]);
  // Another site's page, or another port's, cannot embed or probe the user's files. A link on another port opens one.
  for (const [site, dest, status] of [["cross-site", "image", 403], ["cross-site", "document", 403],
    ["same-site", "image", 403], ["same-site", "iframe", 403], ["same-site", "empty", 403], ["same-site", undefined, 403],
    ["same-site", "document", 200], ["same-origin", "image", 200], ["none", "document", 200], [undefined, undefined, 200]] as const)
    assert.equal((await open(join(f.shared, "image.png"), { ...(site && { "Sec-Fetch-Site": site }),
      ...(dest && { "Sec-Fetch-Dest": dest }) })).status, status, `${site} ${dest}`);
});

test("a long text file reads in pages that join back without breaking characters", async (t) => {
  const f = fixture(t);
  await f.request("POST", "/api/settings/folders", { path: f.shared });
  let text = "", offset: number | undefined = 0, pages = 0;
  while (offset !== undefined) {
    const page = await f.call("files.read", { path: join(f.shared, "long.txt"), offset });
    text += page.text;
    offset = page.nextOffset;
    pages++;
  }
  assert.ok(pages > 2);
  assert.equal(text, long);
});

test("a search stops at 50 matches and says so", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 60; i++) writeFileSync(join(f.shared, `match-${i}.txt`), "");
  await f.request("POST", "/api/settings/folders", { path: f.shared });
  const result = await f.call("files.search", { query: "match" });
  assert.equal(result.matches.length, 50);
  assert.match(result.note, /Stopped at 50 matches; there may be more/);
});

test("a bot without the Files app cannot call it; normal chat can", async (t) => {
  const f = fixture(t);
  const { workspace } = f;
  await f.request("POST", "/api/settings/folders", { path: f.shared });
  const post = async (path: string, body: unknown) => (await workspace.app.request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  })).json();
  const bot = await post("/api/bots", { name: "Notes only", objective: "Notes", appIds: ["notes"] });
  const listing = { appId: "files", operation: "files.list", arguments: {} };
  for (const [botId, session] of [[bot.id, "session-1"], [undefined, "session-2"]]) {
    const conversation = await post("/api/conversations", { botId });
    await post(`/api/conversations/${conversation.id}/messages`, { text: "What is shared?", deviceId: "d", tabId: "t" });
    const result = await workspace.toolHandler(session, "app_call", listing) as { error?: string; data?: unknown };
    if (botId) assert.match(result.error!, /outside the bot's scope/);
    else assert.deepEqual(result, { data: { folders: [f.shared] } });
  }
  const config = await (await workspace.app.request("/api/config")).json();
  assert.equal(config.apps.find((app: { id: string }) => app.id === "files").hasView, false);
});

test("PDF text is parsed off the service's thread and ends at the deadline or on Stop", async (t) => {
  const f = fixture(t);
  const file = join(f.base, "large.pdf");
  writeFileSync(file, pdf(Array.from({ length: 6000 }, (_, i) => `Line ${i}`)));
  // The deadline is a mocked timer that the test lets pass only after the worker
  // has sent a page and a real 10 ms timer here has then run 20 times, however
  // long that takes. pdf.js on this thread would starve that timer.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let pages = 0, ticks = 0, finished = false;
  // Counts pages as the reader's worker sends them. A listener added to every
  // new worker would also hold open the one tsx's compiler leaves unreferenced.
  const emit = Worker.prototype.emit;
  t.mock.method(Worker.prototype, "emit", function (this: Worker, event: string | symbol, message: { text?: string }) {
    if (event === "message" && message.text !== undefined) pages++;
    return emit.call(this, event, message);
  });
  const tick = setInterval(() => { if (pages && ++ticks === 20) t.mock.timers.tick(1500); }, 10);
  t.after(() => clearInterval(tick));
  const reading = pdfText(file, Date.now() + 1500).finally(() => { finished = true; });
  assert.equal((await f.request("GET", "/api/settings/folders")).status, 200);
  assert.equal(finished, false, "the service answered while the PDF was parsed");
  const partial = await reading;
  assert.ok(ticks >= 20, `the service's timers ran only ${ticks} times while pages arrived`);
  assert.equal(partial.complete, false);
  assert.ok(partial.read > 0 && partial.read < 6000, `${partial.read} pages were read`);
  t.mock.timers.reset();
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(pdfText(file, Date.now() + 30_000, stop.signal), /cancelled/);
});

test("a PDF's text stops at 5 million characters, for reading and for search", async (t) => {
  const f = fixture(t);
  await f.request("POST", "/api/settings/folders", { path: f.shared });
  // Six pages of a million characters each, in type small enough to stay on the page.
  writeFileSync(join(f.shared, "huge.pdf"), pdf(Array.from({ length: 6 }, () => "a".repeat(1_000_000)), 0.001));
  const document = await pdfText(join(f.shared, "huge.pdf"), Date.now() + 30_000);
  assert.deepEqual([document.pages, document.read, document.complete, document.capped], [6, 5, false, true]);
  assert.ok(document.text.length < 5_000_100, `${document.text.length} characters were kept`);
  const read = await f.call("files.read", { path: join(f.shared, "huge.pdf") });
  assert.equal(read.note, "Only the first 5 million characters of this PDF's text were read, through page 5 of 6.");
  const found = await f.call("files.search", { query: "aaaa" });
  assert.deepEqual(found.matches.map((match: { path: string }) => match.path), [join(f.shared, "huge.pdf")]);
  assert.equal(found.note, "Only the first 5 million characters of text were searched in 1 large PDF.");
});
