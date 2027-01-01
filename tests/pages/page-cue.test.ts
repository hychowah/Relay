import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, type Page } from "playwright";

// The agent's cue in a Browser tab, run in headless Chromium as a stand-in for
// the system web views, beside the real form and image scripts whose ids it
// follows.
const asset = (name: string) => readFile(new URL(`../../flutter/assets/${name}.js`, import.meta.url), "utf8");
const [cueScript, forms, images] = await Promise.all([asset("page_cue"), asset("page_forms"), asset("page_images")]);

const picture = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100"/></svg>');
const body = `<h1>Desks</h1><img src="${picture}" alt="A desk"><p>A long enough line about desks.</p>
<form><label>Name <input name="name"></label><label>Email <input name="email"></label></form><button onclick="window.clicks=(window.clicks??0)+1">Next</button>`;

async function open(t: test.TestContext, reducedMotion: "reduce" | "no-preference" = "no-preference") {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, reducedMotion });
  // As strict as sites get about what a script may add to them.
  await page.route("https://desks.test/", (route) => route.fulfill({ contentType: "text/html",
    headers: { "content-security-policy": "require-trusted-types-for 'script'; style-src 'none'" },
    body: `<!doctype html><title>Desks</title>${body}` }));
  await page.goto("https://desks.test/");
  return page;
}

const show = (page: Page, cue: { now: string; step?: { action: string; targets: string[] }; lasts?: number } | null) =>
  page.evaluate(`(${cueScript})(${JSON.stringify(cue && { lasts: 60_000, ...cue })})`);
const words = (page: Page) => page.locator("relay-cue .chip").textContent();
const pointer = (page: Page) => page.locator("relay-cue .pointer").evaluate((element) => {
  const { x, y } = element.getBoundingClientRect();
  return [x, y];
});
// Whether the pointer comes onto [selector] while the cue plays.
const visits = (page: Page, selector: string) => page.waitForFunction((target) => {
  const at = document.querySelector("relay-cue")?.shadowRoot?.querySelector(".pointer")?.getBoundingClientRect();
  const box = document.querySelector(target)!.getBoundingClientRect();
  return at && at.x >= box.x && at.x <= box.right && at.y >= box.y && at.y <= box.bottom;
}, selector, { polling: "raf", timeout: 5000 });

test("a cue leaves the page to the user and to the agent's reads", async (t) => {
  const page = await open(t);
  // The text that browser.read takes.
  const text = "document.body.innerText", before = await page.evaluate(text);
  await page.focus("[name=name]");
  await show(page, { now: "think", step: { action: "read", targets: [] } });
  assert.equal(await words(page), "Reading this page");
  assert.equal(await page.evaluate(text), before);
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).name), "name");
  await page.mouse.click(...await page.locator("button").evaluate((button) => {
    const box = button.getBoundingClientRect();
    return [box.x + 5, box.y + 5] as [number, number];
  }));
  assert.equal(await page.evaluate(() => (window as any).clicks), 1);
  const read = await page.evaluate(`(${forms})("read")`) as { fields: unknown[]; notShown?: number };
  assert.equal(read.fields.length, 2);
  assert.equal(read.notShown, undefined);
});

test("the pointer goes to the fields filled and the image copied, then rests", async (t) => {
  const page = await open(t);
  const { fields } = await page.evaluate(`(${forms})("read")`) as { fields: { id: string }[] };
  await show(page, { now: "fill", step: { action: "fill", targets: fields.map((field) => field.id) } });
  await visits(page, "[name=name]");
  await visits(page, "[name=email]");
  const [image] = await page.evaluate(`(${images})("list")`) as { id: string }[];
  await show(page, { now: "copyImage", step: { action: "copyImage", targets: [image.id] } });
  await visits(page, "img");
  await page.locator("relay-cue .ring").first().waitFor({ state: "attached" });
  // What comes next shows once the step has played.
  await show(page, { now: "search" });
  assert.equal(await words(page), "Copying the image");
  await page.locator("relay-cue .chip", { hasText: "Searching the web" }).waitFor({ timeout: 5000 });
});

test("a cue goes when it is taken away, and by itself when it is not renewed", async (t) => {
  const page = await open(t);
  const gone = () => page.locator("relay-cue").waitFor({ state: "detached", timeout: 3000 });
  await show(page, { now: "think" });
  await show(page, null);
  await gone();
  await show(page, { now: "think" });
  await show(page, null); // Already fading when the capture begins.
  await page.evaluate(`(${cueScript})(null, true)`);
  assert.equal(await page.locator("relay-cue").count(), 0, "no fade in a screen image");
  await show(page, { now: "think", lasts: 200 });
  assert.equal(await page.locator("relay-cue").count(), 1);
  await gone();
});

test("with reduced motion the pointer is placed without travelling", async (t) => {
  const page = await open(t, "reduce");
  const { fields } = await page.evaluate(`(${forms})("read")`) as { fields: { id: string }[] };
  await show(page, { now: "think", step: { action: "form", targets: [] } });
  const placed = await pointer(page);
  const box = (await page.locator("[name=name]").boundingBox())!;
  assert.equal(fields.length, 2);
  assert.ok(placed[0] >= box.x && placed[1] >= box.y && placed[1] <= box.y + box.height, `${placed}`);
});
