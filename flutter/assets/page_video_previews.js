// Android WebView keeps its default poster over a paused video's first
// frame. Seeking in place dismisses it without starting playback. Wait
// for the page to load the frame itself, including on videos added later.
document.addEventListener("loadeddata", (event) => {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement)) return;
  // Give the site's own loadeddata handler time to set a poster or start playing.
  requestAnimationFrame(() => {
    if (!video.isConnected || video.getAttribute("poster")?.trim()) return;
    if (!video.paused || video.seeking || video.currentTime !== 0 || video.readyState < video.HAVE_CURRENT_DATA) return;
    const ranges = video.seekable;
    if (ranges.length && ranges.start(0) === 0) video.currentTime = 0;
  });
}, true);
