import test from "node:test";
import assert from "node:assert/strict";
import { parseFilterLists } from "../server/filter-lists.ts";
import { urlFilter, webkitRules } from "../server/webkit-rules.ts";

const matches = (pattern: string, url: string) => new RegExp(urlFilter(pattern), "i").test(url);

test("address patterns become WebKit regular expressions with the same matches", () => {
  assert.equal(matches("||ads.example^", "https://ads.example/x.js"), true);
  assert.equal(matches("||ads.example^", "https://cdn.ads.example:8443/"), true);
  assert.equal(matches("||ads.example^", "https://ads.example"), true);
  assert.equal(matches("||ads.example^", "https://notads.example/"), false);
  assert.equal(matches("||ads.example^", "https://ads.example.com/"), false);
  assert.equal(matches("||ads.example^", "https://site.example/?u=ads.example"), false);
  assert.equal(matches("/banner/*.gif", "https://a.example/banner/top.gif"), true);
  assert.equal(matches("|https://a.example/ad.js|", "https://a.example/ad.js?x"), false);
  assert.equal(matches("ad.js^x", "https://a.example/ad.js?x"), true);
  assert.equal(matches("a.b+c(d)", "https://x.example/aXb+c(d)"), false);
  assert.equal(matches("a.b+c(d)", "https://x.example/a.b+c(d)"), true);
  assert.doesNotThrow(() => new RegExp(urlFilter("*")));
  assert.doesNotMatch(urlFilter("||a.example^*ads|"), /\|/);
});

test("selectors named like object members are plain selectors", () => {
  const set = parseFilterLists([{ name: "list", text: "! list\n##constructor\n##toString\n##__proto__\n~a.example##hasOwnProperty" }]);
  assert.deepEqual(set.hide.generic, ["constructor", "toString", "__proto__", "hasOwnProperty"]);
  const hiding = JSON.parse(webkitRules(set)[1]);
  assert.deepEqual(hiding.map((rule: { trigger: Record<string, unknown> }) => rule.trigger["unless-domain"]),
    [undefined, undefined, undefined, ["*a.example"]]);
});

test("each list puts its exceptions after the rules they undo and never blocks the page itself", () => {
  const set = parseFilterLists([{ name: "list", text: [
    "||ads.example^$script,third-party,domain=news.example",
    "@@||ads.example/ok^",
    "@@||trusted.example^$document",
    "##.ad",
    "news.example##.news-ad",
    "~safe.example##.promo",
    "@@||plain.example^$generichide",
  ].join("\n") }]);
  const [requests, hiding] = webkitRules(set).map((list) => JSON.parse(list));
  assert.deepEqual(requests, [
    { trigger: { "url-filter": urlFilter("||ads.example^"), "resource-type": ["script"], "load-type": ["third-party"], "if-domain": ["*news.example"] }, action: { type: "block" } },
    { trigger: { "url-filter": urlFilter("||ads.example/ok^") }, action: { type: "ignore-previous-rules" } },
    { trigger: { "url-filter": ".*", "if-domain": ["*trusted.example"] }, action: { type: "ignore-previous-rules" } },
    { trigger: { "url-filter": ".*", "resource-type": ["document"], "load-context": ["top-frame"] }, action: { type: "ignore-previous-rules" } },
  ]);
  assert.deepEqual(hiding, [
    { trigger: { "url-filter": ".*" }, action: { type: "css-display-none", selector: ".ad" } },
    { trigger: { "url-filter": ".*", "unless-domain": ["*safe.example"] }, action: { type: "css-display-none", selector: ".promo" } },
    { trigger: { "url-filter": ".*", "if-domain": ["*plain.example"] }, action: { type: "ignore-previous-rules" } },
    { trigger: { "url-filter": ".*", "if-domain": ["*news.example"] }, action: { type: "css-display-none", selector: ".news-ad" } },
    { trigger: { "url-filter": ".*", "if-domain": ["*trusted.example"] }, action: { type: "ignore-previous-rules" } },
  ]);
});

test("a ping or websocket rule does not block other fetches", () => {
  const set = parseFilterLists([{ name: "list", text: "*$ping,third-party\n||ws.example^$websocket\n||api.example^$xmlhttprequest" }]);
  const [requests] = webkitRules(set).map((list) => JSON.parse(list));
  assert.deepEqual(requests.slice(0, 3).map((rule: { trigger: Record<string, unknown> }) => rule.trigger["resource-type"]),
    [["ping"], ["websocket"], ["raw"]]);
});
