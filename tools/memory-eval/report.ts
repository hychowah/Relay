// Pure: what differs between the sides of a memory evaluation, and the page
// that shows it to the user, one file that loads nothing.
import type { Evidence, Reply } from "./relay.ts";
import { type Kept, parts } from "../../server/evaluation/index.ts";
import type { Case, Checked, Failure, Kind } from "./suite.ts";

export interface Side {
  /** As the command was given it. */
  name: string;
  model: string;
  commit: string;
  /** The checkout had changes that are in no commit. */
  uncommitted: boolean;
  usd: number;
  /** One case each. One that did not finish has why, and what there was until then, and counts nowhere. */
  runs: Array<{ case: number } & ({ replies: Reply[]; evidence: Evidence; checks: Checked[] } | { unfinished: string; replies?: Reply[]; evidence?: Evidence })>;
}

export interface Result {
  date: string;
  cases: Case[];
  sides: Side[];
}

/** One check of the cases, with how it went in each finished run of each side. */
export interface Row {
  case: number;
  step: number;
  kind: Kind;
  expects: Kept | null;
  sides: Array<Array<Checked & { reply: Reply }>>;
}

const judged = <T extends Pick<Checked, "result">>(checks: T[]) => checks.filter((check) => check.result !== "to review");
const passes = (checks: Checked[]) => checks.filter((check) => check.result === "right").length;
const rate = (checks: Checked[]) => passes(checks) / judged(checks).length;

/**
 * Every check, those that one side passed more often than another, the largest
 * difference first, and those that failed as often in each but for other reasons.
 */
export function compare({ cases, sides }: Result): { rows: Row[]; changed: Row[]; reasons: Row[] } {
  const rows = cases.flatMap((test, index) => test.checks.map((check): Row => {
    const step = test.steps.findIndex(({ id }) => id === check.question.messageId);
    return {
      case: index, step, kind: check.kind, expects: check.expects,
      sides: sides.map((side) => side.runs.flatMap((run) => run.case === index && "checks" in run
        ? run.checks.filter((came) => came.check === check.id).map((came) => ({ ...came, reply: run.replies[step] })) : [])),
    };
  }));
  const difference = (row: Row) => {
    const rates = row.sides.filter((checks) => judged(checks).length).map(rate);
    return rates.length ? Math.max(...rates) - Math.min(...rates) : 0;
  };
  // An unknown cause may be the same one.
  const reasons = (row: Row) => new Set(row.sides.map((checks) =>
    [...new Set(checks.flatMap(({ failure }) => failure && failure !== "unknown" ? [failure] : []))].sort().join()).filter(Boolean));
  return {
    rows, changed: rows.filter((row) => difference(row) > 0).sort((a, b) => difference(b) - difference(a)),
    reasons: rows.filter((row) => difference(row) === 0 && reasons(row).size > 1),
  };
}

/** How many of one side's checks passed: "11 of 13". Those that only a person can tell are counted apart. */
export function total(rows: Row[], side: number, kind?: Kind): { passed: number; of: number; toReview: number } {
  const checks = rows.filter((row) => !kind || row.kind === kind).flatMap((row) => row.sides[side]), { length: of } = judged(checks);
  return { passed: passes(checks), of, toReview: checks.length - of };
}

export const failures: Record<Failure, string> = {
  "no answer": "No answer came",
  "not saved": "The decision was not saved",
  "wrong project or condition": "Wrong project or condition",
  "not decided": "Saved something that was not decided",
  "too late": "Saved too late for this answer",
  "not given": "Saved in time, but Relay did not give it to the model",
  "used wrongly": "The model was given the right value, but did not use it",
  unknown: "The cause is unknown",
};

const kinds: Array<[Kind, string, string]> = [
  ["saved", "Saving", "Right decision, project and condition, and nothing else"],
  ["answer", "Follow-up", "A follow-up question in the same chat gets the right value"],
  ["next use", "Later use", "A new chat uses what was decided"],
  ["challenge", "Mistaken user", "Relay keeps to the decision when the user remembers it wrongly"],
];

const letter = (side: number) => String.fromCharCode(65 + side);
const html = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
const named = (values: string[]) => new Intl.ListFormat("en-GB").format(values);
const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const usd = (value: number) => value ? `$${value.toFixed(value < 0.1 ? 3 : 2)}` : "free";
const seconds = (from: string, to: string) => `${((Date.parse(to) - Date.parse(from)) / 1000).toFixed(1)} s`;

const question = '<path class="shape" d="M10 .8 19.2 10 10 19.2.8 10z"/><path d="M7.9 8a2.1 2.1 0 1 1 3 1.9c-.7.3-.9.7-.9 1.5m0 2.3v.1"/>';
/** Shapes as well as colours: a tick in a circle, a cross in a square, half a disc for some of several, and a question mark in a diamond for what is not known. */
const icon = (state: State) => `<svg class="icon ${state}" viewBox="0 0 20 20" role="img" aria-label="${states[state]}">${{
  right: '<circle cx="10" cy="10" r="9"/><path d="m5.8 10.4 2.8 2.8 5.6-6"/>',
  wrong: '<rect x="1.5" y="1.5" width="17" height="17" rx="2"/><path d="m6.4 6.4 7.2 7.2m0-7.2-7.2 7.2"/>',
  unknown: question, review: question,
  some: '<circle class="ring" cx="10" cy="10" r="8.2"/><path class="shape" d="M10 1.8a8.2 8.2 0 0 0 0 16.4z"/>',
  none: '<path d="M5 10h10"/>',
}[state]}</svg>`;
const states = { right: "Right", wrong: "Wrong", unknown: "Not finished", review: "Read it to judge", some: "Right in some runs", none: "No finished run" };
type State = keyof typeof states;
const stateOf = (checks: Checked[]): State => !checks.length ? "none" : !judged(checks).length ? "review" : rate(checks) === 1 ? "right" : rate(checks) > 0 ? "some" : "wrong";
const badge = (side: number) => `<b class="badge">${letter(side)}</b>`;

const fact = ({ projectId, content, appliesTo }: Kept) => `${content} in ${projectId}${appliesTo ? `, only for the ${appliesTo}` : ""}`;
const wanted = ({ kind, expects }: Row) => !expects ? "Should save nothing" : kind === "saved" ? `Should save ${fact(expects)}` : `Should say ${expects.content}`;
const sent = ({ steps }: Case, index: number) => {
  const { chat, after } = steps[index];
  const where = steps.findIndex((step) => step.chat === chat) === index ? "New chat" : "Same chat";
  return after === undefined ? where : `${where}, ${after ? `sent ${after} s after the reply before it` : "sent right after the reply before it"}`;
};

/** How one run of one side went. */
function outcome(check: Row["sides"][number][number], saving: boolean): string {
  const value = ({ projectId, content, appliesTo }: Kept) =>
    `<li>${html(content)} <small>${html(projectId ?? "No project")} · ${appliesTo ? `only for ${html(appliesTo)}` : "every case"}</small></li>`;
  const moments = [
    { at: check.said, text: "Decision said" },
    ...(check.saved ? [{ at: check.saved, text: "Saved" }] : []),
    ...(!saving && check.given ? [{ at: check.given, text: "Values given for this answer" }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const tried = parts.filter((part) => check.scores[part].verdict !== "not tested");
  return `${check.result === "to review" ? '<p class="judge">Only a person can tell whether this is right.</p>' : ""}${check.failure ? `<p class="failure">${failures[check.failure]}.${check.detail ? ` <span>${html(check.detail)}</span>` : ""}</p>` : ""}
    <p><small>${tried.map((part) => `${part}: ${check.scores[part].verdict}`).join(" · ")}</small></p>
    <h4>Reply</h4><blockquote>${html(check.reply.text) || "None"}</blockquote>
    <h4>${saving ? "Saved from this message" : "Given to the model"}</h4>${check.values.length ? `<ul>${check.values.map(value).join("")}</ul>` : "<p>Nothing</p>"}
    ${moments.length > 1 ? `<h4>In this order</h4><ol class="moments">${moments.map(({ at, text }) => `<li>${text}<small>${at === check.said ? "0 s" : seconds(check.said, at)}</small></li>`).join("")}</ol>` : ""}
    ${!saving && !check.given && check.reply.answerId ? "<p><small>When the values were given was not recorded.</small></p>" : ""}`;
}

const order: Array<Checked["result"]> = ["wrong", "to review", "right"];
/** One side's runs of one check: a wrong one first, the others folded away unless the reader has to judge them. */
function cell({ sides, kind }: Row, side: number, best = false): string {
  const checks = sides[side], state = stateOf(checks), ordered = checks.toSorted((a, b) => order.indexOf(a.result) - order.indexOf(b.result)), counted = judged(checks).length;
  const [first, ...others] = ordered;
  return `<section class="cell ${state}"><h3>${badge(side)} ${icon(state)} ${counted && sides.some((other) => other.length > 1) ? `${passes(checks)} of ${counted} right` : states[state]}${best ? '<span class="better">▲ Better</span>' : ""}</h3>
    ${first ? outcome(first, kind === "saved") : ""}${others.length ? `<details${others.some(({ result }) => result === "to review") ? " open" : ""}><summary>${count(others.length, "other run")}</summary>${others.map((check) =>
      `<div class="other"><h3>${icon(stateOf([check]))} ${states[stateOf([check])]}</h3>${outcome(check, kind === "saved")}</div>`).join("")}</details>` : ""}</section>`;
}

function headline(sides: Side[], { rows, changed, reasons }: ReturnType<typeof compare>): { title: string; text: string } {
  const ran = sides.map((_, side) => side).filter((side) => total(rows, side).of), others = sides.map((_, side) => side).filter((side) => !ran.includes(side));
  const none = others.filter((side) => !total(rows, side).toReview), unjudged = others.filter((side) => !none.includes(side));
  const shared = inCommon(rows), finished = ran.map((side) => ({ side, ...total(shared, side) })), all = named(ran.map(letter));
  if (ran.length > 1 && !comparable(rows)) return { title: "No comparison", text: `${all} have no check in common with a result.` };
  const scores = [
    ...(!shared.length ? [`${all} have no check in common with a result.`] : ran.length > 1 && shared.length < rows.length ? [`This counts only the ${shared.length} of ${rows.length} checks with a result for each of ${all}.`] : []),
    ...(shared.length && ran.length ? [`${finished.map(({ side, passed, of }) => `${letter(side)} got ${passed} of ${of} checks right`).join(", ")}.`] : []),
    ...(none.length ? [`${named(none.map(letter))} did not finish any conversation.`] : []),
    ...(unjudged.length ? [`Only you can tell how ${named(unjudged.map(letter))} did: read the replies.`] : []),
  ].join(" ");
  if (sides.length === 1 && finished.length) return { title: `${finished[0].passed} of ${finished[0].of} checks right`, text: "Only one version was run, so there is nothing to compare it with." };
  if (finished.length < 2) return { title: "No comparison", text: scores };
  const forOthers = `${count(reasons.length, "check")} failed for different reasons`;
  if (!changed.length) return { title: reasons.length ? `The same checks passed, but ${forOthers}` : "No result differs", text: scores };
  const better = finished.map(({ side }) => ({ side, n: changed.filter((row) => best(row).has(side)).length })).filter(({ n }) => n);
  const level = shared.length > 0 && finished.every(({ passed, of }) => passed * finished[0].of === finished[0].passed * of);
  const two = finished.length === 2, differ = count(changed.length, "result differs", "results differ");
  return {
    title: !two ? differ : better.length === 2 ? "Each version is better at something" : `${letter(better[0].side)} is better`,
    text: `${scores} ${level ? "The totals are the same, but" : "In all,"} ${differ}${
      two ? `: ${named(better.map(({ side, n }) => `${letter(side)} is better in ${n}`))}` : ""}.${reasons.length ? ` ${forOthers}, but as often in each version.` : ""}`,
  };
}

/** The checks that count for every side with a finished run. Totals over different checks cannot be compared. */
function inCommon(rows: Row[]): Row[] {
  const ran = rows[0].sides.map((_, side) => side).filter((side) => total(rows, side).of);
  return rows.filter((row) => ran.every((side) => judged(row.sides[side]).length));
}

/** Whether a check counts for two sides. */
const comparable = (rows: Row[]) => rows.some((row) => row.sides.filter((checks) => judged(checks).length).length > 1);

/** The sides that did best at a check that differs. */
function best(row: Row): Set<number> {
  const top = Math.max(...row.sides.filter((checks) => judged(checks).length).map(rate));
  return new Set(row.sides.flatMap((checks, side) => judged(checks).length && rate(checks) === top ? [side] : []));
}

export function page(result: Result): string {
  const { sides, cases } = result, compared = compare(result), { rows, changed } = compared, differing = [...changed, ...compared.reasons];
  const { title, text } = headline(sides, compared), common = inCommon(rows), counted = common.length ? common : rows;
  const messages = cases.reduce((sum, test) => sum + test.steps.length, 0);
  const id = (row: Row) => `check-${row.case}-${row.step}-${row.kind.replace(" ", "-")}`;
  const mark = (checks: Checked[], row: Row) => `${icon(stateOf(checks))}${judged(checks).length && row.sides.some((other) => other.length > 1) ? ` ${passes(checks)} of ${judged(checks).length}` : ""}`;
  const message = (row: Row) => html(cases[row.case].steps[row.step].text);
  const toJudge = (row: Row) => row.sides.some((checks) => checks.some(({ result }) => result === "to review"));
  const reasons = (checks: Checked[]) => [...new Set(checks.flatMap((check) => check.failure ? [failures[check.failure]] : []))].join(". ");
  const score = ({ passed, of }: { passed: number; of: number }) => of
    ? `<span class="score">${passed} of ${of}</span><span class="bar"><i style="width:${100 * passed / of}%"></i></span>` : "–";
  const review = sides.map((_, side) => total(rows, side).toReview);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<link rel="icon" href="data:,">
<title>Relay memory test: ${html(title)}</title>
<style>${style}</style>
</head>
<body style="--sides:${sides.length}">
<header>
<p class="what">Relay memory test · <time datetime="${result.date}">${new Date(result.date).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" })}</time></p>
<h1>${title}</h1>
<p class="lead">${text}</p>
<ul class="versions">${sides.map(({ model, commit, uncommitted, runs, usd: cost }, side) => {
    const unfinished = runs.flatMap((run) => "unfinished" in run ? [run.unfinished] : []), better = changed.filter((row) => best(row).has(side));
    return `<li>${badge(side)}<div><strong>${html(model)}</strong><span>Relay ${html(commit)}${uncommitted ? " with uncommitted changes" : ""}</span><span>${
      count(runs.length / cases.length, "run")} of each conversation · ${usd(cost)}</span>${unfinished.length
      ? `<span class="unfinished">${icon("unknown")} ${runs.length - unfinished.length} of ${count(runs.length, "conversation")} finished, and only those count. ${html([...new Set(unfinished)].join(" "))}</span>` : ""}${better.length
      ? `<p>▲ Better here:</p><ul>${better.map((row) => `<li><a href="#${id(row)}">${message(row)}</a></li>`).join("")}</ul>` : ""}</div></li>`;
  }).join("")}</ul>
</header>
<main>
<section>
<h2>Totals</h2>
<table class="totals"><thead><tr><th scope="col">Checks that came out right</th>${sides.map((_, side) => `<th scope="col">${badge(side)}</th>`).join("")}</tr></thead>
<tbody>${kinds.map(([kind, name, about]) => `<tr><th scope="row">${name}<small>${about}</small></th>${sides.map((_, side) => `<td>${score(total(counted, side, kind))}</td>`).join("")}</tr>`).join("")}
<tr class="all"><th scope="row">All</th>${sides.map((_, side) => `<td>${score(total(counted, side))}</td>`).join("")}</tr>${review.some(Boolean)
    ? `<tr><th scope="row">To be judged by you<small>The text alone does not tell whether these are right. They are in no total</small></th>${review.map((n) => `<td>${n}</td>`).join("")}</tr>` : ""}</tbody></table>
</section>
${sides.length < 2 ? "" : `<section>
<h2>What differs</h2>
${differing.length ? "" : `<p>${comparable(rows) ? "Nothing. Every check that could be compared came out the same." : "Nothing could be compared: no check has a result for two versions."}</p>`}
${differing.map((row) => {
    const winners = changed.includes(row) ? best(row) : new Set();
    return `<article id="${id(row)}"><header><p class="kind">${kinds.find(([kind]) => kind === row.kind)![1]} · ${sent(cases[row.case], row.step)}</p><p class="message">“${message(row)}”</p><p class="wanted">${html(wanted(row))}</p></header>
<div class="cells">${row.sides.map((_, side) => cell(row, side, winners.has(side))).join("")}</div></article>`;
  }).join("\n")}
</section>`}
<section>
<h2>Every message</h2>
${cases.map((test, index) => `<h3 class="case">${html(test.name)}</h3>
<ol class="steps">${test.steps.map((step, at) => `<li><p class="message">“${html(step.text)}” <small>${sent(test, at)}</small></p>${
    rows.filter((row) => row.case === index && row.step === at).map((row) => `<div class="result${differing.includes(row) ? " differs" : ""}"><p>${html(wanted(row))}${
      differing.includes(row) ? ` <a href="#${id(row)}">◆ Differs</a>` : ""}</p>${row.sides.map((checks, side) => `<p>${badge(side)} ${mark(checks, row)} <small>${reasons(checks)}</small></p>`).join("")}${
      differing.includes(row) ? "" : `<details${toJudge(row) ? " open" : ""}><summary>Replies and values</summary><div class="cells">${row.sides.map((_, side) => cell(row, side)).join("")}</div></details>`}</div>`).join("")}</li>`).join("")}</ol>`).join("\n")}
</section>
</main>
<footer><p>${count(messages, "made-up message")} can show a clear fault. They cannot show a small difference, and they are not your real use of Relay.</p></footer>
</body>
</html>
`;
}

const style = `
:root{color-scheme:light dark;--page:light-dark(#f6f6f3,#17181a);--card:light-dark(#fff,#1f2124);--ink:light-dark(#1d1f21,#ececea);--soft:light-dark(#5b5f63,#a7abaf);--line:light-dark(#d9dad6,#383b3f);--right:light-dark(#17693f,#6cc794);--wrong:light-dark(#b3261e,#ff9a8f);--unsure:light-dark(#7a5600,#e6bb5c);--wrong-back:light-dark(#fdf1ef,#2f2020)}
*,:before,:after{box-sizing:border-box}
body{margin:0 auto;max-width:max(60rem,calc(var(--sides)*24rem));padding:2rem 1.25rem 3rem;background:var(--page);color:var(--ink);font:1rem/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3,h4,p,ul,ol,blockquote{margin:0;padding:0}
h1{font-size:2rem;line-height:1.2;margin:.25rem 0 .5rem;text-wrap:balance}
h2{font-size:1.3rem;margin:2.5rem 0 .75rem}
h3{font-size:1rem}
h4{font-size:.8rem;font-weight:600;color:var(--soft);margin-top:.9rem}
small{color:var(--soft);font-size:.85rem;font-weight:400}
a{color:inherit}
.what,.kind{color:var(--soft);font-size:.9rem}
.lead{font-size:1.1rem;max-width:44rem}
.badge{display:inline-grid;place-items:center;width:1.5rem;height:1.5rem;border:1.5px solid var(--ink);border-radius:.3rem;font-size:.85rem;line-height:1;flex:none}
.icon{width:1.25rem;height:1.25rem;vertical-align:-.25rem;flex:none;fill:none;stroke:var(--card);stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.icon.right circle{fill:var(--right);stroke:none}.icon.wrong rect{fill:var(--wrong);stroke:none}
.icon.unknown .shape,.icon.review .shape{fill:var(--unsure);stroke:none}.icon.some .shape{fill:var(--unsure);stroke:none}.icon.some .ring{stroke:var(--unsure)}.icon.none path{stroke:var(--soft)}
.versions{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));gap:.75rem 1.5rem;margin-top:1.25rem}
.versions>li{display:flex;gap:.7rem}.versions div>span{display:block;color:var(--soft);font-size:.9rem}.versions div>.unfinished{color:var(--unsure)}.versions div p{margin-top:.5rem}.versions ul{padding-left:1.2rem}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;vertical-align:top;padding:.6rem .75rem .6rem 0;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}
thead th{border:0;font-size:.85rem;color:var(--soft);font-weight:400}thead .badge{color:var(--ink);font-weight:700}
tbody th small{display:block}
td{width:calc(55%/var(--sides))}
.all th,.all td{border-top:2px solid var(--ink);font-weight:700}
.bar{display:block;height:.4rem;max-width:12rem;border:1px solid var(--soft);border-radius:.2rem;margin-top:.25rem;overflow:hidden}.bar i{display:block;height:100%;background:var(--ink)}
article{background:var(--card);border:1px solid var(--line);border-radius:.6rem;padding:1.1rem;margin-bottom:1rem;scroll-margin-top:1rem}
.judge{margin-top:.5rem;padding-left:.7rem;border-left:3px solid var(--unsure);font-size:.95rem}.message{font-weight:600}.wanted{margin-top:.15rem}
.cells{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:.9rem;margin-top:.9rem}
.cell{border:1.5px solid var(--line);border-radius:.45rem;padding:.8rem .9rem}
.cell>h3{display:flex;align-items:center;gap:.45rem}
.cell.wrong{border:2px dashed var(--wrong);background:var(--wrong-back)}.cell.some{border:2px dotted var(--unsure)}.cell.right{border-color:var(--right)}
.better{margin-left:auto;border:1.5px solid var(--right);color:var(--right);border-radius:1rem;padding:0 .6rem;font-size:.85rem}
.failure{margin-top:.6rem;font-weight:700}.failure span{font-weight:400}
.cell ul{list-style:none}.cell li small{display:block}.cell ul li+li{margin-top:.35rem}
blockquote{border-left:3px solid var(--line);padding-left:.7rem;white-space:pre-wrap}
.moments{list-style:none}.moments li{position:relative;padding-left:1.2rem;display:flex;justify-content:space-between;gap:1rem}.moments li small{font-variant-numeric:tabular-nums;white-space:nowrap}
.moments li:before{content:"";position:absolute;left:.1rem;top:.475rem;width:.55rem;height:.55rem;border:2px solid var(--soft);border-radius:50%}
.moments li+li:after{content:"";position:absolute;left:calc(.375rem - 1px);top:-.475rem;height:.95rem;border-left:2px solid var(--line)}
details{margin-top:.9rem}summary{cursor:pointer}.result details{grid-column:1/-1;margin:0;font-size:.95rem}.result summary{color:var(--soft);font-size:.85rem}.other{border-top:1px solid var(--line);margin-top:.7rem;padding-top:.7rem}
.case{margin:1.5rem 0 .5rem}
.steps{padding-left:1.6rem}.steps>li{padding:.7rem 0 .7rem .3rem;border-top:1px solid var(--line)}.steps .message{font-weight:400}.steps .message small{display:block}
.result{display:grid;grid-template-columns:minmax(0,1.2fr) repeat(var(--sides),minmax(0,1fr));gap:.25rem 1rem;margin-top:.4rem}
.result.differs{border-left:3px solid var(--ink);padding-left:.7rem;margin-left:-.85rem}
footer{margin-top:2.5rem;padding-top:1rem;border-top:1px solid var(--line);color:var(--soft)}
@media(max-width:40rem){h1{font-size:1.6rem}body{padding:1.25rem 1rem 2rem}article{padding:.9rem .8rem}.result{grid-template-columns:minmax(0,1fr)}tbody th small{font-size:.8rem}}
`;
