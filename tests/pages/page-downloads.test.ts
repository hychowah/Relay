import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";

const script = await readFile(new URL("../../flutter/assets/page_downloads.js", import.meta.url), "utf8");

test("the page names the downloads it starts itself and hands over the files it made", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("https://files.test/**", (route) => route.fulfill(
    new URL(route.request().url()).pathname.startsWith("/file")
      ? { contentType: "application/pdf", headers: { "Content-Disposition": "attachment" }, body: "pdf" }
      // A strict page: a fetch of its own blob: address would be refused.
      : { contentType: "text/html", headers: { "Content-Security-Policy": "connect-src 'none'" }, body: "<iframe src=/frame></iframe>" }));
  await page.addInitScript("window.replies = []; window.RelayBrowser = { postMessage: (m) => replies.push(JSON.parse(m.slice(6))) };");
  await page.addInitScript(script);
  await page.goto("https://files.test/");

  const ask = async (method: string, ...args: unknown[]) => {
    await page.evaluate(([method, args]) => {
      (window as any).replies.length = 0;
      (window as any)[Symbol.for("relay.downloads")][method as string]("r1", ...(args as unknown[]));
    }, [method, args] as const);
    await page.waitForFunction(() => (window as any).replies.length);
    const reply = await page.evaluate(() => (window as any).replies[0]);
    assert.equal(reply.id, "r1");
    return reply;
  };
  const click = (where: { evaluate: typeof page.evaluate }, href: string, name: string) => where.evaluate(([href, name]) => {
    const link = document.createElement("a");
    link.href = href;
    link.download = name;
    link.click();
  }, [href, name] as const);

  // As ChatGPT saves a file: the address is gone before Relay can ask.
  const url = await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([new Uint8Array([0, 1, 254, 255])]));
    link.download = "notes.md";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
    return link.href;
  });
  await page.waitForTimeout(50);
  const { data } = await ask("take", url);
  assert.deepEqual([data.name, data.size], ["notes.md", 4]);
  assert.deepEqual((await ask("read", data.file, 0, 3)).data, { base64: Buffer.from([0, 1, 254]).toString("base64") });
  assert.deepEqual((await ask("read", data.file, 3, 4)).data, { base64: Buffer.from([255]).toString("base64") });
  assert.ok((await ask("read", data.file, 0, 4)).error, "the last piece let go of the file");
  assert.deepEqual((await ask("take", url)).data, {}, "one click is one download");

  await click(page, "/file?a", "report.pdf");
  assert.deepEqual((await ask("take", "https://files.test/file?a")).data, { name: "report.pdf" });
  await click(page, "/file?latest", "");
  assert.deepEqual((await ask("take", "https://files.test/file/v2")).data, { name: "" }, "redirected within the site");

  await click(page, "/file?slow", "slow.pdf");
  await page.evaluate(() => {
    const form = document.createElement("form");
    form.method = "post";
    form.action = "/file?form";
    document.body.append(form);
    form.submit();
  });
  await page.waitForTimeout(50);
  assert.deepEqual((await ask("take", "https://files.test/file?form")).data, {}, "a form's file is no link's");

  await click(page.frames()[1] as never, "/file?frame", "ad.pdf");
  assert.deepEqual((await ask("take", "https://files.test/file?frame")).data, {});
});
