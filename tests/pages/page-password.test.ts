import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

// The Flutter Browser tab's password check, run in headless Chromium as a
// stand-in for WKWebView, called the way web_page.dart's page read calls it.
const script = await readFile(new URL("../../flutter/assets/page_password.js", import.meta.url), "utf8");

const pages: Record<string, string> = {
  "https://site.test/plain": `<p>News</p><input name="q">`,
  "https://site.test/top": `<form><input type="password"></form>`,
  "https://site.test/object": '<object data="/sign-in" type="text/html"></object>',
  "https://site.test/frame": `<iframe src="https://site.test/sign-in"></iframe>`,
  "https://site.test/sign-in": `<input type="password">`,
  "https://site.test/shadow": `<div id="host"></div><script>
    document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<span><input type="password"></span>';
  </script>`,
  "https://site.test/closed": `<div id="host"></div><script>
    document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = '<input type="password">';
  </script>`,
  "https://site.test/other": `<iframe src="https://other.test/sign-in"></iframe>`,
  "https://other.test/sign-in": `<input type="password">`,
};

test("the password check finds fields in the page, same-site frames and open shadow roots only", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route(/^https:\/\/(site|other)\.test\//, (route) =>
      route.fulfill({ contentType: "text/html", body: pages[route.request().url()] ?? "" }));
    const check = async (url: string) => {
      await page.goto(url, { waitUntil: "load" });
      return page.evaluate(`(${script})()`);
    };
    assert.equal(await check("https://site.test/plain"), false);
    assert.equal(await check("https://site.test/top"), true);
    assert.equal(await check("https://site.test/frame"), true);
    assert.equal(await check("https://site.test/shadow"), true);
    // Out of reach, as the script says: another site's frame and a closed shadow root.
    assert.equal(await check("https://site.test/other"), false);
    assert.equal(await page.evaluate(`(${script})(true)`), true, "Agent screenshots require every frame to be checked");
    await check("https://site.test/object");
    assert.equal(await page.evaluate(`(${script})(true)`), true, "An embedded HTML login prevents an agent screenshot");
    assert.equal(await check("https://site.test/closed"), false);
  } finally {
    await browser.close();
  }
});
