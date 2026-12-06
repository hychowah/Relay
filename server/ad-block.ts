import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import type { Hono } from "hono";
import { parseFilterLists } from "./filter-lists.ts";
import { webkitRules } from "./webkit-rules.ts";

/**
 * The Browser's ad blocking rules, made once here for every client:
 * `GET /api/ad-block/rules` gives `{version, ...RuleSet}` without `pages`
 * (see filter-lists.ts) for clients that match requests themselves,
 * `GET /api/ad-block/webkit` gives `{version, lists}`, WKContentRuleList
 * JSON for the Mac, and `GET /api/ad-block/pages` gives
 * `{version, ...PageRules, allowSites}`, which every desktop client matches
 * itself. All answer 304 to an `If-None-Match` of the current
 * version, and 503 until a first copy of the lists exists.
 *
 * The lists come only from these addresses, and the files a list names
 * with `!#include` from its own folder (uBlock filters keep most of their
 * rules in such files). A missing copy, or one older than four days, is
 * fetched at the next `refresh`, which the caller runs hourly; a fetch that
 * fails, redirects, passes 10 MB with its included files or is not a filter
 * list keeps the last good copy in `folder`, so a restart without the
 * network serves what it had.
 */
export const filterLists = {
  easylist: "https://easylist.to/easylist/easylist.txt",
  easyprivacy: "https://easylist.to/easylist/easyprivacy.txt",
  ublock: "https://ublockorigin.github.io/uAssets/filters/filters.txt",
};
const maxAge = 4 * 24 * 60 * 60_000;
const maxBytes = 10 * 1024 * 1024;

export function addAdBlock(app: Hono, folder: string, { fetch = globalThis.fetch, now = Date.now } = {}) {
  mkdirSync(folder, { recursive: true });
  let served: { version: string; rules: Buffer; webkit: Buffer; pages: Buffer } | undefined;

  // A failure here keeps the rules served before: list text must never
  // stop the service or its start.
  const build = () => {
    try {
      const lists = Object.keys(filterLists).flatMap((name) => {
        try { return [{ name, text: readFileSync(copy(name), "utf8") }]; }
        catch { return []; }
      });
      if (!lists.length) return;
      const set = parseFilterLists(lists);
      const webkit = webkitRules(set);
      // The version covers both bodies: a change to the WebKit conversion
      // alone must also reach Macs, which keep lists of an unchanged version.
      const version = createHash("sha256").update(JSON.stringify([set, webkit])).digest("hex").slice(0, 16);
      const { pages, ...requests } = set;
      served = {
        version,
        rules: gzipSync(JSON.stringify({ version, ...requests })),
        pages: gzipSync(JSON.stringify({ version, ...pages, allowSites: set.allowSites })),
        webkit: gzipSync(JSON.stringify({ version, lists: webkit })),
      };
    } catch (error) {
      console.warn("The ad blocking rules could not be made; the previous rules stay.", error);
    }
  };
  const copy = (name: string) => resolve(folder, `${name}.txt`);
  const age = (name: string) => {
    try { return now() - statSync(copy(name)).mtimeMs; }
    catch { return Infinity; }
  };

  async function fetchList(address: string, limit: number) {
    const response = await fetch(address, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.length;
      if (size > limit) throw new Error("over 10 MB");
      parts.push(part);
    }
    const text = Buffer.concat(parts).toString("utf8");
    if (!/^(\[Adblock Plus|!)/.test(text)) throw new Error(`${address} is not a filter list`);
    return { text, size };
  }

  // Each `!#include` outside an `!#if` block takes the named file's place;
  // one inside such a block is for another platform, and parseFilterLists
  // skips the block. Only a file of the list's own folder is named this way.
  async function download(name: string, address: string) {
    const list = await fetchList(address, maxBytes);
    let size = list.size, depth = 0;
    const lines = list.text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (line.startsWith("!#if")) depth++;
      else if (line.startsWith("!#endif")) depth = Math.max(0, depth - 1);
      const file = /^!#include (\w[\w.-]*\.txt)\s*$/.exec(line)?.[1];
      if (depth || !file) continue;
      const included = await fetchList(new URL(file, address).href, maxBytes - size);
      size += included.size;
      lines[index] = included.text;
    }
    writeFileSync(`${copy(name)}.part`, lines.join("\n"));
    renameSync(`${copy(name)}.part`, copy(name));
  }

  for (const body of ["rules", "webkit", "pages"] as const) {
    const path = `/api/ad-block/${body}`;
    app.get(path, (c) => {
      if (!served) return c.json({ error: "The ad blocking lists are not ready yet." }, 503);
      const etag = `"${served.version}"`;
      if (c.req.header("If-None-Match") === etag) return c.body(null, 304, { ETag: etag });
      return c.body(new Uint8Array(served[body]), 200, {
        "Content-Type": "application/json", "Content-Encoding": "gzip", ETag: etag, "Cache-Control": "no-cache",
      });
    });
  }

  build();
  /** Fetches the lists whose copy is old, then serves the new rules. */
  return async function refresh() {
    let changed = false;
    for (const [name, address] of Object.entries(filterLists)) {
      if (age(name) < maxAge) continue;
      try {
        await download(name, address);
        changed = true;
      } catch (error) {
        console.warn(`The ${name} filter list could not be fetched; its last copy stays.`, error);
      }
    }
    if (changed) build();
  };
}
