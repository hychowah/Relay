// Lists the images of the page in a Browser tab, for browser.read, and copies
// one for browser.copyImage (desktop only; page_image_copy.dart). Relay runs
// this file as one expression: (script)("list") or
// (script)("copy", {id, reply, largest}).
//
// A list gives up to 40 <img> elements a person can see in the page and its
// open shadow roots, those in view first: loaded, shown and drawn at least
// 48 px a side. Each keeps its id while the document lasts, in a registry on
// the page's window; the page can read and change it, as it already decides
// what it shows. A new document starts with no ids, so an old id is refused.
// page_cue.js finds the image to point at in the same registry.
//
// A copy answers later, through RelayBrowser, as "reply:" and
// {id: reply, data} or {id: reply, error}. The data is one of:
// - {base64, url}: the image's own file, fetched inside the page, so the
//   page's own cookies, cache and route apply;
// - {base64, url, drawn: true}: a PNG of the image's pixels at full size,
//   when the page's rules (its CSP) refuse that fetch;
// - {fetch: url}: another site's image that allows neither, for Relay to
//   fetch itself.
// No file over [largest] bytes is sent.
(action, request) => {
  const registry = (window[Symbol.for("relay.images")] ??= { ids: new WeakMap(), elements: new Map(), next: 1 });
  const smallest = 48;

  if (action === "list") {
    const images = [];
    (function collect(root) {
      for (const element of root.querySelectorAll("*")) {
        if (element.tagName === "IMG") images.push(element);
        if (element.shadowRoot) collect(element.shadowRoot);
      }
    })(document);
    const listed = [];
    for (const img of images) {
      const box = img.getBoundingClientRect();
      if (!img.complete || !img.naturalWidth || box.width < smallest || box.height < smallest) continue;
      if (img.checkVisibility && !img.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const inView = box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
      listed.push({ img, inView });
    }
    listed.sort((a, b) => Number(b.inView) - Number(a.inView));
    return listed.slice(0, 40).map(({ img, inView }) => {
      let id = registry.ids.get(img);
      if (!id) {
        id = `image-${registry.next++}`;
        registry.ids.set(img, id);
        registry.elements.set(id, new WeakRef(img));
      }
      return { id, alt: (img.alt || "").replace(/\s+/g, " ").trim().slice(0, 200),
        width: img.naturalWidth, height: img.naturalHeight, inView };
    });
  }

  if (action !== "copy") return null;
  const { id, reply, largest } = request;
  const send = (answer) => RelayBrowser.postMessage("reply:" + JSON.stringify({ id: reply, ...answer }));
  const tooLarge = () => send({ error: `The image is larger than ${Math.round(largest / 1048576)} MB, too large to copy.` });
  const base64 = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  const img = registry.elements.get(id)?.deref();
  if (!img?.isConnected) {
    send({ error: "That image is no longer on the page. Read the tab again for its images." });
    return null;
  }
  const url = img.currentSrc || img.src;
  void (async () => {
    try {
      let file = null;
      try {
        const response = await fetch(url, { cache: "force-cache" });
        // Another kind, such as SVG or AVIF, is drawn below as a PNG.
        const blob = response.ok ? await response.blob() : null;
        if (/^image\/(png|jpeg|gif|webp)\b/.test(blob?.type)) file = blob;
      } catch {
        // Refused by the page's rules, or by another site without CORS.
      }
      if (file) {
        if (file.size > largest) return tooLarge();
        return send({ data: { base64: await base64(file), url } });
      }
      let drawn = null;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext("2d").drawImage(img, 0, 0);
        drawn = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      } catch {
        // Another site's image without CORS taints the canvas.
      }
      if (drawn) {
        if (drawn.size > largest) return tooLarge();
        return send({ data: { base64: await base64(drawn), url, drawn: true } });
      }
      if (/^https?:/.test(url)) return send({ data: { fetch: url } });
      send({ error: "Relay could not copy this image." });
    } catch (error) {
      send({ error: `Relay could not copy this image: ${error?.message ?? error}` });
    }
  })();
  return null;
}
