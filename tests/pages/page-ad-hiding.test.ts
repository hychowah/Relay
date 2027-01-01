import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

// The Windows Browser's hiding script, run in headless Chromium (WebView2's
// engine) at the start of each document, as RuleSet.hidingData fills it.
const script = await readFile(new URL("../../flutter/assets/page_ad_hiding.js", import.meta.url), "utf8");

const data = {
  generic: [".ad", ".banner", "div:has-text(x)", ".promo"],
  genericExcept: { ".promo": ["news.test"] },
  sites: { "news.test": ["#sidebar-ad"], "other.test": ["#story"] },
  noGeneric: ["plain.test"],
  noHiding: [],
  allowSites: ["trusted.test"],
  off: ["off.test"],
};

const body = `<div class="ad">ad</div><div class="banner">banner</div><div class="promo">promo</div>
  <div id="sidebar-ad">side</div><div id="story">story</div>`;

async function hidden(t: test.TestContext, host: string, rules = data) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(script.replace("RELAY_DATA", JSON.stringify(JSON.stringify(rules))));
  await page.route(`https://${host}/**`, (route) => route.fulfill({ contentType: "text/html", body }));
  await page.goto(`https://${host}/page`);
  return page.evaluate(() => [...document.querySelectorAll("div")]
    .filter((element) => getComputedStyle(element).display === "none")
    .map((element) => element.textContent));
}

test("hides generic selectors and the site's own, skipping one the browser refuses", async (t) => {
  assert.deepEqual(await hidden(t, "www.news.test"), ["ad", "banner", "side"]);
});

test("site exceptions, no-generic sites, allowed and off sites", async (t) => {
  assert.deepEqual(await hidden(t, "other.test"), ["ad", "banner", "promo", "story"]);
  assert.deepEqual(await hidden(t, "plain.test"), []);
  assert.deepEqual(await hidden(t, "shop.trusted.test"), []);
  assert.deepEqual(await hidden(t, "off.test"), []);
});

test("selectors named like object members are plain selectors", async (t) => {
  // An own "__proto__" key, as the rules' JSON carries it.
  const genericExcept = JSON.parse('{"__proto__": ["x.test"], "constructor": ["x.test"]}');
  const rules = { ...data, generic: [".ad", "constructor", "toString", "__proto__"], genericExcept };
  assert.deepEqual(await hidden(t, "news.test", rules), ["ad", "side"]);
});

test("a selector cannot add a rule of its own", async (t) => {
  const rules = { ...data, generic: [".ad", ".x{} div{display:none}", ".banner"] };
  assert.deepEqual(await hidden(t, "news.test", rules), ["ad", "banner", "side"]);
});
