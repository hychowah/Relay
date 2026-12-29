// The page on which the user reviews a study. It shows private text, so it is
// served to this computer alone, answers only the address it was given, and
// lets the browser keep nothing.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { type HttpBindings, serve } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { type ChatCheck, charactersOf, type Decision, type Draft, type ExpectedFact, type Frozen, type Study, type StudyQuestion } from "../../server/evaluation/index.ts";
import { MemoryError } from "../../server/memory/index.ts";
import { html, icon, shapes, style as shared } from "./page.ts";

type Served = Hono<{ Bindings: HttpBindings }>;

const headers = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  // Not "no-referrer", with which a browser hides the origin of the page's own forms.
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

/** Serves routes on this computer, under a path that nobody can guess, until `close`. */
async function local(routes: (base: string) => Served) {
  const base = `/${randomBytes(32).toString("base64url")}`, app: Served = new Hono();
  let host = "";
  app.use(async (c, next) => {
    // Another site can lead the browser here, by a name of its own or with a form.
    if (c.req.header("host") !== host || c.req.method !== "GET" && c.req.header("origin") !== `http://${host}`) return c.body(null, 403);
    await next();
    for (const [name, value] of Object.entries(headers)) c.header(name, value);
  });
  app.route(base, routes(base));
  app.notFound((c) => c.body(null, 404));
  app.onError((error, c) => c.html(page("This did not work", `<p class="lead">${error instanceof MemoryError ? html(error.message) : "The page failed."}</p><p><a href="${base}">Back to the list</a></p>`), 409));
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  if (!server.listening) await once(server, "listening");
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { address: `http://${host}${base}`, close: () => { server.close(); if ("closeAllConnections" in server) server.closeAllConnections(); } };
}

const kinds: Record<StudyQuestion["kind"] | ChatCheck["kind"], string> = {
  lookup: "Look up a value", calculation: "Calculation", table: "Table", figure: "Figure", premise: "Wrong assumption in the question", missing: "Not in the sources",
  unnamed: "App not named", named: "App named", rewrite: "Rewrite, no search needed", denied: "App not allowed", decision: "Uses a decision of a project", editions: "Editions that contradict each other", note: "Missing table note",
};
const states = { confirmed: ["right", "Confirmed"], "needs a change": ["wrong", "Needs a change"], open: ["unknown", "To be reviewed"] } as const;
const state = (decision: Decision | null) => {
  const [name, label] = states[decision ?? "open"];
  return `<span class="state">${icon(name, "", shapes[name])} ${label}</span>`;
};
/** Without the digits that only the sum of two fractions brings. */
const amount = (n: number) => n.toLocaleString("en-GB", { maximumSignificantDigits: 12 });
const plural = (n: number, one: string) => `${amount(n)} ${one}${n === 1 ? "" : "s"}`;

/** The title says nothing of the study, since the browser's history keeps it. */
const page = (heading: string, body: string) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>Relay study</title>
<style>${style}</style>
</head>
<body>
<header><p class="what">Relay study</p><h1>${heading}</h1></header>
<main>${body}</main>
</body>
</html>
`;

/** Any JSON for reading: names with what they hold, and lists as lists. */
const readable = (value: unknown): string => Array.isArray(value)
  ? value.length ? `<ol>${value.map((one) => `<li>${readable(one)}</li>`).join("")}</ol>` : "<p>Empty list</p>"
  : typeof value === "object" && value !== null
    ? `<dl>${Object.entries(value).map(([name, one]) => `<dt>${html(name)}</dt><dd>${readable(one)}</dd>`).join("")}</dl>`
    : `<p class="given">${html(String(value))}</p>`;

function expectation({ fact, value, unit = "", tolerance, also }: ExpectedFact): string {
  const shown = (n: number) => `${amount(n)} ${html(unit)}`.trim();
  return `<li><p class="given">${html(fact)}</p>${value === undefined ? "" : `<p>Right: <strong>${tolerance ? `${shown(value - tolerance)} to ${shown(value + tolerance)}` : `exactly ${shown(value)}`}</strong>${
    tolerance ? ` <small>${shown(value)} ± ${shown(tolerance)}</small>` : ""}</p>`}${also?.length ? `<p>Also right:</p><ul>${also.map((one) => `<li>${html(one)}</li>`).join("")}</ul>` : ""}</li>`;
}
const expectations = (expects: ExpectedFact[]) => `<section><h2>A right answer says</h2><ul class="plain">${expects.map(expectation).join("")}</ul></section>`;

function questionBody(one: StudyQuestion, { source: { budget }, overBudget }: Draft, base: string): string {
  const picture = (name: string, label: string) => `<img src="${base}/pictures/${name}" alt="${html(label)}">`;
  return `<section><h2>Question, as every model gets it</h2><blockquote>${html(one.text)}</blockquote></section>
${expectations(one.expects)}
<section><h2>Where it stands</h2>${one.sources.map(({ revision, title, page, picture: name }) =>
    `<figure><figcaption>${html(title)}, page ${html(page)} <small>${html(revision)}</small></figcaption>${name ? picture(name, `Page ${page}`) : "<p>No picture of this page.</p>"}</figure>`).join("") || "<p>No source.</p>"}</section>
<section><h2>Verified material</h2><p>In one of three runs the model gets this in place of what the app finds. It must be right, and say no more than the sources do.</p>
<p${overBudget.includes(one.id) ? ' class="over"' : ""}><small>${plural(charactersOf(one.verified.data), "character")} of at most ${amount(budget.characters)}, ${plural(one.verified.pictures.length, "picture")} of at most ${amount(budget.pictures)}</small></p>
${readable(one.verified.data)}${one.verified.pictures.map((name, index) => `<figure>${picture(name, `Picture ${index + 1} of the verified material`)}</figure>`).join("")}</section>`;
}

const consults = { yes: "Yes", no: "No", either: "Either is right" };
const chatBody = (one: ChatCheck, { source: { app } }: Draft) => `<section><h2>Message</h2><blockquote>${html(one.text)}</blockquote></section>
<section><h2>Situation</h2><dl><dt>App on the screen</dt><dd>${html(one.screen)}</dd><dt>${html(app.name)} in this chat</dt><dd>${one.without ? "Not allowed" : "Allowed"}</dd>${
  one.decided ? `<dt>Decided before in the project ${html(one.decided.project)}</dt><dd>${html(one.decided.name)}: ${html(one.decided.content)}</dd>` : ""}</dl></section>
<section><h2>Should Relay consult ${html(app.name)}?</h2><p>${consults[one.consults]}</p></section>
${expectations(one.expects)}`;

/** Questions and chat checks together, in the order of the review. */
const items = (draft: Draft) => [...draft.questions, ...draft.chats];
const open = (draft: Draft) => items(draft).filter(({ id }) => draft.reviews.get(id)!.decision === null);

function item(draft: Draft, id: string, base: string): string | undefined {
  const all = items(draft), index = all.findIndex((one) => one.id === id), one = all[index];
  if (!one) return undefined;
  const { stamp, decision } = draft.reviews.get(id)!, to = (other: typeof one | undefined, label: string) => other ? `<a href="${base}/items/${other.id}">${label}</a>` : "";
  return page(`${"verified" in one ? "Question" : "Chat check"} ${id}`, `<p>${state(decision)} · ${kinds[one.kind]}${"heldOut" in one && one.heldOut ? " · Held out" : ""}</p>
<nav><a href="${base}">List</a>${to(all[index - 1], "Previous")}${to(all[index + 1], "Next")}<small>${index + 1} of ${all.length}</small></nav>
<article>${"verified" in one ? questionBody(one, draft, base) : chatBody(one, draft)}</article>
<form class="decide" method="post"><input type="hidden" name="stamp" value="${stamp}">
<button name="decision" value="confirmed">Confirm</button><button name="decision" value="needs a change">Needs a change</button></form>`);
}

function overview(draft: Draft, base: string): string {
  const { questions, chats, reviews, source, overBudget, fingerprint } = draft, waiting = open(draft), of = (wanted: Decision) => [...reviews.values()].filter(({ decision }) => decision === wanted).length;
  const table = (name: string, rows: Array<StudyQuestion | ChatCheck>) => rows.length ? `<section><h2>${name}</h2><table><thead><tr><th scope="col">Id</th><th scope="col">Kind</th><th scope="col">Review</th></tr></thead><tbody>${rows.map((one) =>
    `<tr><th scope="row"><a href="${base}/items/${one.id}">${one.id}</a></th><td>${kinds[one.kind]}${"heldOut" in one && one.heldOut ? " <small>Held out</small>" : ""}</td><td>${state(reviews.get(one.id)!.decision)}${
      overBudget.includes(one.id) ? ' <span class="over">Verified material over the budget</span>' : ""}</td></tr>`).join("")}</tbody></table></section>` : "";
  const missing = questions.filter(({ kind }) => kind === "missing").length;
  const calls: Array<[string, { operation: string; arguments: object }]> = [["What the app holds", source.revisions], ["Search", source.search], ["Pictures", source.pictures]];
  const blocked = waiting.length || of("needs a change") ? "You can freeze the study once everything is confirmed." : overBudget.length ? "You can freeze the study once all verified material fits the budget." : undefined;
  return page("Review the study", `<p class="lead">${of("confirmed")} confirmed, ${of("needs a change")} to be changed, ${waiting.length} to be reviewed.</p>
${waiting.length ? `<p><a class="button" href="${base}/items/${waiting[0].id}">Review ${waiting[0].id}</a></p>` : ""}
<p>${plural(questions.length, "question")}: ${questions.length - missing} with an answer in the sources, ${missing} without, ${questions.filter(({ heldOut }) => heldOut).length} held out from tuning. ${plural(chats.length, "chat check")}.</p>
${table("Questions", questions)}${table("Chat checks", chats)}
<section><h2>Where the evidence comes from</h2><dl><dt>App</dt><dd>${html(source.app.name)} at ${html(source.app.serverUrl)}</dd>${calls.map(([name, { operation, arguments: given }]) =>
    `<dt>${name}</dt><dd>${html(operation)} <small>${html(JSON.stringify(given))}</small></dd>`).join("")}<dt>Most that a model gets with a question</dt><dd>${plural(source.budget.characters, "character")} and ${plural(source.budget.pictures, "picture")}</dd></dl></section>
<section><h2>Freeze</h2><p>After the freeze these questions, the verified material and the source stay as they are. A change then needs a new study.</p>${blocked ? `<p><strong>${blocked}</strong></p>`
    : `<form method="post" action="${base}/freeze"><button name="fingerprint" value="${fingerprint}">Freeze the study</button></form>`}</section>`);
}

/** Serves the review of a study that is not frozen. `frozen` comes when the user has frozen it there and has the answer. */
export async function confirmPage(study: Study): Promise<{ address: string; frozen: Promise<Frozen>; close(): void }> {
  let done: (frozen: Frozen) => void;
  const frozen = new Promise<Frozen>((resolve) => { done = resolve; });
  const text = async (c: Context, name: string) => String((await c.req.parseBody())[name]);
  const { address, close } = await local((base) => new Hono<{ Bindings: HttpBindings }>()
    .get("/", (c) => c.html(overview(study.draft(), base)))
    .get("/items/:id", (c) => {
      const shown = item(study.draft(), c.req.param("id"), base);
      return shown ? c.html(shown) : c.notFound();
    })
    .get("/pictures/:name", (c) => {
      const picture = study.draft().pictures.get(c.req.param("name"));
      return picture ? c.body(new Uint8Array(picture), 200, { "Content-Type": "image/png" }) : c.notFound();
    })
    .post("/items/:id", async (c) => {
      const decision = await text(c, "decision"), id = c.req.param("id");
      if (decision !== "confirmed" && decision !== "needs a change") return c.body(null, 400);
      study.review(id, await text(c, "stamp"), decision);
      const draft = study.draft(), all = items(draft), waiting = open(draft), here = all.findIndex((one) => one.id === id);
      const next = waiting.find((one) => all.indexOf(one) > here) ?? waiting[0];
      return c.redirect(next ? `${base}/items/${next.id}` : base, 303);
    })
    .post("/freeze", async (c) => {
      const kept = study.freeze(await text(c, "fingerprint"));
      c.env.outgoing.once("close", () => done(kept));
      return c.html(page("The study is frozen", `<p class="lead">Its fingerprint is</p><p><code>${kept.fingerprint}</code></p><p>The command shows it too, and has ended. You can close this page.</p>`));
    }));
  return { address, frozen, close };
}

const style = `${shared}body{max-width:60rem}
nav{display:flex;flex-wrap:wrap;gap:1rem;margin:.75rem 0 1rem}nav small{margin-left:auto}
article section:first-child h2{margin-top:0}article h2{font-size:1.05rem;margin:1.75rem 0 .5rem}
blockquote,.given{white-space:pre-wrap}blockquote{border-left:3px solid var(--line);padding-left:.8rem;font-size:1.1rem}
.plain{list-style:none}.plain>li+li{margin-top:.75rem}ul:not(.plain),ol{padding-left:1.5rem}
dl{margin:0}dt{color:var(--soft);font-size:.85rem;margin-top:.5rem}dd{margin:0}dd dl,dd ol{border-left:1px solid var(--line);padding-left:.9rem}dd ol{padding-left:2rem}
figure{margin:.75rem 0}img{display:block;max-width:100%;height:auto;margin-top:.4rem;border:1px solid var(--line);background:#fff}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.5rem .75rem .5rem 0;border-top:1px solid var(--line)}thead th{border:0;font-size:.85rem;color:var(--soft);font-weight:400}
.state{white-space:nowrap}.over{color:var(--wrong);font-weight:600}.over small{color:inherit}
button,.button{display:inline-block;font:inherit;font-weight:600;padding:.55rem 1.1rem;border:1.5px solid var(--ink);border-radius:.45rem;background:var(--card);color:var(--ink);text-decoration:none;cursor:pointer}
button[value=confirmed],.button,button[name=fingerprint]{background:var(--ink);color:var(--page)}
:focus-visible{outline:3px solid var(--right);outline-offset:2px}
.decide{position:sticky;bottom:0;display:flex;flex-wrap:wrap;gap:.75rem;padding:.8rem 0;background:var(--page);border-top:1px solid var(--line)}
code{font-size:1rem}main>p+p,main>section{margin-top:.75rem}
`;
