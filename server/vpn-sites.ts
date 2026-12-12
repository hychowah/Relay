import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

/**
 * The domains whose pages the apps open in VPN tabs, with their subdomains;
 * one list for every device, kept in [dataDir]'s vpn-sites.json. A site is
 * checked and put in its one form here; clients trust the list.
 */
export function addVpnSites(app: Hono, dataDir: string) {
  const file = join(dataDir, "vpn-sites.json");
  let sites: string[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const save = (next: string[]) => {
    // Saved first, so a failed save changes nothing.
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, JSON.stringify(next) + "\n");
    renameSync(temporary, file);
    sites = next;
  };

  // Removing a site takes its pages off the VPN, so another site's page may
  // not change the list, as for shared folders.
  const fromRelay = (request: Request) => {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin)
      throw new HTTPException(403, { message: "Open settings from Relay to change the VPN sites." });
  };
  app.get("/api/settings/vpn-sites", (c) => c.json({ sites }));
  app.post("/api/settings/vpn-sites", async (c) => {
    fromRelay(c.req.raw);
    const text = (await c.req.json() as Record<string, unknown> | null)?.site;
    const site = typeof text === "string" ? siteOf(text) : undefined;
    if (!site) throw new HTTPException(400, { message: "Enter a website's name, such as example.com." });
    if (!sites.includes(site)) save([...sites, site].sort());
    return c.json({ sites });
  });
  app.delete("/api/settings/vpn-sites", (c) => {
    fromRelay(c.req.raw);
    save(sites.filter((site) => site !== c.req.query("site")));
    return c.json({ sites });
  });
}

/**
 * The site [text] names, an address or a bare name, in lower case and ASCII
 * without `www.`; undefined for an IP address or anything but dotted
 * letters, digits and hyphens.
 */
function siteOf(text: string) {
  const value = text.trim();
  let host: string;
  try { host = new URL(value.includes("://") ? value : `https://${value}`).hostname; }
  catch { return undefined; }
  host = host.replace(/\.$/, "").replace(/^www\./, "");
  if (isIP(host) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return undefined;
  return host;
}
