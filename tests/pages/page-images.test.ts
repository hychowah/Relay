import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { crc32, deflateSync } from "node:zlib";
import { chromium, type Page } from "playwright";

// The Flutter Browser tab's image script, run in headless Chromium as a
// stand-in for WKWebView and WebView2, called the way web_page.dart calls it.
const script = await readFile(new URL("../../flutter/assets/page_images.js", import.meta.url), "utf8");

// A grey PNG of the given size.
function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let row = 0; row < height; row++) rows[row * (width + 1)] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const photo = png(120, 90);
const strict = "default-src 'self'; img-src * data: blob:; connect-src http://api.page.test; script-src 'self' 'unsafe-inline'";

// A real server, since Playwright's own answers skip CORS: the page comes
// from 127.0.0.1 and another site's images from localhost.
async function open(t: test.TestContext, body: string, csp = "") {
  const server = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    if (path.endsWith(".png")) {
      response.writeHead(200, { "Content-Type": "image/png", ...(path.includes("shared") ? { "Access-Control-Allow-Origin": "*" } : {}) });
      return response.end(photo);
    }
    if (path === "/c.svg") {
      response.writeHead(200, { "Content-Type": "image/svg+xml" });
      return response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90"/></svg>`);
    }
    if (path === "/missing.jpg") {
      response.writeHead(404);
      return response.end();
    }
    response.writeHead(200, { "Content-Type": "text/html", ...(csp ? { "Content-Security-Policy": csp } : {}) });
    response.end(`<!doctype html><title>Images</title>${body.replaceAll("OTHER", `http://localhost:${port}`)}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  // As text: the test's compiler would wrap a function's names in a helper
  // the page does not have.
  await page.addInitScript("window.RelayBrowser = { postMessage: (message) => (window.replies ??= []).push(message) };");
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  return page;
}

const list = (page: Page) => page.evaluate(`(${script})("list")`) as Promise<
  { id: string; alt: string; width: number; height: number; inView: boolean }[]>;

let copies = 0;
async function copy(page: Page, id: string, largest = 10 * 1024 * 1024) {
  const reply = `copy-${++copies}`;
  await page.evaluate(`(${script})("copy", ${JSON.stringify({ id, reply, largest })})`);
  const message = await page.waitForFunction((reply) => ((window as any).replies ?? [])
    .find((message: string) => message.startsWith("reply:") && JSON.parse(message.slice(6)).id === reply), reply);
  return JSON.parse(String(await message.jsonValue()).slice(6));
}

test("a read lists the images a person can see, in view first, under ids that last as long as the document", async (t) => {
  const page = await open(t, `<div style="height:700px"><img alt=" A  photo " src="/a.png"></div>
    <img src="/below.png">
    <img src="/small.png" style="width:20px;height:20px">
    <img src="/missing.jpg" style="width:100px;height:100px">
    <img src="/hidden.png" style="visibility:hidden">
    <img src="/clear.png" style="opacity:0">
    <img src="/none.png" style="display:none">
    <div id=host></div>
    <script>document.getElementById("host").attachShadow({mode: "open"}).innerHTML = '<img src="/shadow.png">';</script>`);
  await page.waitForFunction(() => (document.getElementById("host")!.shadowRoot!.querySelector("img") as HTMLImageElement).complete);
  const images = await list(page);
  assert.deepEqual(images.map((image) => image.inView), [true, false, false]);
  assert.deepEqual(images[0], { id: images[0].id, alt: "A photo", width: 120, height: 90, inView: true });
  assert.deepEqual((await list(page)).map((image) => image.id), images.map((image) => image.id));
  assert.equal(new Set(images.map((image) => image.id)).size, 3);
  await page.goto(page.url() + "again");
  assert.match((await copy(page, images[0].id)).error, /no longer on the page/);
});

test("a copy gives the image's own file, or its pixels when the page's rules refuse the fetch", async (t) => {
  const page = await open(t, `<img id=same src="/a.png"><img id=data src="data:image/png;base64,${photo.toString("base64")}">
    <img id=blob><img id=shared crossorigin=anonymous src="OTHER/shared.png"><img id=other src="OTHER/other.png">`);
  await page.evaluate(async () => {
    const img = document.getElementById("blob") as HTMLImageElement;
    img.src = URL.createObjectURL(await (await fetch("/b.png")).blob());
    await img.decode();
  });
  const images = await list(page);
  assert.equal(images.length, 5);
  const [same, data, blob, shared, other] = await Promise.all(images.map((image) => copy(page, image.id)));
  for (const answer of [same, data, blob, shared])
    assert.deepEqual(Buffer.from(answer.data.base64, "base64"), photo);
  assert.equal(same.data.url, new URL("/a.png", page.url()).href);
  assert.equal(same.data.drawn, undefined);
  assert.match(other.data.fetch, /^http:\/\/localhost:\d+\/other\.png$/, "Another site's image without CORS is left to Relay");
  assert.deepEqual(Object.keys(other.data), ["fetch"]);
  assert.match((await copy(page, images[0].id, 100)).error, /larger than 0 MB/);
});

for (const [name, body, csp] of [["on a page whose CSP refuses the fetch", `<img src="/a.png">`, strict],
  ["for an SVG, which Relay does not copy as it is", `<img src="/c.svg">`, ""]]) test(`${name}, a copy is a PNG of the pixels`, async (t) => {
  const page = await open(t, body, csp);
  const [image] = await list(page);
  const answer = await copy(page, image.id);
  assert.equal(answer.data.drawn, true);
  const bytes = Buffer.from(answer.data.base64, "base64");
  assert.equal(bytes.toString("latin1", 1, 4), "PNG");
  assert.equal(bytes.readUInt32BE(16), 120);
  assert.equal(bytes.readUInt32BE(20), 90);
});
