// Desktop only (Windows). Hides ad elements in a Browser page and each of its
// frames, at the start of every document; on the Mac WebKit hides them
// itself. Relay puts in the rules as a JSON string below (RuleSet.hidingData
// in rule_set.dart), read as plain data: selectors and sites from the lists,
// such as `__proto__`, are only ever looked up as their own keys. Each
// selector only ever gets `display: none`: selectors go into a style sheet
// in groups through insertRule, which takes exactly one rule, so none can
// add another; a group the browser refuses is tried again one selector at a
// time, and only the selector it refuses is skipped.
(() => {
  const data = JSON.parse(RELAY_DATA);
  const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);
  const on = (host, sites) => sites.some((site) => host === site || host.endsWith(`.${site}`));
  const host = location.hostname.toLowerCase();
  // The tab's page decides whether blocking is on; a frame of another site
  // still knows the page's address from its ancestors.
  const origins = location.ancestorOrigins;
  let top = host;
  try { if (origins?.length) top = new URL(origins[origins.length - 1]).hostname.toLowerCase(); } catch {}
  if (on(top, data.off) || on(top, data.allowSites) || on(host, data.noHiding)) return;

  const selectors = on(host, data.noGeneric) ? [] : data.generic.filter(
    (selector) => !on(host, own(data.genericExcept, selector) ?? []));
  for (const [site, list] of Object.entries(data.sites)) {
    if (on(host, [site])) selectors.push(...list);
  }
  if (!selectors.length) return;

  const sheet = new CSSStyleSheet();
  const add = (list) => {
    try {
      sheet.insertRule(`${list.join(",")}{display:none!important}`, sheet.cssRules.length);
    } catch {
      // One selector the browser does not know refuses the whole group.
      if (list.length > 1) for (const selector of list) add([selector]);
    }
  };
  for (let i = 0; i < selectors.length; i += 64) add(selectors.slice(i, i + 64));
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
})();
