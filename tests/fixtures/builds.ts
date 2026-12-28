import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** The files under a folder that hold a text, by their path, without what is installed or built there. */
export const holding = (folder: string, text: string) => readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && !/(^|\/)(node_modules|build|dist|\.dart_tool)(\/|$)/.test(join(entry.parentPath, entry.name))).map((entry) => join(entry.parentPath, entry.name)).filter((path) => readFileSync(path).includes(text));

/** The processes that say this in their command line. One that has ended says nothing there. */
export const running = (text: string) => readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(text); } catch { return false; } });
/** Those that still run after 5 s. One that was stopped is there a little longer, with its files, so this comes before a wait for a file of the next. */
export async function stillRunning(text: string) {
  // Not with a timer, which a test can hold.
  for (const end = Date.now() + 5000; running(text).length && Date.now() < end;) await new Promise((done) => setImmediate(done));
  return running(text);
}
/** A file that a side with this in its command line has in its own file system, once it is there. */
export const leftInside = (text: string, name: string) => running(text).map((pid) => `/proc/${pid}/root/work/${name}`).find((path) => existsSync(path));
