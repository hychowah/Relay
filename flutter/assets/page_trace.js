// Notes what a Browser tab's page sees of the mouse and scrolling, which
// Relay cannot see from outside the page (WebKit gets the mouse from macOS
// directly), and sends the notes to Relay in small batches for a bug report.
// Relay runs this function in each loaded document it traces, and calls
// `__relayTrace.stop()` when that ends. The page's focus, size and visibility
// are noted too: a web view that the window removes and adds back would
// change them.
//
// The trace is `full` in a recording the user started. Otherwise it runs all
// the time, so it is light: it leaves the page's own methods alone, notes the
// mouse at most once a second and at each press, and counts the characters
// typed instead of naming them.
//
// A note says which element was involved by its tag, id, role, label or
// first few words. In the full trace each key pressed is noted by name, so
// typed text can be read back from the notes. No key is noted in an input[type=password], which the
// trace cannot see inside a closed shadow root. The text already in fields
// and editable elements is never read. See docs/development.md for what a
// name can still contain.
((full) => {
  if (window.__relayTrace) return window.__relayTrace.start(full);
  const words = 40, jump = 40;
  // Whether the trace is on, and which: "full" or "light".
  let on = null, queue = [], timer = null, typing = null;
  let moved = null, sampledAt = 0, hovered = null, wheel = null;
  const scrolled = new Map();

  // A page's own properties can hide the DOM's: a form's input named "id"
  // is the form's `id`. Elements are read through the DOM's own methods, and
  // a name that still cannot be read is "?", so the trace never throws.
  const dom = (owner, name) => Object.getOwnPropertyDescriptor(owner, name);
  const nodeName = dom(Node.prototype, "nodeName").get, parentOf = dom(Node.prototype, "parentElement").get;
  const nodeType = dom(Node.prototype, "nodeType").get;
  const { getAttribute, matches, closest } = Element.prototype;
  const editable = "input, textarea, select, [contenteditable]:not([contenteditable=false]), [contenteditable]:not([contenteditable=false]) *";

  // The first few words of an element's text, read without layout.
  function text(element) {
    if (matches.call(element, editable)) return "";
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let found = "";
    for (let node; found.length < words && (node = walker.nextNode());) {
      // A field or editor inside the element, such as a chat's draft, too.
      const parent = parentOf.call(node);
      if (!parent || matches.call(parent, `script, style, noscript, ${editable}`)) continue;
      found = `${found} ${node.data}`.replace(/\s+/g, " ");
    }
    return found.trim().slice(0, words);
  }

  function describe(target) {
    try {
      if (target === document || target === window) return "document";
      const element = nodeType.call(target) === 1 ? target : parentOf.call(target);
      if (!element) return "?";
      const id = getAttribute.call(element, "id"), role = getAttribute.call(element, "role");
      const name = getAttribute.call(element, "aria-label")?.slice(0, words) || text(element);
      return nodeName.call(element).toLowerCase() + (id ? `#${id.slice(0, words)}` : "")
        + (role ? `[role=${role.slice(0, words)}]` : "") + (name ? ` "${name}"` : "");
    } catch (_) {
      return "?";
    }
  }

  // The control or item under the pointer rather than a span inside it, so
  // moving within one link or row notes nothing.
  function item(target) {
    try {
      return closest.call(target, "a, button, input, textarea, select, label, summary, li, [role], [tabindex], [contenteditable]") ?? target;
    } catch (_) {
      return target;
    }
  }

  // An event a page's script made, not the user, is marked synthetic. A note
  // of something gathered over a batch gives the time it last happened.
  const push = (kind, fields = {}, event) =>
    queue.push({ at: Date.now(), kind, ...fields, ...(event && !event.isTrusted ? { synthetic: true } : {}) });
  const later = () => { timer ??= setTimeout(flush, on === "full" ? 250 : 1000); };
  const note = (kind, fields, event) => {
    if (!on) return;
    push(kind, fields, event);
    later();
  };

  // The characters typed in a row in one element, as one note.
  function endTyping() {
    if (!typing) return;
    const { count, target, event, at } = typing;
    typing = null;
    push("key", { at, key: `typed ${count} character${count === 1 ? "" : "s"}`, target: describe(target) }, event);
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    endTyping();
    // A scroll is noted once per batch, where it ended up.
    const targets = [...scrolled];
    scrolled.clear();
    for (const [target, at] of targets) {
      try {
        const box = target === document ? document.scrollingElement : target;
        if (box) push("scroll", {
          at, target: describe(target), top: Math.round(box.scrollTop), left: Math.round(box.scrollLeft), height: box.scrollHeight,
        });
      } catch (_) { /* That scroll goes unnoted. */ }
    }
    if (wheel) push("wheel", wheel);
    wheel = null;
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    try { RelayBrowser.postMessage("trace:" + JSON.stringify(batch)); } catch (_) { /* No Relay. */ }
  }

  const point = (event) => ({ x: Math.round(event.clientX), y: Math.round(event.clientY) });
  const options = { capture: true, passive: true };
  addEventListener("mousemove", (event) => {
    if (!on) return;
    const now = Date.now(), at = point(event);
    if (on === "light") {
      if (now - sampledAt < 1000) return;
      sampledAt = now;
      return note("pointer", { ...at, target: describe(item(event.target)) }, event);
    }
    const far = moved && Math.hypot(at.x - moved.x, at.y - moved.y) > jump;
    if (far) note("pointer jump", { ...at, fromX: moved.x, fromY: moved.y, afterMs: now - moved.time }, event);
    else if (now - sampledAt >= 200) note("pointer", at, event);
    if (far || now - sampledAt >= 200) sampledAt = now;
    moved = { ...at, time: now };
  }, options);
  // The full trace knows the item under the mouse from its hovers.
  addEventListener("mousedown", (event) => {
    if (on !== "light") return;
    note("pointer", { ...point(event), state: "pressed", target: describe(item(event.target)) }, event);
  }, options);
  addEventListener("mouseover", (event) => {
    if (on !== "full") return;
    const target = item(event.target);
    if (target === hovered) return;
    hovered = target;
    note("hover", { ...point(event), target: describe(target) }, event);
  }, options);
  // WebKit says the mouse left the page. If the window redrawing its web
  // view makes WebKit drop and restore the hover, the item shows as
  // "hover lost" and then "hover" again with the mouse still.
  addEventListener("mouseout", (event) => {
    if (on !== "full" || event.relatedTarget) return;
    hovered = null;
    note("hover lost", point(event), event);
  }, options);
  addEventListener("wheel", (event) => {
    if (!on) return;
    wheel ??= { dx: 0, dy: 0, events: 0 };
    wheel.at = Date.now();
    wheel.dx += Math.round(event.deltaX);
    wheel.dy += Math.round(event.deltaY);
    wheel.events++;
    later();
  }, options);
  addEventListener("scroll", (event) => {
    if (!on) return;
    scrolled.set(event.target, Date.now());
    later();
  }, options);
  addEventListener("focus", (event) => event.target === window && note("page focus"), true);
  addEventListener("blur", (event) => event.target === window && note("page blur"), true);
  // A key by name with the modifier keys held, such as "Ctrl+Shift+F", and
  // the element it went to. Here the event's target is a shadow root's host,
  // so the field is the first element on its path.
  const modifiers = ["Control", "Shift", "Alt", "AltGraph", "Meta", "CapsLock", "Fn"];
  addEventListener("keydown", (event) => {
    // A page's script can send a key event without a key.
    if (!on || event.repeat || typeof event.key !== "string" || modifiers.includes(event.key)) return;
    const target = event.composedPath()[0] ?? event.target;
    try {
      if (matches.call(target, "input[type=password]")) return;
    } catch (_) { /* Not an element: the document. */ }
    // Alt, or Ctrl+Alt as AltGr, types characters on some layouts. An input
    // method's keys have names of their own, and count as well.
    const shortcut = !event.altKey && (event.ctrlKey || event.metaKey);
    const types = [...event.key].length === 1 || ["Dead", "Process", "Unidentified"].includes(event.key);
    if (on === "light" && !shortcut && types) {
      if (typing?.target !== item(target)) endTyping();
      typing ??= { count: 0, target: item(target), event };
      typing.count++;
      typing.at = Date.now();
      return later();
    }
    endTyping();
    const key = event.key === " " ? "Space" : event.key.length === 1 ? event.key.toUpperCase() : event.key;
    const held = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.metaKey && "Cmd", event.shiftKey && "Shift"];
    note("key", { key: [...held.filter(Boolean), key].join("+"), target: describe(item(target)) }, event);
  }, options);
  addEventListener("resize", () => note("resize", { width: innerWidth, height: innerHeight }));
  // The last notes before the page goes away.
  addEventListener("pagehide", () => on && flush());
  document.addEventListener("visibilitychange", () => note("visibility", { state: document.visibilityState }));

  // The page's own code scrolling (or focusing, which can scroll) is noted
  // with the element, the value and where in the page's code the call came
  // from, at most every 100 ms per element. A scroll with no such note was
  // the user's or the browser's own. The page's methods are wrapped only
  // while the trace is on.
  const wrapped = [], called = new WeakMap();
  // A note must never break the page's own call.
  function noteCall(method, receiver, value) {
    if (!on) return;
    try {
      const target = receiver == null || receiver === window ? document : receiver;
      const now = Date.now(), last = called.get(target);
      if (last && now - last.at < 100) {
        last.skipped++;
        return;
      }
      // Past this function and the wrapper; Chromium starts with an "Error" line.
      const stack = String(new Error().stack ?? "").split("\n").map((line) => line.trim())
        .filter((line) => line && line !== "Error").slice(2, 5).map((line) => line.slice(0, 160)).join(" < ");
      note("script scroll", {
        method, target: describe(target), value: shown(value), stack,
        ...(last?.skipped ? { skippedBefore: last.skipped } : {}),
      });
      called.set(target, { at: now, skipped: 0 });
    } catch (_) { /* The call goes on unnoted. */ }
  }
  // The call's value or arguments, read without running the page's getters:
  // numbers and strings as they are, and an options object's own plain
  // values for the scroll and focus options.
  const optionNames = ["top", "left", "behavior", "block", "inline", "preventScroll"];
  function shown(value) {
    const one = (item) => {
      if (item === null || typeof item !== "object") return typeof item === "function" ? "function" : item;
      return Object.fromEntries(optionNames.flatMap((name) => {
        const own = Object.getOwnPropertyDescriptor(item, name);
        return own && "value" in own && typeof own.value !== "object" ? [[name, own.value]] : [];
      }));
    };
    return JSON.stringify(Array.isArray(value) ? value.slice(0, 3).map(one) : one(value))?.slice(0, 120);
  }
  // Stopping puts back only what is still the trace's own: a page that
  // replaced one of these meanwhile keeps its version.
  function wrap(owner, name, replace) {
    const original = Object.getOwnPropertyDescriptor(owner, name);
    if (!original) return;
    const mine = replace(original);
    Object.defineProperty(owner, name, mine);
    wrapped.push([owner, name, original, mine]);
  }
  function watchScripts() {
    for (const name of ["scrollTop", "scrollLeft"]) {
      wrap(Element.prototype, name, (original) => ({
        ...original, set(value) { noteCall(name, this, value); original.set.call(this, value); },
      }));
    }
    const methods = [
      [Element.prototype, ["scrollTo", "scroll", "scrollBy", "scrollIntoView"]],
      [HTMLElement.prototype, ["focus"]],
      [window, ["scrollTo", "scroll", "scrollBy"]],
    ];
    for (const [owner, names] of methods) {
      for (const name of names) {
        wrap(owner, name, (original) => ({
          ...original,
          value(...args) {
            noteCall(name, this, args);
            return original.value.apply(this, args);
          },
        }));
      }
    }
  }

  window.__relayTrace = {
    start(full) {
      const level = full ? "full" : "light";
      if (on === level) return;
      this.stop();
      on = level;
      moved = null;
      hovered = null;
      if (full) watchScripts();
      note("trace start", {
        url: location.href.slice(0, 2000), width: innerWidth, height: innerHeight,
        pixelRatio: devicePixelRatio, zoom: visualViewport?.scale ?? 1, focused: document.hasFocus(),
      });
    },
    stop() {
      if (!on) return;
      flush();
      on = null;
      for (const [owner, name, original, mine] of wrapped.splice(0)) {
        const now = Object.getOwnPropertyDescriptor(owner, name);
        if (now && now.value === mine.value && now.set === mine.set) Object.defineProperty(owner, name, original);
      }
    },
  };
  window.__relayTrace.start(full);
})
