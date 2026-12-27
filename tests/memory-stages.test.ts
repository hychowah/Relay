import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { ManagerDescription } from "../server/memory/index.ts";

test("a changed stage file changes the id of that stage and nothing else that memory says of itself", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "relay-stages-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(resolve("node_modules"), join(root, "node_modules"));
  /** What memory says of itself in a copy of Relay where `stage` was edited. */
  const describe = async (stage?: string) => {
    const copy = join(root, stage ?? "same");
    for (const path of ["package.json", "shared", "server/word-search.ts", "server/memory"]) cpSync(path, join(copy, path), { recursive: true });
    const file = join(copy, `server/memory/stages/${stage}.ts`);
    if (stage) appendFileSync(file, "// Edited.\n");
    const { describe } = await import(pathToFileURL(join(copy, "server/memory/describe.ts")).href);
    return { description: describe() as ManagerDescription, hash: stage && createHash("sha256").update(readFileSync(file)).digest("hex") };
  };
  const { description } = await describe(), { consolidation, ...stages } = description.stages;
  assert.deepEqual([Object.keys(stages), consolidation], [["routing", "extraction", "schedule", "updates", "search", "ranking", "context"], null]);
  for (const [name, { id, contract }] of Object.entries(stages)) {
    const edited = await describe(name);
    assert.notEqual(edited.hash, id);
    assert.deepEqual(edited.description, { ...description, stages: { ...description.stages, [name]: { id: edited.hash, contract } } });
  }
});
