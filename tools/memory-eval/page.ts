// What the pages that the memory evaluation shows to the user have in common.

export const html = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

/** Shapes as well as colours: a tick in a circle, a cross in a square, and a question mark in a diamond for what is not known. */
export const shapes = {
  right: '<circle cx="10" cy="10" r="9"/><path d="m5.8 10.4 2.8 2.8 5.6-6"/>',
  wrong: '<rect x="1.5" y="1.5" width="17" height="17" rx="2"/><path d="m6.4 6.4 7.2 7.2m0-7.2-7.2 7.2"/>',
  unknown: '<path class="shape" d="M10 .8 19.2 10 10 19.2.8 10z"/><path d="M7.9 8a2.1 2.1 0 1 1 3 1.9c-.7.3-.9.7-.9 1.5m0 2.3v.1"/>',
};
/** `name` gives its colour, as a class of `style`. */
export const icon = (name: string, label: string, shape: string) => `<svg class="icon ${name}" viewBox="0 0 20 20" role="img" aria-label="${label}">${shape}</svg>`;

export const style = `
:root{color-scheme:light dark;--page:light-dark(#f6f6f3,#17181a);--card:light-dark(#fff,#1f2124);--ink:light-dark(#1d1f21,#ececea);--soft:light-dark(#5b5f63,#a7abaf);--line:light-dark(#d9dad6,#383b3f);--right:light-dark(#17693f,#6cc794);--wrong:light-dark(#b3261e,#ff9a8f);--unsure:light-dark(#7a5600,#e6bb5c);--wrong-back:light-dark(#fdf1ef,#2f2020)}
*,:before,:after{box-sizing:border-box}
body{margin:0 auto;padding:2rem 1.25rem 3rem;background:var(--page);color:var(--ink);font:1rem/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3,h4,p,ul,ol,blockquote{margin:0;padding:0}
h1{font-size:2rem;line-height:1.2;margin:.25rem 0 .5rem;text-wrap:balance}
h2{font-size:1.3rem;margin:2.5rem 0 .75rem}
h3{font-size:1rem}
h4{font-size:.8rem;font-weight:600;color:var(--soft);margin-top:.9rem}
small{color:var(--soft);font-size:.85rem;font-weight:400}
a{color:inherit}
.what{color:var(--soft);font-size:.9rem}
.lead{font-size:1.1rem;max-width:44rem}
.icon{width:1.25rem;height:1.25rem;vertical-align:-.25rem;flex:none;fill:none;stroke:var(--card);stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.icon.right circle{fill:var(--right);stroke:none}.icon.wrong rect{fill:var(--wrong);stroke:none}
.icon.unknown .shape{fill:var(--unsure);stroke:none}
article{background:var(--card);border:1px solid var(--line);border-radius:.6rem;padding:1.1rem;margin-bottom:1rem;scroll-margin-top:1rem}
@media(max-width:40rem){h1{font-size:1.6rem}body{padding:1.25rem 1rem 2rem}article{padding:.9rem .8rem}}
`;
