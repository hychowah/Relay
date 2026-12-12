import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

test("typing before a Browser page finishes loading protects the document until navigation", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript({ path: fileURLToPath(new URL("../flutter/assets/page_edits.js", import.meta.url)) });
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    await page.route("https://example.test/**", async (route) => {
      if (route.request().url().endsWith("/slow")) {
        await slow;
        await route.fulfill({ status: 204 });
      } else if (route.request().url().endsWith("/frame")) {
        await route.fulfill({ contentType: "text/html", body: "<textarea></textarea>" });
      } else {
        await route.fulfill({ contentType: "text/html", body: '<input><iframe src="/frame"></iframe><img src="/slow">' });
      }
    });
    await page.goto("https://example.test/form", { waitUntil: "domcontentloaded" });
    assert.equal(await page.evaluate("document.__relayEdited"), false);
    await page.frameLocator("iframe").locator("textarea").fill("a draft");
    assert.equal(await page.evaluate("document.__relayEdited"), true);
    release();
    await page.goto("https://example.test/done");
    assert.equal(await page.evaluate("document.__relayEdited"), false);
  } finally {
    await browser.close();
  }
});
