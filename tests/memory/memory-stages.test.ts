import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { describe } from "../../server/memory/describe.ts";
import type { ManagerDescription } from "../../server/memory/index.ts";
import { ranking } from "../../server/memory/stages/ranking.ts";
import type { Memory } from "../../shared/types.ts";

test("an edit to a stage changes only that stage's id, and an edit to anything else that decides only the id of the rest", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "relay-stages-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(resolve("node_modules"), join(root, "node_modules"));
  let copies = 0;
  /** What memory says of itself in a copy of Relay where `file` was edited, or added. */
  const edited = async (file?: string) => {
    const copy = join(root, `${copies++}`);
    for (const path of ["package.json", "shared", "server/word-search.ts", "server/memory"]) cpSync(path, join(copy, path), { recursive: true });
    if (file) appendFileSync(join(copy, file), "// Edited.\n");
    const memory = await import(pathToFileURL(join(copy, "server/memory/describe.ts")).href);
    return { description: memory.describe() as ManagerDescription, hash: file && createHash("sha256").update(readFileSync(join(copy, file))).digest("hex") };
  };
  const description = describe(), { consolidation, ...stages } = description.stages;
  assert.deepEqual((await edited()).description, description, "The same files have the same ids in another folder");
  assert.deepEqual([Object.keys(stages), consolidation], [["routing", "extraction", "schedule", "updates", "search", "ranking", "context"], null]);
  for (const [name, stage] of Object.entries(stages)) {
    const { description: after, hash } = await edited(`server/memory/stages/${name}.ts`);
    assert.notEqual(hash, stage!.id);
    assert.deepEqual(after, { ...description, stages: { ...description.stages, [name]: { ...stage, id: hash } } });
  }
  for (const file of ["server/word-search.ts", "server/memory/memories.ts", "server/memory/stages/contracts.ts", "server/memory/new.ts"]) {
    const { description: after } = await edited(file);
    assert.notEqual(after.rest, description.rest, file);
    assert.deepEqual(after, { ...description, rest: after.rest }, file);
  }
});

test("what a search found goes by relevance, then the narrowest scope, then the newest", () => {
  const match = (id: string, relevance: number, place: Partial<Memory>, day: string) =>
    ({ relevance, memory: { id, botId: null, projectId: null, statedAt: `2026-12-${day}T09:00:00.000Z`, ...place } as Memory });
  const found = [match("old", 1, {}, "01"), match("new", 1, {}, "09"), match("bot", 1, { botId: "b" }, "02"), match("project", 1, { projectId: "p" }, "01"), match("best", 2, {}, "01")];
  assert.deepEqual(ranking.order(found).map(({ id }) => id), ["best", "project", "bot", "new", "old"]);
});
