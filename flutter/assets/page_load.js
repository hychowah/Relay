// While a bug is recorded, says how far a Browser tab's page has come when
// its load takes long: which document is there, and the files in it that have
// not arrived. A web view reports a load as finished only once all of them
// have, so one that never comes holds up a page that may already work.
//
// Addresses go without their query and fragment. The list is a hint: a file
// a script asks for outside the document, or inside another site's frame, is
// not seen; a script, style sheet or frame the ad blocker refused can be
// listed, and so can one that came after the 250 files the browser keeps
// times for.
(() => {
  const address = (url) => {
    try {
      const { protocol, origin, pathname } = new URL(url, document.baseURI);
      return /^https?:$/.test(protocol) ? origin + pathname : protocol;
    } catch (_) {
      return "?";
    }
  };
  const came = new Set(performance.getEntriesByType("resource").map((entry) => entry.name));
  const waits = {
    img: (image) => !image.complete,
    "script[src]": (script) => !came.has(script.src),
    'link[rel~="stylesheet"][href]': (link) => !link.sheet && !came.has(link.href),
    // A frame holds an empty document until its own arrives, and hides
    // another site's.
    "iframe[src]": (frame) => {
      const inner = frame.contentDocument;
      if (!/^https?:/.test(frame.src)) return false;
      return inner ? inner.URL === "about:blank" || inner.readyState !== "complete" : !came.has(frame.src);
    },
    "video, audio": (media) => media.networkState === HTMLMediaElement.NETWORK_LOADING
      && media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA,
  };
  const waiting = Object.entries(waits).flatMap(([selector, missing]) =>
    [...document.querySelectorAll(selector)]
      .filter((element) => element.loading !== "lazy" && missing(element))
      .map((element) => `${element.localName} ${address(element.currentSrc || element.src || element.href)}`));
  return {
    address: address(location.href),
    state: document.readyState,
    answeredMs: Math.round(performance.getEntriesByType("navigation")[0]?.responseStart ?? 0),
    filesLoaded: came.size,
    filesWaiting: waiting.length,
    waitingFor: waiting.slice(0, 10),
  };
})
