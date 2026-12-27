import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { Hono } from "hono";
import { effortFor, type ProviderMode, type ReasoningEffort } from "../shared/provider.ts";
import type { Run } from "../shared/types.ts";
import type { ManagerDescription } from "./memory/index.ts";

/** What the running agent was started with. */
export interface AgentSettings {
  provider: ProviderMode;
  model: string;
  /** The saved thinking effort. A run records the one it got. */
  effort: ReasoningEffort;
  /** The agent's system prompt. The manifest holds its hash. */
  prompt: string;
}

/** All that decides what this Relay does. Each field is named here and none is copied from the environment, so no key, pass or path gets in. */
export interface Manifest extends AgentSettings {
  /** The source that ran, by the hash of its files. */
  build: string;
  /** Only a label, since the files may have been changed after it. Null without Git. */
  commit: string | null;
  node: string;
  /** The hash of package-lock.json. */
  lockfile: string;
  /** The hash of the database's tables: they have no version number. */
  schema: string;
  memory: ManagerDescription;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const ownFolder = fileURLToPath(new URL("..", import.meta.url));

/** The files of a build of Relay's service, by their path. */
export type Source = Record<string, string>;

/** Those in a checkout. Hidden files, links and the folder of the user's data, which holds keys, are left out. */
export function sourceIn(root: string, dataFolder?: string): Source {
  // Not with `recursive`, which goes into linked folders.
  const within = (folder: string): string[] => join(root, folder) === dataFolder ? []
    : readdirSync(join(root, folder), { withFileTypes: true }).filter(({ name }) => !name.startsWith(".")).flatMap((entry) => {
      const path = `${folder}/${entry.name}`;
      return entry.isDirectory() ? within(path) : entry.isFile() ? [path] : [];
    });
  const paths = [...within("server"), ...within("shared"), "package.json", "package-lock.json"].sort();
  return Object.fromEntries(paths.map((path) => [path, readFileSync(join(root, path), "utf8")]));
}

function commitIn(root: string): string | null {
  // Else it could be that of a repository around the folder.
  if (!existsSync(join(root, ".git"))) return null;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, env: { PATH: process.env.PATH }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000 }).trim();
  } catch {
    return null;
  }
}

/**
 * The releases of Relay that ran on this database: each a manifest, named by
 * its hash, with the source it ran, which is kept once. What ran before
 * 2026-12-27 was not recorded.
 */
export class Releases {
  private db: DatabaseSync;
  private root: string;
  /** Read once: the files on disk can change while this process runs on. */
  private source?: { text: string; build: string; commit: string | null; lockfile: string };
  private running?: { id: string } & Omit<AgentSettings, "prompt">;

  constructor(db: DatabaseSync, root = ownFolder) {
    this.db = db;
    this.root = root;
    db.exec(`CREATE TABLE IF NOT EXISTS builds (id TEXT PRIMARY KEY, files BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS releases (id TEXT PRIMARY KEY, first_used_at TEXT NOT NULL, manifest TEXT NOT NULL)`);
  }

  private read() {
    const files = sourceIn(this.root, dirname(this.db.location() ?? "")), text = JSON.stringify(files);
    return { text, build: hash(text), commit: commitIn(this.root), lockfile: hash(files["package-lock.json"]) };
  }

  /** Names what runs from now on, and keeps it if it is new. When that fails, answers name no release. */
  use({ provider, model, effort, prompt }: AgentSettings, memory: ManagerDescription) {
    this.running = undefined;
    try {
      const { text, build, commit, lockfile } = this.source ??= this.read();
      const tables = this.db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type, name").all().map(({ sql }) => sql);
      const manifest: Manifest = {
        build, commit, node: process.version, lockfile, schema: hash(JSON.stringify(tables)),
        provider, model, effort, prompt: hash(prompt), memory,
      };
      const id = hash(JSON.stringify(manifest));
      // The build first: without it a release would name a source that is not here.
      if (!this.db.prepare("SELECT 1 FROM builds WHERE id = ?").get(build))
        this.db.prepare("INSERT INTO builds VALUES (?, ?)").run(build, gzipSync(text, { level: 9 }));
      this.db.prepare("INSERT OR IGNORE INTO releases VALUES (?, ?, ?)").run(id, new Date().toISOString(), JSON.stringify(manifest));
      this.running = { id, provider, model, effort };
    } catch {
      console.warn("Relay could not record which release of it runs. Answers will not name it.");
    }
  }

  /** The release that runs now, or null when it is not recorded. */
  current(): string | null {
    return this.running?.id ?? null;
  }

  /** What a run that starts now records. `chosen` is its chat's own thinking effort. */
  forRun(chosen: ReasoningEffort | null | undefined): Pick<Run, "releaseId" | "effort"> {
    if (!this.running) return {};
    const { id, provider, model, effort } = this.running;
    return { releaseId: id, effort: effortFor(provider, model, chosen, effort) };
  }

  /** Undefined for a release that was not recorded. */
  manifest(id: string | null): Manifest | undefined {
    const row = this.db.prepare("SELECT manifest FROM releases WHERE id = ?").get(id);
    return row && JSON.parse(row.manifest as string);
  }

  /** The source of a release, by its id or the start of it: `/api/releases/:id/files`. */
  routes(): Hono {
    return new Hono().get("/api/releases/:id/files", (c) => {
      const name = c.req.param("id"), ids = /^[0-9a-f]{8,64}$/.test(name) ? this.db.prepare("SELECT id FROM releases WHERE id LIKE ? || '%'").all(name).map(({ id }) => id as string) : [];
      const files = ids.length === 1 ? this.files(this.manifest(ids[0])!.build) : undefined;
      return files ? c.json(files) : c.json({ error: "Relay has not kept the source of this release." }, 404);
    });
  }

  /** The files of a kept build, by their path. */
  files(build: string): Record<string, string> | undefined {
    const row = this.db.prepare("SELECT files FROM builds WHERE id = ?").get(build);
    return row && JSON.parse(gunzipSync(row.files as Uint8Array).toString());
  }
}
