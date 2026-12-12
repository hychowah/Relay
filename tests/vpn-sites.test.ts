import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { addVpnSites } from "../server/vpn-sites.ts";

function vpnSites(dataDir: string) {
  const app = new Hono();
  addVpnSites(app, dataDir);
  const add = (site: unknown, origin?: string) => app.request("http://localhost/api/settings/vpn-sites", {
    method: "POST", headers: { "Content-Type": "application/json", ...origin ? { Origin: origin } : {} },
    body: JSON.stringify({ site }),
  });
  const remove = (site: string, origin?: string) => app.request(`http://localhost/api/settings/vpn-sites?site=${encodeURIComponent(site)}`, {
    method: "DELETE", headers: origin ? { Origin: origin } : {},
  });
  const list = async () => (await (await app.request("/api/settings/vpn-sites")).json()).sites;
  return { add, remove, list };
}

test("a site is kept once in its one form, sorted, and survives a restart", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "relay-vpn-sites-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const sites = vpnSites(dataDir);
  for (const text of ["https://WWW.Example.com/path?q=1", "news.example.org.", "bücher.de", "example.com"]) {
    assert.equal((await sites.add(text)).status, 200);
  }
  assert.deepEqual(await sites.list(), ["example.com", "news.example.org", "xn--bcher-kva.de"]);
  assert.deepEqual(await (await sites.remove("example.com")).json(), { sites: ["news.example.org", "xn--bcher-kva.de"] });
  assert.deepEqual(await vpnSites(dataDir).list(), ["news.example.org", "xn--bcher-kva.de"]);
});

test("an address, a name without a dot or a missing site is refused", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "relay-vpn-sites-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const sites = vpnSites(dataDir);
  for (const text of ["192.168.1.1", "[::1]", "localhost", "*.example.com", "", 3]) {
    assert.equal((await sites.add(text)).status, 400, String(text));
  }
  assert.deepEqual(await sites.list(), []);
});

test("another site's page cannot change the list", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "relay-vpn-sites-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const sites = vpnSites(dataDir);
  assert.equal((await sites.add("example.com", "http://localhost")).status, 200);
  assert.equal((await sites.add("example.org", "https://evil.example")).status, 403);
  assert.equal((await sites.remove("example.com", "https://evil.example")).status, 403);
  assert.deepEqual(await sites.list(), ["example.com"]);
});
