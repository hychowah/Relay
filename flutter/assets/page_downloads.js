// Android only. Notes each download that this page starts from a link with a
// `download` attribute, clicked by a person or by the page's script. WebView
// tells Relay only the address of such a download: not which frame asked, nor
// the name the link gives. A blob: file exists only inside the page, and sites
// revoke its address right after the click, so the note holds the file too.
//
// Runs at the start of every document; BrowserDownloads.kt installs it, and
// android_downloads.dart calls take and read. Each answers through
// RelayBrowser, as "reply:" and {id: reply, data} or {id: reply, error}.
(() => {
  // Frames inside a page do not download.
  if (window !== top || !window.navigation) return;
  const blobs = new Map(), started = new Set(), taken = new Map();
  let next = 1;

  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = (object) => {
    const url = createObjectURL.call(URL, object);
    if (object instanceof Blob) blobs.set(url, object);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(String(url));
    revokeObjectURL.call(URL, url);
  };

  navigation.addEventListener("navigate", ({ downloadRequest, formData, destination: { url } }) => {
    // What a form's POST answers must not pass for a link's file: Relay would
    // repeat the POST as a GET.
    if (formData) started.clear();
    if (downloadRequest === null) return;
    const note = { url, name: downloadRequest, blob: blobs.get(url) };
    started.add(note);
    // WebView can still refuse the download, which nothing reports.
    setTimeout(() => started.delete(note), 60_000);
  });

  const answer = (reply, result) => RelayBrowser.postMessage("reply:" + JSON.stringify({ id: reply, ...result }));

  window[Symbol.for("relay.downloads")] = {
    // The link behind the download of [url]: {name}, with {file, size} when
    // the page holds the file, or {} when this page followed no such link.
    take(reply, url) {
      const notes = [...started];
      // A redirect within the site changes the address; one to another site
      // reaches Relay as an ordinary page load.
      const note = notes.find((n) => n.url === url) ??
        notes.find((n) => !n.blob && new URL(n.url).origin === new URL(url).origin);
      if (!note) return answer(reply, { data: {} });
      started.delete(note);
      const { name, blob } = note;
      if (!blob) return answer(reply, { data: { name } });
      // Another document in the tab never answers for this one's file.
      const file = `${performance.timeOrigin}-${next++}`;
      taken.set(file, blob);
      answer(reply, { data: { name, file, size: blob.size } });
    },

    // The bytes of [file] from [start] up to [end], as {base64}. Reading the
    // last ones lets go of the file.
    read(reply, file, start, end) {
      const blob = taken.get(file);
      if (!blob) return answer(reply, { error: "The page no longer has the file." });
      if (end >= blob.size) taken.delete(file);
      const reader = new FileReader();
      reader.onload = () => answer(reply, { data: { base64: reader.result.slice(reader.result.indexOf(",") + 1) } });
      reader.onerror = () => answer(reply, { error: String(reader.error) });
      reader.readAsDataURL(blob.slice(start, end));
    },
  };
})();
