import type { RequestRule, RequestType, RuleSet } from "./filter-lists.ts";

/**
 * Writes a RuleSet as WebKit content-blocker lists (WKContentRuleList JSON):
 * one list for requests, one for hiding. WebKit applies an
 * `ignore-previous-rules` exception only to the rules before it in its own
 * list, so each list holds its rules first and their exceptions after. Each
 * list stays far below WebKit's limit of 150,000 rules with today's lists.
 */
export function webkitRules(set: RuleSet): string[] {
  const allowed = set.allowSites.map(domain);
  const requests: WebKitRule[] = [
    ...set.block.map((rule) => request(rule, { type: "block" })),
    ...set.allow.map((rule) => request(rule, { type: "ignore-previous-rules" })),
    ...(allowed.length ? [{ trigger: { "url-filter": ".*", "if-domain": allowed }, action: { type: "ignore-previous-rules" } }] : []),
    // A rule without types matches every load, the page's own address too;
    // the page itself is never blocked.
    { trigger: { "url-filter": ".*", "resource-type": ["document"], "load-context": ["top-frame"] }, action: { type: "ignore-previous-rules" } },
  ];
  const { generic, genericExcept, sites, noGeneric, noHiding } = set.hide;
  const hide = (selector: string) => ({ type: "css-display-none", selector });
  const unhidden = [...noHiding, ...set.allowSites].map(domain);
  const hiding: WebKitRule[] = [
    ...generic.map((selector) => ({
      trigger: {
        "url-filter": ".*",
        ...(Object.hasOwn(genericExcept, selector) && { "unless-domain": genericExcept[selector].map(domain) }),
      },
      action: hide(selector),
    })),
    ...(noGeneric.length ? [{ trigger: { "url-filter": ".*", "if-domain": noGeneric.map(domain) }, action: { type: "ignore-previous-rules" } }] : []),
    ...Object.entries(sites).flatMap(([site, selectors]) =>
      selectors.map((selector) => ({ trigger: { "url-filter": ".*", "if-domain": [domain(site)] }, action: hide(selector) }))),
    ...(unhidden.length ? [{ trigger: { "url-filter": ".*", "if-domain": unhidden }, action: { type: "ignore-previous-rules" } }] : []),
  ];
  return [requests, hiding].map((rules) => JSON.stringify(rules));
}

type WebKitRule = { trigger: Record<string, unknown>; action: Record<string, string> };

// WebKit names. A frame is a document loaded in a child frame. WebKit's
// "raw" covers every fetch, XHR and WebSocket, so ping and websocket take
// their own types: as "raw", EasyPrivacy's `*$ping,third-party` blocked every
// third-party fetch, such as the language files the Spotify player needs.
const resourceTypes: Record<RequestType, string> = {
  script: "script", image: "image", stylesheet: "style-sheet", font: "font", media: "media",
  xhr: "raw", websocket: "websocket", ping: "ping", frame: "document", other: "other",
};

function request(rule: RequestRule, action: Record<string, string>): WebKitRule {
  return {
    trigger: {
      "url-filter": urlFilter(rule.pattern),
      ...(rule.matchCase && { "url-filter-is-case-sensitive": true }),
      ...(rule.types && { "resource-type": [...new Set(rule.types.map((type) => resourceTypes[type]))] }),
      ...(rule.party && { "load-type": [rule.party === "first" ? "first-party" : "third-party"] }),
      ...(rule.sites && { "if-domain": rule.sites.map(domain) }),
      ...(rule.notSites && { "unless-domain": rule.notSites.map(domain) }),
    },
    action,
  };
}

// In WebKit's domain lists a leading `*` covers subdomains too.
const domain = (site: string) => `*${site}`;

const separator = "[^a-zA-Z0-9_.%-]";

/**
 * An Adblock Plus pattern as the regular-expression subset WebKit accepts,
 * which has no `|` alternatives: a trailing `^` (a separator or the end)
 * becomes "a separator and anything after it, or nothing".
 */
export function urlFilter(pattern: string): string {
  let start = "";
  let rest = pattern;
  if (rest.startsWith("||")) {
    start = "^[a-z][a-z0-9+.-]*://([^/:?#]*\\.)?";
    rest = rest.slice(2);
  } else if (rest.startsWith("|")) {
    start = "^";
    rest = rest.slice(1);
  }
  let end = "";
  if (rest.endsWith("|")) {
    end = "$";
    rest = rest.slice(0, -1);
  }
  if (!end && rest.endsWith("^")) {
    end = `(${separator}.*)?$`;
    rest = rest.slice(0, -1);
  }
  const body = [...rest].map((char) =>
    char === "*" ? ".*" : char === "^" ? separator : /[a-zA-Z0-9_%,=&;~@!'"<>:/-]/.test(char) ? char : `\\${char}`).join("");
  const filter = start + body + end;
  return filter.replace(/^(\.\*)+/, "") || ".*";
}
