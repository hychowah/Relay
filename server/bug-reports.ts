import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Store } from "./store.ts";

const maxReportCharacters = 20_000_000;
const secretName = /api.?key|secret|password|authorization/i;
// Only names this module writes; the check keeps requests inside the report folder.
const reportId = /^[0-9TZ-]+-[0-9a-f]{8}$/;
const statuses = ["open", "solved"];
// A report records a bug or asks for a new feature or a change to an existing one.
const categories = ["bug", "request"];

// What a note of a session start may hold; its request ID and outcome come from the app's page.
const startFields = ["at", "dialog", "appId", "step", "reportId", "requestId", "outcome", "error"];

const pictureFile = (id: string, number: number | string) => `${id}-${number}.jpg`;

// A local page can grant access by its path alone. Addresses occur in
// navigation events, load details, open tabs and the conversation snapshot.
function reportText(report: unknown) {
  return JSON.stringify(report, (_, value) => typeof value === "string"
    ? value.replace(/\b(https?:\/\/(?:127\.0\.0\.1|(?:relay\.)?localhost)(?::\d+)?)[/?#][^\s<>"']*/gi, "$1/[redacted]")
    : value, 2);
}

// Recordings include request bodies, such as provider settings with an API key.
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, secretName.test(key) && item ? "[redacted]" : redact(item)]));
}

/** Saves and serves development reports (bugs and requests): one JSON file each, plus an optional PNG of the
 * window and a small JPEG per picture event, `<id>-<number>.jpg`. The steps of each start of a session from a
 * report go to `starts.jsonl`, one a line, apart from the reports: a start can fail before its report is saved.
 * That file names reports and never quotes them, so deleting a report leaves it. */
export function addBugReports(app: Hono, dir: string, store: Store) {
  function reportFile(id: string, extension: "json" | "png") {
    const path = join(dir, `${id}.${extension}`);
    if (!reportId.test(id) || !existsSync(path)) throw new HTTPException(404, { message: "Bug report not found." });
    return path;
  }

  app.get("/api/bug-reports", (c) => {
    const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")) : [];
    return c.json(files.map((name) => {
      const report = JSON.parse(readFileSync(join(dir, name), "utf8"));
      return { id: report.id, savedAt: report.savedAt, description: report.description,
        category: report.category ?? "bug", status: report.status ?? "open", events: report.events.length, screenshot: Boolean(report.screenshot) };
    }).sort((a, b) => b.savedAt.localeCompare(a.savedAt)));
  });
  app.get("/api/bug-reports/:id", (c) =>
    c.body(readFileSync(reportFile(c.req.param("id"), "json"), "utf8"), 200, { "Content-Type": "application/json" }));
  app.get("/api/bug-reports/:id/screenshot", (c) =>
    c.body(readFileSync(reportFile(c.req.param("id"), "png")), 200, { "Content-Type": "image/png" }));
  app.get("/api/bug-reports/:id/pictures/:number{[0-9]+}", (c) => {
    reportFile(c.req.param("id"), "json");
    const path = join(dir, pictureFile(c.req.param("id"), c.req.param("number")));
    if (!existsSync(path)) throw new HTTPException(404, { message: "Picture not found." });
    return c.body(readFileSync(path), 200, { "Content-Type": "image/jpeg" });
  });
  app.patch("/api/bug-reports/:id", async (c) => {
    const path = reportFile(c.req.param("id"), "json");
    const { status, category, attempt } = await c.req.json();
    if (status === undefined && category === undefined && attempt === undefined)
      throw new HTTPException(400, { message: "Send a status, category or attempt." });
    if (status !== undefined && (typeof status !== "string" || !statuses.includes(status)))
      throw new HTTPException(400, { message: "Status must be open or solved." });
    if (category !== undefined && (typeof category !== "string" || !categories.includes(category)))
      throw new HTTPException(400, { message: "Category must be bug or request." });
    const report = JSON.parse(readFileSync(path, "utf8"));
    // Merge one attempt into the latest report. A lost reply leaves an unconfirmed attempt, never a retry.
    if (attempt !== undefined) {
      const { requestId, appId, outcome, intent } = attempt ?? {};
      if (typeof requestId !== "string" || !requestId || typeof appId !== "string" || !appId ||
        !["unknown", "started", "failed"].includes(outcome) ||
        (outcome === "started" && (typeof intent?.viewId !== "string" || JSON.stringify(intent).length > 4096)))
        throw new HTTPException(400, { message: "Invalid report attempt." });
      const attempts = report.attempts ??= [];
      const existing = attempts.find((item: { requestId: string }) => item.requestId === requestId);
      if (existing && (existing.appId !== appId || existing.outcome !== "unknown"))
        throw new HTTPException(409, { message: "This attempt was already recorded." });
      const entry = { requestId, appId, outcome, at: existing?.at ?? new Date().toISOString(),
        ...(outcome === "started" ? { intent: redact(intent) } : {}) };
      if (existing) Object.assign(existing, entry);
      else attempts.push(entry);
    }
    const changed = { ...report, ...(status === undefined ? {} : { status }), ...(category === undefined ? {} : { category }) };
    writeFileSync(path, `${reportText(changed)}\n`, { mode: 0o600 });
    return c.json({ id: report.id, status: changed.status ?? "open", category: changed.category ?? "bug" });
  });
  app.delete("/api/bug-reports/:id", (c) => {
    const path = reportFile(c.req.param("id"), "json");
    rmSync(path);
    rmSync(join(dir, `${c.req.param("id")}.png`), { force: true });
    for (const name of readdirSync(dir)) if (name.startsWith(`${c.req.param("id")}-`)) rmSync(join(dir, name));
    return c.body(null, 204);
  });

  app.post("/api/bug-reports/starts", async (c) => {
    const { notes } = await c.req.json();
    if (!Array.isArray(notes)) throw new HTTPException(400, { message: "Send the notes." });
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "starts.jsonl"), notes.map((note) => `${JSON.stringify(Object.fromEntries(
      startFields.filter((field) => typeof note?.[field] === "string").map((field) => [field, note[field].slice(0, 200)]),
    ))}\n`).join(""), { mode: 0o600 });
    return c.body(null, 204);
  });
  app.post("/api/bug-reports", async (c) => {
    const text = await c.req.text();
    if (text.length > maxReportCharacters)
      throw new HTTPException(413, { message: "The recording is too large to save." });
    const { screenshot, pictures, ...body } = JSON.parse(text) as Record<string, unknown>;
    if (typeof body.description !== "string" || !Array.isArray(body.events))
      throw new HTTPException(400, { message: "Send a description and the recorded events." });
    delete body.attempts;
    delete body.id;
    delete body.savedAt;
    const category = body.category ?? "bug";
    if (typeof category !== "string" || !categories.includes(category))
      throw new HTTPException(400, { message: "Category must be bug or request." });
    const savedAt = new Date().toISOString();
    const id = `${savedAt.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    const conversation = typeof body.conversationId === "string" ? store.snapshot(body.conversationId) : undefined;
    mkdirSync(dir, { recursive: true });
    if (typeof screenshot === "string" && screenshot)
      writeFileSync(join(dir, `${id}.png`), Buffer.from(screenshot, "base64"), { mode: 0o600 });
    // Each picture event names its file, for a reader of the folder.
    for (const event of body.events) {
      const jpeg = event?.type === "picture" && Number.isInteger(event.picture)
        ? (pictures as Record<string, unknown> | undefined)?.[event.picture] : undefined;
      if (typeof jpeg !== "string") continue;
      event.file = pictureFile(id, event.picture);
      writeFileSync(join(dir, event.file), Buffer.from(jpeg, "base64"), { mode: 0o600 });
    }
    const report = {
      id, savedAt, ...(redact(body) as object), category, status: "open",
      screenshot: typeof screenshot === "string" && screenshot ? `${id}.png` : null,
      // The server's own record of the conversation: messages, runs, tool calls and view commands.
      serverConversation: conversation ?? null,
    };
    writeFileSync(join(dir, `${id}.json`), `${reportText(report)}\n`, { mode: 0o600 });
    return c.json({ id, file: `bug-reports/${id}.json` }, 201);
  });
}
