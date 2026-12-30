// The pages on which the user reviews a study, allows a paid run and grades the
// answers. They show private text, so they listen on loopback,
// answer only the PC and Relay local addresses, and forbid caching.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { type HttpBindings, serve } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { type Asking, type Called, type ChatCheck, type ChatRun, charactersOf, type Decision, type Draft, type Exact, type Frozen, type Rough, shown, type Shown, type Study, type StudyModels, type StudyQuestion, type StudyRun, supportOf, verdictOf } from "../../server/evaluation/index.ts";
import { MemoryError } from "../../server/memory/index.ts";
import { amount, expectations, html, icon, plural, shapes, studyPage as page } from "./page.ts";
import { callName, dollars, endings, given, kindNames as kinds, reachedNames, stateName, supports, verdictNames } from "./study-report.ts";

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
  let port: number;
  app.use(async (c, next) => {
    // Another site can lead the browser here, by a name of its own or with a form.
    const host = c.req.header("host");
    if (host !== `127.0.0.1:${port}` && host !== `relay.localhost:${port}`) return c.body(null, 403);
    if (c.req.method !== "GET" && c.req.header("origin") !== `http://${host}`) return c.body(null, 403);
    await next();
    for (const [name, value] of Object.entries(headers)) c.header(name, value);
  });
  app.route(base, routes(base));
  app.notFound((c) => c.body(null, 404));
  app.onError((error, c) => c.html(page("This did not work", `<p class="lead">${error instanceof MemoryError ? html(error.message) : "The page failed."}</p><p><a href="${base}">Back to the list</a></p>`), 409));
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  if (!server.listening) await once(server, "listening");
  port = (server.address() as AddressInfo).port;
  return { address: `http://127.0.0.1:${port}${base}`, close: () => { server.close(); if ("closeAllConnections" in server) server.closeAllConnections(); } };
}

const states = { confirmed: ["right", "Confirmed"], "needs a change": ["wrong", "Needs a change"], open: ["unknown", "To be reviewed"] } as const;
const state = (decision: Decision | null) => {
  const [name, label] = states[decision ?? "open"];
  return `<span class="state">${icon(name, "", shapes[name])} ${label}</span>`;
};
/** Any JSON for reading: names with what they hold, and lists as lists. */
const readable = (value: unknown): string => Array.isArray(value)
  ? value.length ? `<ol>${value.map((one) => `<li>${readable(one)}</li>`).join("")}</ol>` : "<p>Empty list</p>"
  : typeof value === "object" && value !== null
    ? `<dl>${Object.entries(value).map(([name, one]) => `<dt>${html(name)}</dt><dd>${readable(one)}</dd>`).join("")}</dl>`
    : `<p class="given">${html(String(value))}</p>`;

const picture = (base: string, name: string, label: string) => `<figure><img src="${base}/pictures/${name}" alt="${html(label)}"></figure>`;
const sourcesOf = (sources: StudyQuestion["sources"], base: string) => `<section><h2>Where it stands</h2>${sources.map(({ revision, title, page, picture: name }) =>
  `<p>${html(title)}, page ${html(page)} <small>${html(revision)}</small></p>${name ? picture(base, name, `Page ${page}`) : "<p>No picture of this page.</p>"}`).join("") || "<p>No source.</p>"}</section>`;
const sendPicture = (c: Context, bytes: Buffer) => c.body(new Uint8Array(bytes), 200, { "Content-Type": "image/png" });

function questionBody(one: StudyQuestion, { source: { budget }, overBudget }: Draft, base: string): string {
  return `<section><h2>Question, as every model gets it</h2><blockquote>${html(one.text)}</blockquote></section>
${expectations(one.expects)}
${sourcesOf(one.sources, base)}
<section><h2>Verified material</h2><p>In one of three runs the model gets this in place of what the app finds. It must be right, and say no more than the sources do.</p>
<p${overBudget.includes(one.id) ? ' class="over"' : ""}><small>${plural(charactersOf(one.verified.data), "character")} of at most ${amount(budget.characters)}, ${plural(one.verified.pictures.length, "picture")} of at most ${amount(budget.pictures)}</small></p>
${readable(one.verified.data)}${one.verified.pictures.map((name, index) => picture(base, name, `Picture ${index + 1} of the verified material`)).join("")}</section>`;
}

const consults = { yes: "Yes", no: "No", either: "Either is right" };
const chatBody = (one: ChatCheck, { source: { app } }: Draft, base: string) => `<section><h2>Message</h2><blockquote>${html(one.text)}</blockquote></section>
<section><h2>Situation</h2><dl><dt>App on the screen</dt><dd>${html(one.screen)}</dd><dt>${html(app.name)} in this chat</dt><dd>${one.without ? "Not allowed" : "Allowed"}</dd>${
  one.decided ? `<dt>Decided before in the project ${html(one.decided.project)}</dt><dd>${html(one.decided.name)}: ${html(one.decided.content)}</dd>` : ""}</dl></section>
<section><h2>Should Relay consult ${html(app.name)}?</h2><p>${consults[one.consults]}</p></section>
${expectations(one.expects)}${one.sources ? sourcesOf(one.sources, base) : ""}`;

/** Questions and chat checks together, in the order of the review. Of a frozen study only those with a corrected fact. */
const items = (draft: Draft) => [...draft.questions, ...draft.chats].filter(({ id }) => !draft.differs || draft.differs.facts.includes(id));
const open = (draft: Draft) => items(draft).filter(({ id }) => draft.reviews.get(id)!.decision === null);

function item(draft: Draft, id: string, base: string, kept?: Frozen): string | undefined {
  const all = items(draft), index = all.findIndex((one) => one.id === id), one = all[index];
  if (!one) return undefined;
  const { stamp, decision } = draft.reviews.get(id)!, to = (other: typeof one | undefined, label: string) => other ? `<a href="${base}/items/${other.id}">${label}</a>` : "";
  return page(`${"verified" in one ? "Question" : "Chat check"} ${id}`, `<p>${state(decision)} · ${kinds[one.kind]}${"heldOut" in one && one.heldOut ? " · Held out" : ""}</p>
<nav><a href="${base}">List</a>${to(all[index - 1], "Previous")}${to(all[index + 1], "Next")}<small>${index + 1} of ${all.length}</small></nav>
<article>${kept ? expectations([...kept.questions, ...kept.chats].find((other) => other.id === id)!.expects, "Until now a right answer said") : ""}${"verified" in one ? questionBody(one, draft, base) : chatBody(one, draft, base)}</article>
<form class="decide" method="post"><input type="hidden" name="stamp" value="${stamp}">
<button name="decision" value="confirmed">Confirm</button><button name="decision" value="needs a change">Needs a change</button></form>`);
}

/** A frozen study with corrected facts. */
function corrections(draft: Draft, base: string): string {
  const all = items(draft), waiting = open(draft), blocked = all.some(({ id }) => draft.reviews.get(id)!.decision !== "confirmed");
  return page("Correct what a right answer says", `<p class="lead">In a frozen study only this can change. The questions, the answers and the grades so far stay, and the report shows the result by the old facts and by the new.</p>
<ul>${all.map(({ id }) => `<li><a href="${base}/items/${id}">${id}</a> ${state(draft.reviews.get(id)!.decision)}</li>`).join("")}</ul>${waiting.length ? `<p><a class="button" href="${base}/items/${waiting[0].id}">Review ${waiting[0].id}</a></p>` : ""}
<section><h2>Freeze the correction</h2><p>The answers to these questions then need a new verdict. A run that is not over cannot go on after this.</p>${blocked ? "<p><strong>You can freeze it once each correction is confirmed.</strong></p>"
    : `<form method="post" action="${base}/freeze"><button name="fingerprint" value="${draft.fingerprint}">Freeze the correction</button></form>`}</section>`);
}

function overview(draft: Draft, base: string): string {
  if (draft.differs) return corrections(draft, base);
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
<section><h2>Freeze</h2><p>After the freeze these questions, the verified material and the source stay as they are. Only what a right answer says can still be corrected. Any other change needs a new study.</p>${blocked ? `<p><strong>${blocked}</strong></p>`
    : `<form method="post" action="${base}/freeze"><button name="fingerprint" value="${fingerprint}">Freeze the study</button></form>`}</section>`);
}

const text = async (c: Context, name: string) => String((await c.req.parseBody())[name]);

/** Serves the review of a study that is not frozen, or of a correction to one that is. `frozen` comes when the user has frozen it there and has the answer. */
export async function confirmPage(study: Study): Promise<{ address: string; frozen: Promise<Frozen>; close(): void }> {
  let done: (frozen: Frozen) => void;
  const frozen = new Promise<Frozen>((resolve) => { done = resolve; });
  const { address, close } = await local((base) => new Hono<{ Bindings: HttpBindings }>()
    .get("/", (c) => c.html(overview(study.draft(), base)))
    .get("/items/:id", (c) => {
      const shown = item(study.draft(), c.req.param("id"), base, study.frozen());
      return shown ? c.html(shown) : c.notFound();
    })
    .get("/pictures/:name", (c) => {
      const bytes = study.draft().pictures.get(c.req.param("name"));
      return bytes ? sendPicture(c, bytes) : c.notFound();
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

/** What a run is asked with, in the words of its kind. */
const wordsOf = ({ plan }: StudyRun | ChatRun) => plan.kind === "answers" ? {
  one: "answer", many: "Answers", pictures: "Gets the pictures of its questions", holds: "What each request holds",
  left: "With a low limit some answers are left out as “not run”, and you can go on with a higher one.",
} : {
  one: "chat", many: "Chats", pictures: "Gets the pictures that the agent asks for", holds: "What the requests hold",
  left: "Once the limit is reached, or you press Stop, a chat under way breaks off. What it did cost is spent, and it is not asked again. The chats that did not begin are left out as “not run”, and you can go on with a higher limit.",
};

/** The versions of Relay that a run of chats tries. */
const versions = ({ plan: { sides, places } }: ChatRun) => `<section><h2>Which versions of Relay</h2><ul>${sides.map(({ model, commit, checkout }, side) =>
  `<li>${html(model)}, ${plural(places.filter((place) => place.side === side).length, "chat")}: commit ${html(commit)} <small>${html(checkout)}</small></li>`).join("")}</ul></section>`;

function cost(estimate: Exact | Rough): string {
  const held = "A request holds back the most that it can cost until its answer is there.";
  return "usd" in estimate ? `<p>About <strong>$${estimate.usd.toFixed(2)}</strong>. This is a guess, since nobody knows how many steps the agent takes. ${html(estimate.assumes)}</p>
<p>${held}` : `<p>What is sent alone: at most <strong>$${estimate.inputUsd.toFixed(2)}</strong>. With the longest possible answers: at most <strong>$${estimate.atMostUsd.toFixed(2)}</strong>.</p>
<p>Both count each byte as a token and DeepSeek at its peak price, so the real cost is usually much lower. ${held}`;
}

function asked(run: StudyRun | ChatRun, models: StudyModels, base: string): string {
  const { stamp, parts, sends, reads, estimate, spentUsd }: Asking<Exact | Rough> = run.asking(models), words = wordsOf(run), before = run.permissions(), left = [...run.outcomes().values()].filter(({ state }) => state === "not run").length;
  return page(`Allow run ${run.plan.id}?`, `<p class="lead">${before.length ? `This run has spent ${dollars(spentUsd)}. ${plural(left, words.one)} of ${run.plan.places.length} were not asked for yet.` : "Nothing has been sent yet. Nothing is sent before you allow it."}</p>
<section><h2>Who gets it</h2><table><thead><tr><th scope="col">Company</th><th scope="col">Model</th><th scope="col">${words.many}</th><th scope="col">Pictures</th></tr></thead><tbody>${parts.map(({ company, model, places, pictures }) =>
    `<tr><th scope="row">${html(company)}</th><td>${html(model)}</td><td>${places}</td><td>${pictures ? words.pictures : "Gets no pictures"}</td></tr>`).join("")}</tbody></table></section>${"offers" in run ? versions(run) : ""}
<section><h2>${words.holds}</h2><ul>${sends.map((one) => `<li>${html(one)}</li>`).join("")}</ul></section>${reads ? `
<section><h2>What the agent can ask the app for</h2><p>The agent may use any of these, and what it reads goes to the company.</p><dl>${reads.map(({ name, description }) => `<dt>${html(name)}</dt><dd>${html(description)}</dd>`).join("")}</dl></section>` : ""}
<section><h2>What the whole run can cost</h2>${cost(estimate)} ${words.left}</p></section>
${before.length ? `<section><h2>Permissions so far</h2><ul>${before.map((one) => `<li>${given(one)}</li>`).join("")}</ul></section>` : ""}
<form class="decide" method="post" action="${base}/allow"><input type="hidden" name="stamp" value="${stamp}"><label>Limit in US dollars for the whole run <input name="maxUsd" type="number" min="0.01" step="0.01" required></label><button class="main">Allow this run</button></form>`);
}

function progress(run: StudyRun | ChatRun, models: StudyModels, base: string): string {
  const { state, why: ended, maxUsd, spentUsd } = run.permission(models), counts = new Map<string, number>();
  for (const [id, one] of run.outcomes()) {
    const name = run.underWay.has(id) ? "Under way" : stateName(run, one.state);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return page(`Run ${run.plan.id} ${state === "given" ? "is allowed" : "has ended"}`, `<p class="lead">${dollars(spentUsd)} spent or held back${maxUsd === undefined ? "" : ` of at most $${maxUsd}`}.${ended ? ` It ended because ${endings[ended]}.` : ""}</p>
<dl>${[...counts].map(([name, n]) => `<dt>${name}</dt><dd>${n}</dd>`).join("")}</dl><p><a class="button" href="${base}">Show how far it is now</a></p>
<section><h2>Permissions</h2><ul>${run.permissions().map((one) => `<li>${given(one)}</li>`).join("")}</ul></section>
${state === "given" ? `<form method="post" action="${base}/stop"><p>Requests under way still end, since they are paid for.${"offers" in run ? " A chat under way breaks off after its request, and is not asked again." : ""} To go on later you allow the run again.</p><p><button>Stop</button></p></form>` : ""}
<p><small>This page ends with the command, which then says what came of the run.</small></p>`);
}

/** Serves what a run would send, for the user to allow it, and then how far it is. `allowed` comes once the run is allowed. */
export async function permissionPage(run: StudyRun | ChatRun, models: StudyModels): Promise<{ address: string; allowed: Promise<void>; close(): void }> {
  let done: () => void, open = run.permission(models).state === "given";
  const allowed = new Promise<void>((resolve) => { done = resolve; });
  if (open) done!();
  const { address, close } = await local((base) => new Hono<{ Bindings: HttpBindings }>()
    .get("/", (c) => c.html(open ? progress(run, models, base) : asked(run, models, base)))
    .post("/allow", async (c) => {
      const form = await c.req.parseBody();
      run.allow(models, { stamp: String(form.stamp), maxUsd: Number(form.maxUsd || Number.NaN) });
      open = true;
      done();
      return c.redirect(base, 303);
    })
    .post("/stop", (c) => {
      run.stop();
      return c.redirect(base, 303);
    }));
  return { address, allowed, close };
}

/** The answers that a person has to judge, by their own ids, which are random and so a random order. */
interface Queue { pass: "verdict" | "support"; ids: string[]; of: number }
/** All of a run. Every verdict comes before any look at the sources. */
function wholeRun(run: StudyRun | ChatRun): Queue {
  const all = [...run.grades()], waiting = (pass: Queue["pass"]) => all.filter(([, grade]) => grade[pass] === undefined).map(([id]) => id).sort(), first = waiting("verdict");
  return first.length ? { pass: "verdict", ids: first, of: all.length } : { pass: "support", ids: waiting("support"), of: all.length };
}
/** What a person checks after an AI, of all runs in one row. */
function checkList(study: Study): Queue {
  const all = study.ai.spotChecks();
  return { pass: "verdict", ids: all.filter(({ person }) => !person).map(({ id }) => id).sort(), of: all.length };
}
const choice = (name: string, options: Record<string, string>) => Object.entries(options).map(([value, label]) => `<label><input type="radio" name="${name}" value="${value}" required> ${label}</label>`).join("");

/** What the model of an answer was given, for whoever judges its support. */
function givenTo(given: NonNullable<Shown["sources"]>["given"], base: string): string {
  if (!given) return "<p>No source.</p>";
  return "calls" in given ? callsShown(given.calls, base) : `${readable(given.data)}${given.pictures.map((name, index) => picture(base, name, `Picture ${index + 1} that the model was given`)).join("")}`;
}
const callsShown = (calls: Called[], base: string) => calls.length ? `<ol>${calls.map((call) => `<li><h3>${html(callName(call))}</h3>${readable(call.input)}<p>${reachedNames[call.reached.text]}.</p><details><summary>What came back</summary>${readable(call.output)}</details>${
  call.picture ? picture(base, call.picture, "Picture that came back") : ""}</li>`).join("")}</ol>` : "<p>The agent asked no app for anything.</p>";

/** `runs`: those that the answers of the queue can be from. */
function grading(study: Study, runs: Array<StudyRun | ChatRun>, { pass, ids: [id], ids, of }: Queue, base: string): string {
  const left = `<small>${of - ids.length} of ${of} done</small>`;
  // So that the user sees a permission that is not theirs. Of all runs, since those of one would tell which run an answer is from.
  const allowed = runs.flatMap((run) => run.permissions()).map((one) => `<p><small>${given(one)}</small></p>`).join("");
  if (!id) return page("All answers are graded", `<p class="lead">The command has ended, and you can close this page. The step “report” writes the result.</p>`);
  const { asked, text, decided, expects, answer, cutShort, sources } = shown(study.frozen()!, runOf(runs, id)!, id, pass);
  const body = `<article><section><h2>${asked === "message" ? "Message" : "Question"}</h2><blockquote>${html(text)}</blockquote>${
    decided ? `<p>Decided before in the project ${html(decided.project)}: ${html(decided.name)}, ${html(decided.content)}</p>` : ""}</section>${expectations(expects)}<section><h2>Answer</h2><p class="given">${html(answer)}</p>${cutShort ? "<p><strong>It was cut off at the longest answer.</strong></p>" : ""}</section>`;
  if (!sources) return page("Is this answer right?", `<nav>${left}</nav>${body}</article>
<form class="decide" method="post" action="${base}/${id}"><fieldset>${choice("verdict", verdictNames)}</fieldset><button class="main">Keep this verdict</button><small>It does not change afterwards.</small></form>${allowed}`);
  return page("Do its sources support it?", `<nav>${left}</nav>${body}
<section><h2>What the model was given</h2>${givenTo(sources.given, base)}</section>${sourcesOf(sources.stands, base)}</article>
<form class="decide" method="post" action="${base}/${id}"><fieldset><legend>Page</legend>${choice("page", supports.page)}</fieldset><fieldset><legend>Conditions</legend>${choice("conditions", supports.conditions)}</fieldset>
<label>Claims without support <input name="unsupported" type="number" min="0" step="1" required></label><button class="main">Keep this</button></form>${allowed}`);
}
const runOf = (runs: Array<StudyRun | ChatRun>, id: string) => runs.find(({ plan }) => (plan.places as Array<{ id: string }>).some((place) => place.id === id));

/**
 * Serves the blind grading of a run or, without one, of the check list that a
 * person judges after an AI. It never tells the browser which answer had which
 * evidence, or which model or version gave it, nor what the AI said or why an
 * answer is on the list. What a chat consulted comes after every verdict.
 */
export async function gradePage(study: Study, run?: StudyRun | ChatRun): Promise<{ address: string; graded: Promise<void>; close(): void }> {
  let done: () => void;
  const graded = new Promise<void>((resolve) => { done = resolve; });
  const runs = run ? [run] : [...study.runs(), ...study.chatRuns()], queue = () => run ? wholeRun(run) : checkList(study);
  const { address, close } = await local((base) => new Hono<{ Bindings: HttpBindings }>()
    .get("/", (c) => {
      const now = queue();
      if (!now.ids.length) c.env.outgoing.once("close", () => done());
      return c.html(grading(study, runs, now, base));
    })
    .get("/pictures/:name", (c) => /^[0-9a-f]{64}\.png$/.test(c.req.param("name")) ? sendPicture(c, study.picture(c.req.param("name"))) : c.notFound())
    .post("/:place", async (c) => {
      const form = await c.req.parseBody(), id = c.req.param("place"), verdict = verdictOf(form.verdict), support = supportOf({ ...form, unsupported: Number(form.unsupported || Number.NaN) });
      const one = verdict ? { verdict } : support && { support };
      if (!one) return c.body(null, 400);
      // The rest of the study is not a person's to grade once an AI has.
      if (!run && (!verdict || !study.ai.spotChecks().some((check) => check.id === id))) return c.notFound();
      (run ?? runOf(runs, id)!).grade(id, one);
      return c.redirect(base, 303);
    }));
  return { address, graded, close };
}
