// Installed at document start in each frame. Remember only the fact of an
// edit. A new top document starts clean, and Back can restore its old flag.
(() => {
  let owner;
  try {
    owner = window.top.document;
  } catch {
    // A different site's frame cannot share its editing activity.
    return;
  }
  if (window === top) owner.__relayEdited = false;
  for (const type of ["input", "change"]) {
    document.addEventListener(type, () => { owner.__relayEdited = true; }, true);
  }
})();
