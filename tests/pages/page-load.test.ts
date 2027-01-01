import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";

// The script a bug recording asks how far a page's load has come, in headless
// Chromium as a stand-in for WKWebView.
const script = await readFile(new URL("../../flutter/assets/page_load.js", import.meta.url), "utf8");

test("a page that waits for files names those that have not come, without their query", async (t) => {
  const server = createServer((request, response) => {
    if (request.url!.includes("stuck")) return; // Never answers.
    const html = request.url === "/";
    response.setHeader("Content-Type", html ? "text/html" : request.url!.endsWith(".css") ? "text/css" : "text/javascript");
    response.end(html ? `<!doctype html><link rel="stylesheet" href="/came.css"><script src="/came.js"></script>
      <p>Shown</p><img src="/stuck.png?token=secret"><img loading="lazy" src="/stuck-lazy.png" style="margin-top:9999px">
      <script async src="/stuck.js#part"></script><iframe src="/stuck-frame"></iframe>
      <iframe src="http://localhost:${port}/stuck-site"></iframe>` : "");
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
  });
  const page = await browser.newPage();
  const site = `http://127.0.0.1:${port}`;
  await page.goto(site, { waitUntil: "domcontentloaded" });
  await page.waitForFunction("performance.getEntriesByType('resource').length === 2");

  const { answeredMs, ...load } = await page.evaluate(`(${script})()`) as any;
  assert.equal(typeof answeredMs, "number");
  assert.deepEqual(load, {
    address: `${site}/`, state: "interactive", filesLoaded: 2, filesWaiting: 4,
    waitingFor: [`img ${site}/stuck.png`, `script ${site}/stuck.js`, `iframe ${site}/stuck-frame`,
      `iframe http://localhost:${port}/stuck-site`],
  });
});
