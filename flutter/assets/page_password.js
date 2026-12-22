// Whether the page has a password field: the tab search never shares such a
// page's text (tab_search.dart), and Relay never keeps or reports its
// picture (tab_pictures.dart, report_pictures.dart). Relay runs this file as one expression: (script)().
//
// It looks through the page, its open shadow roots and its frames from the
// same site, hidden fields too. A field in another site's frame or in a
// closed shadow root cannot be seen, nor one the page adds after the read.
() => {
  const has = (root) => {
    if (root.querySelector("input[type=password]")) return true;
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot && has(element.shadowRoot)) return true;
      if (element.tagName !== "IFRAME" && element.tagName !== "FRAME") continue;
      let frame = null;
      try {
        frame = element.contentDocument;
      } catch {
        // Another site's frame.
      }
      if (frame && has(frame)) return true;
    }
    return false;
  };
  return has(document);
}
