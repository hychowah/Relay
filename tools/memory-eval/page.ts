// What the pages that the memory evaluation shows to the user have in common, and
// below that those of a study.
import type { ExpectedFact } from "../../server/evaluation/index.ts";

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

/** Without the digits that only the sum of two fractions brings. */
export const amount = (n: number) => n.toLocaleString("en-GB", { maximumSignificantDigits: 12 });
export const plural = (n: number, one: string) => `${amount(n)} ${one}${n === 1 ? "" : "s"}`;

/** The title says nothing of the study, since the browser's history keeps it. */
export const studyPage = (heading: string, body: string) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>Relay study</title>
<style>${studyStyle}</style>
</head>
<body>
<header><p class="what">Relay study</p><h1>${heading}</h1></header>
<main>${body}</main>
</body>
</html>
`;

function expectation({ fact, value, unit = "", tolerance, also }: ExpectedFact): string {
  const shown = (n: number) => `${amount(n)} ${html(unit)}`.trim();
  return `<li><p class="given">${html(fact)}</p>${value === undefined ? "" : `<p>Right: <strong>${tolerance ? `${shown(value - tolerance)} to ${shown(value + tolerance)}` : `exactly ${shown(value)}`}</strong>${
    tolerance ? ` <small>${shown(value)} ± ${shown(tolerance)}</small>` : ""}</p>`}${also?.length ? `<p>Also right:</p><ul>${also.map((one) => `<li>${html(one)}</li>`).join("")}</ul>` : ""}</li>`;
}
export const expectations = (expects: ExpectedFact[], heading = "A right answer says") => `<section><h2>${heading}</h2><ul class="plain">${expects.map(expectation).join("")}</ul></section>`;

const studyStyle = `${style}body{max-width:60rem}
nav{display:flex;flex-wrap:wrap;gap:1rem;margin:.75rem 0 1rem}nav small{margin-left:auto}
article section:first-child h2{margin-top:0}article h2{font-size:1.05rem;margin:1.75rem 0 .5rem}
blockquote,.given{white-space:pre-wrap}blockquote{border-left:3px solid var(--line);padding-left:.8rem;font-size:1.1rem}
.plain{list-style:none}.plain>li+li{margin-top:.75rem}ul:not(.plain),ol{padding-left:1.5rem}
dl{margin:0}dt{color:var(--soft);font-size:.85rem;margin-top:.5rem}dd{margin:0}dd dl,dd ol{border-left:1px solid var(--line);padding-left:.9rem}dd ol{padding-left:2rem}
figure{margin:.75rem 0}img{display:block;max-width:100%;height:auto;margin-top:.4rem;border:1px solid var(--line);background:#fff}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.5rem .75rem .5rem 0;border-top:1px solid var(--line)}thead th{border:0;font-size:.85rem;color:var(--soft);font-weight:400}
.state{white-space:nowrap}.over{color:var(--wrong);font-weight:600}.over small{color:inherit}
button,.button{display:inline-block;font:inherit;font-weight:600;padding:.55rem 1.1rem;border:1.5px solid var(--ink);border-radius:.45rem;background:var(--card);color:var(--ink);text-decoration:none;cursor:pointer}
button[value=confirmed],.button,button[name=fingerprint],.main{background:var(--ink);color:var(--page)}
:focus-visible{outline:3px solid var(--right);outline-offset:2px}
.decide{position:sticky;bottom:0;display:flex;flex-wrap:wrap;gap:.75rem;padding:.8rem 0;background:var(--page);border-top:1px solid var(--line)}
.decide label{display:inline-flex;align-items:center;gap:.4rem;margin-right:1rem}fieldset{border:0;margin:0;padding:0}legend{color:var(--soft);font-size:.85rem;padding:0}input[type=number]{font:inherit;width:7rem;padding:.4rem;border:1.5px solid var(--ink);border-radius:.3rem;background:var(--card);color:var(--ink)}
code{font-size:1rem}main>p+p,main>section{margin-top:.75rem}section>p+p{margin-top:.5rem}h2+h3,table+h3{margin-top:1.25rem}summary{cursor:pointer}
`;
