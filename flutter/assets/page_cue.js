// Shows in a Browser tab's page what the agent does: Relay's own pointer with
// an icon for the kind of work, a movement for each step on this page, and a
// soft glow at the window's edge (page_cue.dart). Relay runs this file as one
// expression: (script)({now, step, lasts}) shows the cue for `lasts` ms unless
// it is shown again, and (script)(null) takes it away. For a snapshot, (script)(null, true)
// removes it immediately, including any cue still fading out. `now` is what the agent
// does, `step` {action, targets} what it just did here, by ids of
// page_forms.js's fields or page_images.js's images.
//
// The cue is for the eyes only. It takes no click, key or focus, scrolls and
// changes nothing of the page, and hides for the agent's screen images.
// It lies in one element outside <body>, so a read of the page's
// text does not meet it. The page's own scripts can see it, so it holds only
// the fixed words below: never a title, a value or a query.
(cue, capturing = false) => {
  const key = Symbol.for("relay.cue");
  if (cue) (window[key] ??= create()).show(cue);
  else window[key]?.leave(capturing);
  return null;

  function create() {
    // Each kind of work: its words and its icon's lines, in a 16 px square.
    const kinds = {
      read: ["Reading this page", "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z", "M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Z"],
      transcript: ["Reading the transcript", "M2 3.5h12v9H2z", "M6.7 6v4l3.3-2z"],
      form: ["Looking at the form", "M2.5 3h11v4h-11z", "M2.5 10h11v3h-11z"],
      fill: ["Filling in the form", "M3 13l.7-3L10.5 3.2l2.3 2.3L6 12.3z", "M9 13.5h5"],
      copyImage: ["Copying the image", "M2 3h12v10H2z", "M2.5 11.5 6 8l2.5 2.5L10.5 8.5l3 3"],
      open: ["Opening a page", "M2 3.5h12v9.5H2z", "M2 6.5h12", "M4 5h.1"],
      think: ["Thinking"],
      search: ["Searching the web", "M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z", "M10.3 10.3 14 14"],
      work: ["Working", "M8 1.5 9.6 6.4 14.5 8 9.6 9.6 8 14.5 6.4 9.6 1.5 8 6.4 6.4Z"],
    };
    // Work on this page; for any other the pointer waits in the corner.
    const here = ["read", "transcript", "form", "fill", "copyImage"];
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    // The glow stays still: it covers the window, and a pulse there took four
    // times the drawing of the moving dots, for as long as the agent thinks.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host { all: initial !important; position: fixed !important; inset: 0 !important; display: block !important;
        width: 100vw !important; height: 100vh !important; overflow: hidden !important; pointer-events: none !important;
        z-index: 2147483647 !important; background: none !important; transition: opacity .35s !important; }
      :host(.gone) { opacity: 0 !important; }
      * { box-sizing: border-box; pointer-events: none; }
      .glow { position: absolute; inset: 0; box-shadow: inset 0 0 0 2px #3fb98399, inset 0 0 26px 2px #3fb98366; }
      .band { position: absolute; left: 0; right: 0; top: -140px; height: 140px; opacity: 0;
        background: linear-gradient(#3fb98300, #3fb98333 88%, #3fb983cc 99%, #3fb98300); }
      .ring { position: absolute; left: 0; top: 0; border: 2.5px solid #2fa873; border-radius: 9px;
        box-shadow: 0 0 0 4px #3fb98340, 0 0 18px #3fb98380; }
      .pointer { position: absolute; left: 0; top: 0; will-change: transform; }
      .arrow { display: block; width: 26px; height: 26px; overflow: visible; filter: drop-shadow(0 2px 4px #10282066); }
      .arrow path { fill: #20342e; stroke: #b9e8cf; stroke-width: 1.6; stroke-linejoin: round; }
      .chip { position: absolute; left: 20px; top: 22px; display: flex; align-items: center; gap: 7px; height: 28px; padding: 0 11px 0 8px;
        border-radius: 14px; background: #20342e; color: #f5faf7; font: 500 12.5px/1 system-ui, sans-serif; white-space: nowrap;
        box-shadow: 0 0 0 1px #b9e8cf40, 0 4px 14px #10282066; }
      .left .chip { left: auto; right: 6px; }
      .above .chip { top: -30px; }
      .chip svg { width: 16px; height: 16px; fill: none; stroke: #b9e8cf; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
      .dots { display: flex; gap: 3px; width: 16px; justify-content: center; }
      .dots i { width: 4px; height: 4px; border-radius: 2px; background: #b9e8cf; animation: dot 1.2s ease-in-out infinite; }
      .dots i:nth-child(2) { animation-delay: .15s; } .dots i:nth-child(3) { animation-delay: .3s; }
      @keyframes dot { 0%, 60%, 100% { transform: none; opacity: .55; } 30% { transform: translateY(-3px); opacity: 1; } }
      @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }`);

    // Elements are made one by one, since some sites refuse HTML text.
    const make = (parent, tag, className) => {
      const element = parent.appendChild(document.createElement(tag));
      if (className) element.className = className;
      return element;
    };
    const draw = (parent, size, lines) => {
      const space = "http://www.w3.org/2000/svg";
      const svg = parent.appendChild(document.createElementNS(space, "svg"));
      svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
      for (const line of lines) svg.appendChild(document.createElementNS(space, "path")).setAttribute("d", line);
      return svg;
    };
    const host = document.createElement("relay-cue");
    host.setAttribute("aria-hidden", "true");
    const root = host.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    make(root, "div", "glow");
    const band = make(root, "div", "band"), rings = make(root, "div"), pointer = make(root, "div", "pointer");
    draw(pointer, 26, ["M4 2.5 22 11.5 13.5 14 10.5 22.5Z"]).setAttribute("class", "arrow");
    const chip = make(pointer, "div", "chip");
    document.documentElement.append(host);
    // Above the page's own dialogs, where the web view can.
    host.popover = "manual";
    host.showPopover?.();

    // The pointer comes in from the right, where the chat is.
    let x = innerWidth, y = innerHeight * .45, turn = 0, acting = false, parked = false, now = null, shown = null, ending = null;
    place();

    function place() {
      pointer.style.transform = `translate(${x}px, ${y}px)`;
      pointer.classList.toggle("left", x > innerWidth - 210);
      pointer.classList.toggle("above", y > innerHeight - 64);
    }

    function say(kind) {
      if (kind === shown) return;
      shown = kind;
      const [words, ...lines] = kinds[kind] ?? kinds.work;
      chip.replaceChildren();
      if (lines.length) draw(chip, 16, lines);
      else for (let i = 0, dots = make(chip, "span", "dots"); i < 3; i++) make(dots, "i");
      make(chip, "span").textContent = words;
    }

    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    // Calls [step] with 0 to 1 over [ms], until another turn begins, if it
    // belongs to one.
    function play(ms, mine, step) {
      if (still || document.hidden) return step(1);
      const start = performance.now();
      return new Promise((resolve) => requestAnimationFrame(function frame(now) {
        if (mine && mine !== turn) return resolve();
        const part = Math.min(1, Math.max(0, (now - start) / ms));
        step(part);
        if (part < 1) requestAnimationFrame(frame);
        else resolve();
      }));
    }
    const ease = (t) => t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;

    // Moves the pointer, on a slight curve, to the place [at] names, asked
    // again each frame because the page may scroll. A place outside the
    // window is pointed at from its edge.
    async function go(at, ms, mine) {
      const from = [x, y];
      await play(ms, mine, (part) => {
        const to = at(), t = ease(part);
        const goal = [Math.min(innerWidth - 30, Math.max(8, to[0])), Math.min(innerHeight - 30, Math.max(8, to[1]))];
        const bend = Math.sin(Math.PI * t) * Math.min(60, Math.hypot(goal[0] - from[0], goal[1] - from[1]) * .14);
        x = from[0] + (goal[0] - from[0]) * t;
        y = from[1] + (goal[1] - from[1]) * t - bend;
        place();
      });
    }

    // Where an element shows in the window, through its same-site frames.
    function box(element) {
      let { left, top, width, height } = element.getBoundingClientRect();
      for (let frame = element.ownerDocument.defaultView?.frameElement; frame; frame = frame.ownerDocument.defaultView.frameElement) {
        const outer = frame.getBoundingClientRect();
        left += outer.left + frame.clientLeft;
        top += outer.top + frame.clientTop;
      }
      return { left, top, width, height };
    }
    const spot = (element) => () => {
      const { left, top, width, height } = box(element);
      return [left + Math.min(width * .5, 90), top + height * .55];
    };

    // A ring around [element] that follows it, then fades.
    function ring(element, ms = 1100) {
      const shape = make(rings, "div", "ring");
      void play(ms, null, (part) => {
        const { left, top, width, height } = box(element), gap = 5 + 10 * (1 - Math.min(1, part * 5));
        shape.style.transform = `translate(${left - gap}px, ${top - gap}px)`;
        shape.style.width = `${width + 2 * gap}px`;
        shape.style.height = `${height + 2 * gap}px`;
        shape.style.opacity = Math.min(1, part * 6, (1 - part) * 3);
        if (still) shape.style.opacity = 1;
      });
      setTimeout(() => shape.remove(), ms);
    }

    // The band runs down the window, and the pointer runs with it along the
    // start of the text it passes.
    async function sweep(mine) {
      const lines = [...document.querySelectorAll("h1,h2,h3,h4,p,li,td,pre,blockquote")].slice(0, 1500).map((element) => element.getBoundingClientRect())
        .filter((line) => line.width > 60 && line.height > 8 && line.bottom > 0 && line.top < innerHeight);
      const start = (at) => lines.reduce((best, line) => {
        const far = Math.max(line.top - at, at - line.bottom, 0);
        return !best || far < best.far || (far === best.far && line.width > best.line.width) ? { far, line } : best;
      }, null)?.line.left ?? innerWidth * .3;
      await go(() => [start(0) - 6, 24], 420, mine);
      await play(1500, mine, (part) => {
        const at = part * innerHeight;
        band.style.transform = `translateY(${at}px)`;
        band.style.opacity = still ? 0 : Math.min(1, part * 8, (1 - part) * 6);
        x += (Math.max(8, start(at) - 6) - x) * .14;
        y += (Math.min(innerHeight - 40, at) - y) * .3;
        place();
      });
      band.style.opacity = 0;
    }

    async function act(kind, ids) {
      const mine = ++turn;
      acting = true;
      parked = false;
      say(kind);
      const fields = window[Symbol.for("relay.formRead")]?.fields, images = window[Symbol.for("relay.images")]?.elements;
      if (kind === "read") await sweep(mine);
      if (kind === "form") {
        const found = [...(fields?.values() ?? [])].map((field) => field.elements[0]);
        if (found[0]) await go(spot(found[0]), 520, mine);
        for (const element of found.slice(0, 40)) {
          if (mine !== turn) break;
          ring(element, 900);
          await wait(45);
        }
        await wait(700);
      }
      if (kind === "fill") for (const id of ids.slice(0, 12)) {
        const element = fields?.get(id)?.elements[0];
        if (!element || mine !== turn) continue;
        await go(spot(element), 380, mine);
        ring(element);
        await wait(180);
      }
      if (kind === "copyImage" || kind === "transcript") {
        const element = kind === "transcript" ? document.querySelector("video") : images?.get(ids[0])?.deref();
        if (element) {
          await go(spot(element), 520, mine);
          ring(element, 1600);
        }
        await wait(1300);
      }
      if (kind === "open") await go(() => [innerWidth * .5, innerHeight * .4], 620, mine);
      // Without the movement, the words need a moment to be read.
      await wait(still ? 1200 : 350);
      if (mine !== turn) return;
      acting = false;
      rest();
    }

    // Between steps the pointer waits in the corner, clear of the text.
    function rest() {
      say(now);
      if ((parked || here.includes(now)) && x < innerWidth && y < innerHeight) return;
      parked = true;
      void go(() => [innerWidth - 46, innerHeight - 74], 620, ++turn);
    }

    function leave(immediate = false) {
      clearTimeout(ending);
      if (immediate) {
        delete window[key];
        turn++;
        host.remove();
      } else {
        host.classList.add("gone");
        ending = setTimeout(() => leave(true), 400);
      }
    }

    return {
      show({ now: doing, step, lasts }) {
        clearTimeout(ending);
        host.classList.remove("gone");
        ending = setTimeout(leave, lasts);
        now = doing;
        if (step) void act(step.action, step.targets);
        else if (!acting) rest();
      },
      leave,
    };
  }
}
