import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

export const checkout = fileURLToPath(new URL("../..", import.meta.url));

/** This version of Relay in a folder of its own, with some files changed. Undefined takes one away. */
export function build(t: TestContext, changes: Record<string, ((text: string) => string) | undefined> = {}): string {
  const folder = mkdtempSync(join(tmpdir(), "relay-build-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of ["server", "shared", "package.json", "package-lock.json"]) cpSync(join(checkout, name), join(folder, name), { recursive: true });
  for (const [path, change] of Object.entries(changes)) if (change) writeFileSync(join(folder, path), change(readFileSync(join(folder, path), "utf8")));
  else rmSync(join(folder, path));
  return folder;
}

/** The processes that say this in their command line. One that has ended says nothing there. */
export const running = (text: string) => readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(text); } catch { return false; } });
