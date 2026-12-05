import test from "node:test";
import assert from "node:assert/strict";
import { parseFilterLists, safeSelector } from "../server/filter-lists.ts";

const parse = (...lists: string[]) => parseFilterLists(lists.map((text, index) => ({ name: `list ${index}`, text })));

test("request rules keep their pattern, types, party and sites", () => {
  const set = parse([
    "[Adblock Plus 2.0]",
    "! a comment",
    "||ads.example^",
    "/banner/*$image,script,third-party",
    "|https://track.example/$xhr,domain=news.example|shop.example",
    "/Promo.js$match-case,~third-party,domain=~safe.example",
    "-ad-$~image,~script,~stylesheet,~font,~media,~xhr,~websocket,~ping,~other",
    "@@||ads.example/ok^$script",
  ].join("\n"));
  assert.deepEqual(set.block, [
    { pattern: "||ads.example^" },
    { pattern: "/banner/*", types: ["image", "script"], party: "third" },
    { pattern: "|https://track.example/", types: ["xhr"], sites: ["news.example", "shop.example"] },
    { pattern: "/Promo.js", matchCase: true, party: "first", notSites: ["safe.example"] },
    { pattern: "-ad-", types: ["frame"] },
  ]);
  assert.deepEqual(set.allow, [{ pattern: "||ads.example/ok^", types: ["script"] }]);
});

test("forms that run code, rewrite requests or need more than names are dropped", () => {
  const set = parse([
    "example.com##+js(set-constant, ads, false)",
    "example.com#%#window.ads = false",
    "example.com#$#body { color: red }",
    "example.com#?#div:has-text(Sponsored)",
    "example.com##^script:has-text(ads)",
    "example.com##.ad:style(display: block)",
    "example.com##div::before",
    "example.com##.a } body { background: url(https://x.example/leak) ",
    "/ads[0-9]+\\.js/",
    "||ads.example^$redirect=noop.js",
    "||ads.example^$csp=script-src 'none'",
    "||ads.example^$removeparam=utm",
    "||ads.example^$domain=example.*",
    "||ads.example^$domain=a.example|~b.a.example",
    "||ads.example^$domain=|",
    "*^*^*^*^*^*^*^*^~",
    `||${"a".repeat(300)}^`,
    "!#if env_safari",
    "||only-safari.example^",
    "!#endif",
    "!#include other.txt",
    `||${"a".repeat(2050)}^`,
  ].join("\n"));
  assert.deepEqual(set.block, []);
  assert.deepEqual(set.hide.sites, {});
  assert.deepEqual(set.hide.generic, []);
});

test("page rules are kept apart from request rules", () => {
  const set = parse([
    "||stake.example/*&clickId=$document",
    "||casino.example^$doc,third-party",
    "||pops.example^$popup,domain=stream.example",
    "||both.example^$popup,document",
    "@@||pops.example/ok^$popup",
    "||frames.example^$popup,subdocument",
    "||gone.example^$popup",
    "||gone.example^$popup,badfilter",
  ].join("\n"));
  assert.deepEqual(set.pages, {
    block: [{ pattern: "||stake.example/*&clickid=" }, { pattern: "||casino.example^", party: "third" }, { pattern: "||both.example^" }],
    popup: [{ pattern: "||pops.example^", sites: ["stream.example"] }],
    popupAllow: [{ pattern: "||pops.example/ok^" }],
  });
  assert.deepEqual([set.block, set.allow, set.allowSites], [[], [], []]);
});

test("a badfilter rule cancels its twin from any list", () => {
  const set = parse("||ads.example^$third-party,script\n||keep.example^\n@@||a.example^$generichide\n@@||b.example^$document",
    "||ads.example^$script,third-party,badfilter\n@@||a.example^$generichide,badfilter");
  assert.deepEqual(set.block.map((rule) => rule.pattern), ["||keep.example^"]);
  assert.deepEqual(set.hide.noGeneric, []);
  assert.deepEqual(set.allowSites, ["b.example"]);
});

test("hiding rules and their exceptions", () => {
  const set = parse([
    "##.ad-banner",
    "##.sponsor",
    "##.everywhere",
    "~safe.example##.promo",
    "~b.example##.ad-banner",
    "##.ad-banner",
    "~a.example##.both",
    "~b.example,~sub.a.example##.both",
    "news.example,blog.example##.news-ad",
    "news.example#@#.ad-banner",
    "blog.example#@#.news-ad",
    "#@#.everywhere",
    "ünï.example##.x",
    "@@||plain.example^$generichide",
    "@@||clean.example^$elemhide",
    "@@||trusted.example^$document",
    "@@||trusted.example/page$document",
  ].join("\n"));
  assert.deepEqual(set.hide.generic, [".ad-banner", ".sponsor", ".promo", ".both"]);
  // Shown only where every rule for a selector leaves the site out.
  assert.deepEqual(set.hide.genericExcept, { ".ad-banner": ["news.example"], ".promo": ["safe.example"], ".both": ["sub.a.example"] });
  assert.deepEqual(set.hide.sites, { "news.example": [".news-ad"], "xn--n-nga1b.example": [".x"] });
  assert.deepEqual(set.hide.noGeneric, ["plain.example"]);
  assert.deepEqual(set.hide.noHiding, ["clean.example"]);
  assert.deepEqual(set.allowSites, ["trusted.example"]);
});

test("a selector is safe only when it cannot break out of its rule", () => {
  for (const selector of ['div[id^="ad-"] > .x', "a:not(.b):nth-child(2n+1)", "div:has(> img[src*='ad'])", ".a, .b"]) {
    assert.equal(safeSelector(selector), true, selector);
  }
  for (const selector of [".a{color:red}", ".a;", "@import x", ".a\\7b", ".a /* x */", "div[style*='url(x)']",
    "div::after", ".a:hover", ".a}", "div } .b", '[title="x]', ".a)", "+ .x", "div:has-text(ad)", "a\u0000"]) {
    assert.equal(safeSelector(selector), false, selector);
  }
});
