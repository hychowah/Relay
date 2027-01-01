import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

// The Flutter Browser tab's bug-recording trace script, run in headless
// Chromium as a stand-in for WKWebView, with real mouse input.
const script = await readFile(new URL("../../flutter/assets/page_trace.js", import.meta.url), "utf8");

const html = `<!doctype html><title>Trace</title>
  <style>body{margin:0} a{display:block;height:40px} #list{height:120px;overflow:auto}</style>
  <nav id="list"><a href="#1"><span>Provide URL</span></a><a href="#2"><span>Explain Flutter</span></a>
    <div style="height:400px"></div></nav>
  <input id="field" value="secret words"><input id="pin" type="password"><div id="host"></div>`;

const run = (full: boolean) => `(${script})(${full})`;

async function open(t: test.TestContext, full = true) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(html);
  await page.evaluate("window.posted = []; window.RelayBrowser = { postMessage: (message) => posted.push(message) }");
  await page.evaluate(run(full));
  return page;
}

/**
 * The notes sent since the last call, once the current batch has gone. A
 * loaded machine's headless window can resize at any time; that is left out.
 */
async function notes(page: import("playwright").Page, batchMs = 400) {
  await page.waitForTimeout(batchMs);
  const sent: string[] = await page.evaluate(() => (window as any).posted.splice(0));
  return sent.flatMap((message) => {
    assert.ok(message.startsWith("trace:"));
    return JSON.parse(message.slice(6)).map(({ at, ...note }: any) => {
      assert.equal(typeof at, "number");
      return note;
    });
  }).filter((note) => note.kind !== "resize");
}

test("the trace notes the item under the mouse, its loss, jumps and scrolling, never field text", async (t) => {
  const page = await open(t);
  assert.deepEqual((await notes(page)).map((note) => note.kind), ["trace start"]);

  // Moving inside one link notes it once, by the link rather than its span.
  await page.mouse.move(10, 10);
  await page.mouse.move(12, 14);
  await page.mouse.move(30, 70);
  const moves = await notes(page);
  assert.deepEqual(moves.filter((note) => note.kind === "hover"), [
    { kind: "hover", x: 10, y: 10, target: 'a "Provide URL"' },
    { kind: "hover", x: 30, y: 70, target: 'a "Explain Flutter"' },
  ]);
  assert.ok(moves.some((note) => note.kind === "pointer jump" && note.fromX === 12 && note.y === 70));

  await page.mouse.wheel(0, 30);
  const scrolled = await notes(page);
  assert.ok(scrolled.some((note) => note.kind === "wheel" && note.dy === 30));
  assert.ok(scrolled.some((note) => note.kind === "scroll" && note.target.startsWith("nav#list") && note.top === 30));

  // The mouse leaving the page, then coming back to the same item (the list
  // is now scrolled by 30 pixels).
  await page.mouse.move(30, 30);
  await notes(page);
  await page.mouse.move(-20, -20);
  await page.mouse.move(30, 30);
  assert.deepEqual((await notes(page)).filter((note) => note.kind.startsWith("hover")).map((note) => note.kind + " " + (note.target ?? "")), [
    "hover lost ", 'hover a "Explain Flutter"',
  ]);

  // A page's own event is marked, and a field is named without its text.
  await page.evaluate(() => document.querySelector("#list a")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  const field = await page.locator("#field").boundingBox();
  await page.mouse.move(field!.x + 5, field!.y + 5);
  const other = await notes(page);
  assert.ok(other.some((note) => note.kind === "hover" && note.target === 'a "Provide URL"' && note.synthetic === true));
  assert.ok(other.some((note) => note.kind === "hover" && note.target === "input#field"));
  assert.ok(!JSON.stringify(other).includes("secret"));

  // Stopped, it notes nothing; run again in the same document, it starts again.
  await page.evaluate(() => (window as any).__relayTrace.stop());
  await page.mouse.move(10, 10);
  assert.deepEqual(await notes(page), []);
  await page.evaluate(run(true));
  assert.deepEqual((await notes(page)).map((note) => note.kind), ["trace start"]);
});

test("the trace names each key pressed and where it went, never one in a password field", async (t) => {
  const page = await open(t);
  await page.locator("#field").focus();
  await notes(page);

  await page.keyboard.press("Control+Shift+F");
  await page.keyboard.type("a ");
  await page.locator("#pin").focus();
  await page.keyboard.type("x");
  // A password field inside a shadow root, as a page's own component.
  await page.evaluate(() => {
    document.getElementById("host")!.attachShadow({ mode: "open" }).innerHTML = '<input type="password">';
  });
  await page.locator("#host input").focus();
  await page.keyboard.type("y");
  assert.deepEqual((await notes(page)).filter((note) => note.kind === "key"), [
    { kind: "key", key: "Ctrl+Shift+F", target: "input#field" },
    { kind: "key", key: "A", target: "input#field" },
    { kind: "key", key: "Space", target: "input#field" },
  ]);
});

test("the trace notes the page's own scrolling and where in its code it came from, only while on", async (t) => {
  const page = await open(t);
  await notes(page);
  // A string, so the named function keeps its name in the page's stack.
  // A second call on the same element within 100 ms is counted, not noted.
  await page.evaluate(`(() => {
    function keepInView() { document.getElementById("list").scrollTop = 50; }
    keepInView();
    document.getElementById("list").scrollTop = 60;
    document.querySelector("#list a").scrollIntoView();
    scrollTo(0, 0);
  })()`);
  const noted = await notes(page);
  const calls = noted.filter((note) => note.kind === "script scroll");
  assert.deepEqual(calls.map((note) => [note.method, note.target.split(" ")[0], note.value]), [
    ["scrollTop", "nav#list", "50"], ["scrollIntoView", "a", "[]"], ["scrollTo", "document", "[0,0]"],
  ]);
  assert.match(calls[0].stack.split(" < ")[0], /keepInView/, "the first frame is the page's own");
  const scroll = noted.find((note) => note.kind === "scroll" && note.target.startsWith("nav#list"));
  assert.ok(scroll.height > 120, "a scroll note gives the content's height");

  await page.evaluate(() => { document.getElementById("list")!.scrollTop = 0; });
  assert.equal((await notes(page)).find((note) => note.kind === "script scroll")?.skippedBefore, 1);

  // An editor's draft inside the named element is not read, nor are the
  // page's own getters on the options it passes.
  const getterReads = await page.evaluate(() => {
    const box = document.createElement("div");
    box.innerHTML = "<div contenteditable>private draft</div>";
    document.body.append(box);
    let reads = 0;
    box.scrollIntoView({ get block() { reads++; return "end" as const; }, behavior: "instant" });
    return reads;
  });
  const draft = (await notes(page)).find((note) => note.method === "scrollIntoView");
  assert.equal(draft.value, '[{"behavior":"instant"}]');
  assert.equal(getterReads, 1, "only the browser reads the getter");
  assert.ok(!JSON.stringify(draft).includes("private"));

  // Stopped, the page's own methods are back, and one the page replaced
  // meanwhile stays the page's.
  await page.evaluate(() => {
    const native = window.scrollBy;
    (window as any).pageScrollBy = window.scrollBy = function (...args: any[]) { return native.apply(this, args as any); };
    (window as any).__relayTrace.stop();
  });
  assert.deepEqual(await page.evaluate(() => [
    Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!.set!.toString().includes("[native code]"),
    Element.prototype.scrollIntoView.toString().includes("[native code]"),
    window.scrollTo.toString().includes("[native code]"),
    window.scrollBy === (window as any).pageScrollBy,
  ]), [true, true, true, true]);
});

test("a page whose properties hide the DOM's neither breaks nor stops the trace", async (t) => {
  const page = await open(t);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // A form's fields named like DOM properties are the form's properties.
  await page.evaluate(() => {
    document.body.insertAdjacentHTML("beforeend", `<form id="f" style="height:60px;overflow:auto">
      <input name="id"><input name="nodeName"><input name="nodeType"><input name="closest"><div style="height:400px"></div></form>`);
  });
  await notes(page);
  // Playwright's own locators read the hidden properties too.
  const form = await page.evaluate(() => {
    const box = Element.prototype.getBoundingClientRect.call(document.getElementById("f"));
    return { x: box.x, y: box.y };
  });
  await page.mouse.move(form.x + 150, form.y + 50);
  await page.evaluate(() => { document.getElementById("f")!.scrollTop = 40; });
  const first = await notes(page);
  await page.evaluate(() => { document.getElementById("f")!.scrollTop = 80; });
  const second = await notes(page);
  assert.deepEqual(errors, []);
  assert.ok(first.some((note) => note.kind === "scroll" && note.target === "form#f" && note.top === 40));
  assert.ok(second.some((note) => note.kind === "scroll" && note.top === 80), "later batches still go");
});

test("the light trace leaves the page's methods alone and notes presses and how much was typed, not what", async (t) => {
  const page = await open(t, false);
  const native = () => page.evaluate(() => [
    Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!.set!, Element.prototype.scrollIntoView, window.scrollTo,
    HTMLElement.prototype.focus,
  ].every((method) => method.toString().includes("[native code]")));
  assert.equal(await native(), true);
  await notes(page, 1200);

  await page.mouse.move(10, 10);
  await page.mouse.move(30, 70);
  await page.mouse.down();
  await page.mouse.up();
  const field = page.locator("#field");
  await field.focus();
  await page.keyboard.type("hidden");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Shift+F");
  await page.keyboard.type("x");
  await page.locator("#pin").focus();
  await page.keyboard.type("pin");
  const noted = (await notes(page, 1200)).filter((note) => note.kind !== "page focus" && note.kind !== "page blur");
  assert.deepEqual(noted, [
    { kind: "pointer", x: 10, y: 10, target: 'a "Provide URL"' },
    { kind: "pointer", x: 30, y: 70, state: "pressed", target: 'a "Explain Flutter"' },
    { kind: "key", key: "typed 6 characters", target: "input#field" },
    { kind: "key", key: "Enter", target: "input#field" },
    { kind: "key", key: "Ctrl+Shift+F", target: "input#field" },
    { kind: "key", key: "typed 1 character", target: "input#field" },
  ]);

  // The user starts a recording: the same document goes on in full, once.
  await page.evaluate(run(true));
  await page.evaluate(run(true));
  assert.equal(await native(), false);
  await field.focus();
  await page.keyboard.type("a");
  assert.deepEqual((await notes(page)).filter((note) => ["trace start", "key"].includes(note.kind)).map((note) => note.key ?? note.kind),
    ["trace start", "A"]);
  await page.evaluate(run(false));
  assert.equal(await native(), true);
});
