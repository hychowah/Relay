import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";

async function listen(server: Server) {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// Any site can open Relay's host page with a view of its choosing in the address.
test("the app host page frames only a web page on the app's own site", async (t) => {
  const hostPage = await readFile(new URL("../public/flutter-host.html", import.meta.url), "utf8");
  const host = createServer((_, response) => response.writeHead(200, { "Content-Type": "text/html" }).end(hostPage));
  const app = createServer((_, response) => response.writeHead(200, { "Content-Type": "text/html" }).end("<title>App</title>"));
  const hostOrigin = await listen(host);
  t.after(() => host.close());
  const appOrigin = await listen(app);
  t.after(() => app.close());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  async function open(view: Record<string, unknown>) {
    const page = await browser.newPage();
    await page.goto(`${hostOrigin}/flutter-host.html#${encodeURIComponent(JSON.stringify(view))}`);
    await page.waitForTimeout(300);
    const result = { title: await page.title(), frames: await page.locator("iframe").count() };
    await page.close();
    return result;
  }

  const run = "javascript:parent.document.title='ran'";
  for (const view of [
    { url: run, origin: appOrigin },
    { url: run, origin: "null", sandbox: "allow-scripts allow-same-origin" },
    { url: `${hostOrigin}/flutter-host.html`, origin: hostOrigin },
    { url: `${appOrigin}/_relay/view?token=t`, origin: "https://other.example" },
  ]) assert.deepEqual(await open(view), { title: "Relay app view", frames: 0 }, view.url);
  assert.deepEqual(await open({ url: `${appOrigin}/_relay/view?token=t`, origin: appOrigin }), { title: "Relay app view", frames: 1 });
});

// Android's touch notes tell a press the app's frame missed from one it got.
test("the app host page counts only presses on itself, not in the app's frame", async (t) => {
  const hostPage = await readFile(new URL("../public/flutter-host.html", import.meta.url), "utf8");
  const host = createServer((_, response) => response.writeHead(200, { "Content-Type": "text/html" }).end(hostPage));
  const app = createServer((_, response) => response.writeHead(200, { "Content-Type": "text/html" }).end("<title>App</title><body style=height:100vh>"));
  const hostOrigin = await listen(host);
  t.after(() => host.close());
  const appOrigin = await listen(app);
  t.after(() => app.close());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const view = { url: `${appOrigin}/_relay/view?token=t`, origin: appOrigin };
  await page.goto(`${hostOrigin}/flutter-host.html#${encodeURIComponent(JSON.stringify(view))}`);
  await page.frameLocator("iframe").locator("body").click();
  assert.equal(await page.evaluate("relayHostPresses"), 0);
  await page.evaluate("document.documentElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
  assert.equal(await page.evaluate("relayHostPresses"), 1);
});

test("the hosted Room bridge checks inside its own frame before allowing a screen image", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const host = "https://relay.test";
  const app = "https://room.test";
  await page.route(`${host}/flutter-host.html`, route => route.fulfill({ path: "public/flutter-host.html" }));
  await page.route(`${host}/app-bridge.js`, route => route.fulfill({ path: "public/app-bridge.js" }));
  await page.route(`${app}/_relay/view?**`, route => route.fulfill({ path: "examples/room-layout/index.html" }));
  await page.route(`${host}/login`, route => route.fulfill({ contentType: "text/html", body: '<input type="password">' }));
  await page.route(`${app}/login`, route => route.fulfill({ contentType: "text/html", body: '<input type="password">' }));
  await page.addInitScript(`window.RelayHost = {postMessage: raw => window.lastReply = JSON.parse(raw)}`);
  const view = { url: `${app}/_relay/view?token=t&parentOrigin=${host}`, origin: app, protocolVersion: 2 };
  await page.goto(`${host}/flutter-host.html#${encodeURIComponent(JSON.stringify(view))}`);
  await page.waitForFunction("window.lastReply?.type === 'relay.ready'", undefined, { timeout: 3000 });
  const check = async (id: string) => {
    await page.evaluate(`relayPresent({type:'relay.checkScreen', id:'${id}'})`);
    await page.waitForFunction(`window.lastReply?.id === '${id}'`, undefined, { timeout: 3000 });
    return page.evaluate("lastReply");
  };
  assert.deepEqual(await check("first"), { type: "relay.screenChecked", version: 2, token: "t", id: "first", allowed: true });
  await page.frames()[1].evaluate("document.body.appendChild(document.createElement('input')).type = 'password'");
  assert.equal((await check("second") as { allowed: boolean }).allowed, false);
  await page.frames()[1].evaluate(`new Promise(resolve => {
    const child = document.createElement('object');
    child.type = 'text/html';
    child.data = '/login';
    child.onload = () => resolve(true);
    document.querySelector('input').replaceWith(child);
  })`);
  assert.equal((await check("embedded") as { allowed: boolean }).allowed, false);

  const sealed = '<iframe inert sandbox="allow-scripts" srcdoc="<p>Moving picture</p>"></iframe>';
  const closed = sealed.replace(" inert", "");
  const otherSite = `<iframe inert src="${host}/login"></iframe>`;
  const cases: [name: string, html: string, allowed: boolean][] = [
    ["inert sealed frame", sealed, true],
    ["sealed frame without inert", closed, false],
    ["sealed frame inside an inert element", `<div inert>${closed}</div>`, false],
    ["inert login of another site", otherSite, false],
    ["inert frame that allows forms", sealed.replace("allow-scripts", "allow-scripts allow-forms"), false],
    ["inert frame of another site that keeps its origin", otherSite.replace("inert", 'inert sandbox="allow-scripts allow-same-origin"'), false],
    ["inert sealed frame beside a password field", `${sealed}<input type="password">`, false],
    ["inert frame it can read, with a password field", '<iframe inert src="/login"></iframe>', false],
  ];
  for (const [name, html, allowed] of cases) {
    const readable = await page.frames()[1].evaluate(`new Promise(resolve => {
      document.querySelector('object, #case').outerHTML = ${JSON.stringify(`<div id="case">${html}</div>`)};
      const frame = document.querySelector('#case iframe');
      frame.onload = () => resolve(frame.contentDocument !== null);
    })`);
    assert.equal(readable, html.includes('src="/login"'), name);
    assert.equal((await check(name) as { allowed: boolean }).allowed, allowed, name);
  }
});

test("Back in the hosted Room shows the whole room again, where there is nothing left to go back to", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const host = "https://relay.test";
  const app = "https://room.test";
  await page.route(`${host}/flutter-host.html`, route => route.fulfill({ path: "public/flutter-host.html" }));
  await page.route(`${host}/app-bridge.js`, route => route.fulfill({ path: "public/app-bridge.js" }));
  await page.route(`${app}/_relay/view?**`, route => route.fulfill({ path: "examples/room-layout/index.html" }));
  await page.addInitScript("window.sent = []; window.RelayHost = {postMessage: raw => window.sent.push(JSON.parse(raw))}");
  const view = { url: `${app}/_relay/view?token=t&parentOrigin=${host}`, origin: app, protocolVersion: 2 };
  await page.goto(`${host}/flutter-host.html#${encodeURIComponent(JSON.stringify(view))}`);
  await page.waitForFunction("sent.some(message => message.type === 'relay.ready')", undefined, { timeout: 3000 });
  const answers = "sent.filter(message => message.type === 'relay.canGoBack')";
  assert.deepEqual(await page.evaluate(answers), []);
  await page.frameLocator("iframe").getByRole("button", { name: "Work", exact: true }).click();
  await page.waitForFunction(`${answers}.length === 1`, undefined, { timeout: 3000 });
  assert.deepEqual(await page.evaluate(answers), [{ type: "relay.canGoBack", version: 2, token: "t", canGoBack: true }]);
  await page.evaluate("relayPresent({type: 'relay.goBack'})");
  await page.waitForFunction("sent.at(-1).type === 'relay.context' && sent.at(-1).context.state.zone === 'all'", undefined, { timeout: 3000 });
  assert.deepEqual(await page.evaluate(`${answers}.map(message => message.canGoBack)`), [true, false]);
});
