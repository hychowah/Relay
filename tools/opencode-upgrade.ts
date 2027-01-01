import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

type Manifest = { dependencies: Record<string, string>; allowScripts: Record<string, boolean> };

function exact(version: string) {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "Expected an exact stable version");
  return version;
}

export function upgrade(pkg: Manifest, cli: string, plugin: string, effect: () => string) {
  const pins = pkg.dependencies;
  const current = exact(pins["@opencode/cli"]);
  const allowed = `@opencode/cli@${current}`;
  assert.equal(pins["@opencode/plugin"], current, "Relay's OpenCode pins disagree");
  assert.equal(pkg.allowScripts[allowed], true, "Missing permission for the pinned CLI");
  assert.equal(exact(cli), exact(plugin), "The CLI and plugin latest tags disagree");
  if (cli.localeCompare(current, "en", { numeric: true }) <= 0) return;
  const next = structuredClone(pkg);
  next.dependencies["@opencode/cli"] = cli;
  next.dependencies["@opencode/plugin"] = plugin;
  next.dependencies.effect = exact(effect());
  delete next.allowScripts[allowed];
  next.allowScripts[`@opencode/cli@${cli}`] = true;
  return next;
}

// Run in the disposable candidate checkout before installing anything.
if (import.meta.main) {
  const view = (name: string, field: string) => execFileSync("npm", ["view", name, field], { encoding: "utf8" }).trim();
  assert.ok(process.env.GITHUB_OUTPUT && process.env.GITHUB_STEP_SUMMARY, "Run in the upgrade workflow");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const current = pkg.dependencies["@opencode/cli"];
  const latest = view("@opencode/cli", "dist-tags.latest");
  const candidate = upgrade(pkg, latest, view("@opencode/plugin", "dist-tags.latest"),
    () => view(`@opencode/plugin@${latest}`, "dependencies.effect"));
  if (candidate) {
    writeFileSync("package.json", JSON.stringify(candidate, null, 2) + "\n");
    execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], { stdio: "inherit" });
    appendFileSync(process.env.GITHUB_OUTPUT, `current=${current}\nversion=${latest}\n`);
  }
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, candidate
    ? `Testing OpenCode ${current} → ${latest}. Effect ${pkg.dependencies.effect} → ${candidate.dependencies.effect}.\n`
    : `No newer OpenCode release. Relay uses ${current}.\n`);
}
