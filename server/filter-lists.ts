import { domainToASCII } from "node:url";

/**
 * Reads ad-blocking filter lists (EasyList, EasyPrivacy, uBlock filters: the
 * syntax Adblock Plus and uBlock Origin share) into a RuleSet. This is the
 * only code that reads list text. Lists are third-party input nobody vouches
 * for, so it keeps only the forms below and drops every other line; nothing it
 * keeps can run in a page or add style beyond hiding an element.
 *
 * Kept:
 * - Request rules `pattern$options` and exceptions `@@pattern$options`, with
 *   the options listed in `optionTypes` and `third-party`/`3p`, `first-party`/
 *   `1p` (and their `~` forms), `domain=`/`from=`, `match-case`, `badfilter`;
 *   `important` is read and ignored, which can only weaken a rule.
 * - Page rules, for the page a tab itself loads (see `PageRules`): `$document`
 *   or `$doc` (any tab), `$popup` (a new tab a page opens) and exceptions
 *   `@@pattern$popup`, with the options above but no request types.
 * - Exceptions `@@||site^$document` (no blocking at all on that site),
 *   `$elemhide`/`$ehide` (no hiding) and `$generichide`/`$ghide` (only the
 *   site's own hiding rules).
 * - Element hiding `sites##selector` and its exceptions `sites#@#selector`,
 *   for selectors `safeSelector` accepts.
 *
 * Dropped: scriptlets and every other injected form (`##+js`, `#%#`, `#$#`,
 * `#?#`, `##^`), regular-expression patterns, `$redirect`, `$csp`,
 * `$replace`, `$removeparam` and every other option, narrower `@@…$document`
 * exceptions, a page option mixed with request types, entity domains
 * (`example.*`), `!#if` blocks, and lines over 2,048 characters. The
 * service puts each `!#include`d file in its list's text (ad-block.ts).
 */
export interface RuleSet {
  /** Requests to refuse, unless an `allow` rule matches too. */
  block: RequestRule[];
  allow: RequestRule[];
  /** Sites where nothing is blocked or hidden. */
  allowSites: string[];
  pages: PageRules;
  // The Records below are keyed by selectors and sites from the lists, such
  // as `constructor`: read them only by their own keys (Object.hasOwn).
  hide: {
    /** Selectors hidden on every site... */
    generic: string[];
    /** ...except on these sites, per selector. */
    genericExcept: Record<string, string[]>;
    /** Selectors hidden only on a site. */
    sites: Record<string, string[]>;
    /** Sites that take only their own selectors, none of `generic`. */
    noGeneric: string[];
    /** Sites where nothing is hidden. */
    noHiding: string[];
  };
}

/**
 * Rules for the page a tab itself loads (its main frame), never for what a
 * page loads. Their `sites`, `notSites` and `party` name the page that sends
 * the tab there: its current page, or for a new tab the page that opened it.
 * `allowSites` lets these off too.
 */
export interface PageRules {
  /** Pages no tab may load: `$document`, `$doc`. */
  block: RequestRule[];
  /** Pages a page may not open in a new tab, nor that tab move to in its first seconds: `$popup`. */
  popup: RequestRule[];
  /** Exceptions to `popup`: `@@pattern$popup`. */
  popupAllow: RequestRule[];
}

/**
 * A request rule, or a page rule (`PageRules`), which has no `types`.
 *
 * `pattern` is an Adblock Plus address pattern: `||` matches the start of a
 * host or one of its subdomains, a leading `|` the address's start and a
 * trailing `|` its end, `*` any text and `^` a separator (any character but
 * a letter, digit or `_-.%`, or the address's end). It is in
 * lower case unless `matchCase`. Without `types` a rule matches every
 * request a page makes, frames included, but never the page itself.
 * `sites` and `notSites` name the page's site (lower-case ASCII host, which
 * covers its subdomains); a rule has at most one of them.
 */
export interface RequestRule {
  pattern: string;
  matchCase?: true;
  types?: RequestType[];
  party?: "first" | "third";
  sites?: string[];
  notSites?: string[];
}

export type RequestType =
  | "script" | "image" | "stylesheet" | "font" | "media" | "xhr" | "websocket" | "ping" | "frame" | "other";

const optionTypes: Record<string, RequestType> = {
  script: "script", image: "image", stylesheet: "stylesheet", css: "stylesheet", font: "font",
  media: "media", xmlhttprequest: "xhr", xhr: "xhr", websocket: "websocket", ping: "ping",
  beacon: "ping", subdocument: "frame", frame: "frame", object: "other", other: "other",
};
const allTypes = [...new Set(Object.values(optionTypes))];

// The pseudo-classes a hiding selector may use; all are plain CSS that
// browsers match themselves. Others, such as uBlock's `:has-text()`, need
// code to run in the page.
const pseudoClasses = new Set([
  "not", "has", "is", "where", "empty", "first-child", "last-child", "only-child",
  "first-of-type", "last-of-type", "only-of-type", "nth-child", "nth-last-child",
  "nth-of-type", "nth-last-of-type",
]);

/**
 * Whether a hiding selector is plain CSS that cannot break out of the rule
 * it is put in: no braces, semicolons, at-rules, escapes, comments, `url(`
 * or pseudo-elements, balanced quotes, brackets and parentheses, and only
 * `pseudoClasses`. Browsers still check its grammar; one they refuse is
 * skipped on its own.
 */
export function safeSelector(selector: string): boolean {
  if (!selector || selector.length > 1000 || /[{};@\\\u0000-\u001f\u007f]|\/\*|url\(|::/i.test(selector)) return false;
  if (/^[\s+>~,^]/.test(selector)) return false;
  const closing: string[] = [];
  let quote = "";
  for (let i = 0; i < selector.length; i++) {
    const char = selector[i];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[" || char === "(") {
      closing.push(char === "[" ? "]" : ")");
    } else if (char === "]" || char === ")") {
      if (closing.pop() !== char) return false;
    } else if (char === ":" && closing.at(-1) !== "]") {
      const name = /^[a-z-]+/i.exec(selector.slice(i + 1))?.[0].toLowerCase();
      if (!name || !pseudoClasses.has(name)) return false;
    }
  }
  return !quote && closing.length === 0;
}

/** Reads every list into one RuleSet, so one list's exceptions apply to the others' rules. */
export function parseFilterLists(lists: { name: string; text: string }[]): RuleSet {
  const requests: Extract<ParsedRequest, { rule: RequestRule }>[] = [];
  const badKeys = new Set<string>(), badPages = new Set<string>();
  const allowSites = new Set<string>(), noGeneric = new Set<string>(), noHiding = new Set<string>();
  const generic = new Set<string>();
  const sites = new Map<string, Set<string>>();
  // Sites a `~site##selector` rule leaves out; an unrestricted `##selector`
  // from any list hides it there too.
  const notOn = new Map<string, string[][]>();
  const unrestricted = new Set<string>();
  const genericExcept = new Map<string, Set<string>>();
  const unhidden = new Set<string>();
  const unhiddenOn: [string, string[]][] = [];
  const pages = { document: allowSites, elemhide: noHiding, generichide: noGeneric };

  for (const { text } of lists) {
    let skipping = 0;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("!#if")) { skipping++; continue; }
      if (line.startsWith("!#endif")) { skipping = Math.max(0, skipping - 1); continue; }
      if (skipping || !line || line.length > 2048 || line.startsWith("!") || line.startsWith("[")) continue;

      const cosmetic = /^([^#]*?)#(@?)#(.+)$/.exec(line);
      if (cosmetic) {
        const [, siteText, except, selector] = cosmetic;
        if (selector.startsWith("+js") || !safeSelector(selector)) continue;
        const on = siteList(siteText);
        if (!on) continue;
        if (except) {
          if (on.sites.length) unhiddenOn.push([selector, on.sites]);
          else if (!on.notSites.length) unhidden.add(selector);
        } else if (on.sites.length) {
          for (const site of on.sites) add(sites, site, selector);
        } else {
          generic.add(selector);
          if (!on.notSites.length) unrestricted.add(selector);
          if (on.notSites.length) notOn.set(selector, [...notOn.get(selector) ?? [], on.notSites]);
        }
        continue;
      }
      // Other `#?#`, `#$#`, `#%#` and `#@...#` forms run code or change style.
      if (/#@?[?$%]#/.test(line)) continue;

      const parsed = requestRule(line);
      if (!parsed) continue;
      if ("bad" in parsed) badKeys.add(parsed.bad);
      else if ("site" in parsed) {
        if (parsed.badfilter) badPages.add(`${parsed.kind} ${parsed.site}`);
        else pages[parsed.kind].add(parsed.site);
      } else requests.push(parsed);
    }
  }

  for (const key of badPages) {
    const [kind, site] = key.split(" ") as [keyof typeof pages, string];
    pages[kind].delete(site);
  }
  for (const [selector, rules] of notOn) {
    if (unrestricted.has(selector)) continue;
    const leftOut = (site: string) => rules.every((notSites) => notSites.some((other) => site === other || site.endsWith(`.${other}`)));
    for (const site of new Set(rules.flat())) if (leftOut(site)) add(genericExcept, selector, site);
  }
  for (const selector of unhidden) generic.delete(selector);
  for (const selectors of sites.values()) {
    for (const selector of selectors) if (unhidden.has(selector)) selectors.delete(selector);
  }
  for (const [selector, on] of unhiddenOn) {
    for (const site of on) {
      sites.get(site)?.delete(selector);
      if (generic.has(selector)) add(genericExcept, selector, site);
    }
  }
  const kept = requests.filter(({ key }) => !badKeys.has(key));
  const rules = (allow: boolean, page?: "document" | "popup") =>
    kept.filter((rule) => rule.allow === allow && rule.page === page).map(({ rule }) => rule);
  return {
    block: rules(false),
    allow: rules(true),
    allowSites: [...allowSites],
    pages: { block: rules(false, "document"), popup: rules(false, "popup"), popupAllow: rules(true, "popup") },
    hide: {
      generic: [...generic],
      genericExcept: Object.fromEntries([...genericExcept].filter(([selector]) => generic.has(selector)).map(([selector, on]) => [selector, [...on]])),
      sites: Object.fromEntries([...sites].filter(([, selectors]) => selectors.size).map(([site, selectors]) => [site, [...selectors]])),
      noGeneric: [...noGeneric],
      noHiding: [...noHiding],
    },
  };
}

type ParsedRequest =
  | { key: string; allow: boolean; page?: "document" | "popup"; rule: RequestRule }
  | { bad: string }
  | { kind: "document" | "elemhide" | "generichide"; site: string; badfilter: boolean };

function requestRule(line: string): ParsedRequest | undefined {
  const allow = line.startsWith("@@");
  const body = allow ? line.slice(2) : line;
  const dollar = body.lastIndexOf("$");
  let pattern = dollar < 0 ? body : body.slice(0, dollar);
  const options = dollar < 0 ? [] : body.slice(dollar + 1).split(",");
  if (/^\/.*\/$/.test(pattern) || !/^[\x21-\x7e]*$/.test(pattern)) return;
  // Each wildcard can multiply the work of matching an address; no rule of
  // today's lists has more than 4 or passes 135 characters.
  if (pattern.length > 256 || (pattern.match(/[*^]/g)?.length ?? 0) > 4) return;

  const rule: RequestRule = { pattern: "" };
  const types = new Set<RequestType>(), notTypes = new Set<RequestType>();
  let page: "document" | "elemhide" | "generichide" | undefined;
  // A page rule's kind: a rule for both a popup and any page is a page rule.
  let loads: "document" | "popup" | undefined;
  let bad = false;
  for (const option of options) {
    const [name, value] = option.split("=", 2);
    const negated = name.startsWith("~");
    const bare = negated ? name.slice(1) : name;
    if (optionTypes[bare]) (negated ? notTypes : types).add(optionTypes[bare]);
    else if (bare === "third-party" || bare === "3p") rule.party = negated ? "first" : "third";
    else if (bare === "first-party" || bare === "1p") rule.party = negated ? "third" : "first";
    else if ((name === "domain" || name === "from") && value) {
      const on = siteList(value.replaceAll("|", ","));
      if (!on || (!on.sites.length && !on.notSites.length)) return;
      if (on.sites.length) rule.sites = on.sites;
      else rule.notSites = on.notSites;
    } else if (name === "match-case") rule.matchCase = true;
    else if (name === "important") continue;
    else if (name === "badfilter") bad = true;
    else if (allow && (name === "document" || name === "doc")) page = "document";
    else if (name === "document" || name === "doc") loads = "document";
    else if (name === "popup") loads ??= "popup";
    else if (allow && (name === "elemhide" || name === "ehide")) page = "elemhide";
    else if (allow && (name === "generichide" || name === "ghide")) page = "generichide";
    else return;
  }
  if (page) {
    // Only a whole site can be let off; a narrower exception is dropped.
    const site = /^\|\|([a-z0-9.-]+)\^?\|?$/i.exec(pattern)?.[1];
    if (!site || types.size || notTypes.size || rule.sites || rule.notSites || rule.party) return;
    const ascii = siteName(site);
    return ascii ? { kind: page, site: ascii, badfilter: bad } : undefined;
  }
  if (loads && (types.size || notTypes.size)) return;
  if (types.size || notTypes.size) {
    const chosen = (types.size ? [...types] : allTypes).filter((type) => !notTypes.has(type));
    if (!chosen.length) return;
    rule.types = chosen;
  }
  if (!rule.matchCase) pattern = pattern.toLowerCase();
  rule.pattern = pattern;
  // A badfilter rule cancels the rule written the same way without it.
  const key = `${allow ? "@@" : ""}${pattern}$${options.filter((option) => option !== "badfilter").sort().join(",")}`;
  return bad ? { bad: key } : { key, allow, ...(loads && { page: loads }), rule };
}

// A list of sites as rules write them: `a.com,~b.a.com`. A list that names
// sites to include and to leave out at once, or a site Relay cannot match by
// name (`example.*`), drops the rule.
function siteList(text: string): { sites: string[]; notSites: string[] } | undefined {
  const sites: string[] = [], notSites: string[] = [];
  for (const entry of text.split(",").map((item) => item.trim()).filter(Boolean)) {
    const negated = entry.startsWith("~");
    const site = siteName(negated ? entry.slice(1) : entry);
    if (!site) return;
    (negated ? notSites : sites).push(site);
  }
  if (sites.length && notSites.length) return;
  return { sites, notSites };
}

function siteName(text: string): string | undefined {
  const ascii = domainToASCII(text.toLowerCase());
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(ascii) && ascii.length <= 253 ? ascii : undefined;
}

function add(map: Map<string, Set<string>>, key: string, value: string) {
  let values = map.get(key);
  if (!values) map.set(key, values = new Set());
  values.add(value);
}
