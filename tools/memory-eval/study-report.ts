// What a study shows of its runs: the private report, and the counts that the
// command may print, which hold ids and numbers and never a text.
import { type Arm, type ArmResult, arms, type Called, callFailed, type Captured, type ChatCheck, type ChatResult, chatResults, type ChatRun, consulted, type Counted, counted, type Delivered, type EndedBy, type Frozen, type Given, independent, type Loss, type Outcome, type PlaceState, placeStates, type SpotCheck, type Study, type StudyQuestion, type StudyRun, studyResult, type Support, type Verdict, verdicts } from "../../server/evaluation/index.ts";
import { amount, expectations, html, icon, plural, shapes, studyPage } from "./page.ts";

export const armNames: Record<Arm, string> = { A: "Without a source", B: "With what the app found", C: "With verified material" };
const stateNames: Record<PlaceState, string> = {
  "not run": "Not run", answered: "Answered", "cut short": "Cut short at the longest answer", "no text": "No text", "timed out": "Timed out", failed: "The provider or the agent failed",
  "broken off": "Broken off with the command", unavailable: "Unavailable: the app no longer has the source",
};
/** A chat also breaks off when the limit is reached or it is stopped between two requests. */
export const stateName = ({ plan }: StudyRun | ChatRun, state: PlaceState) => plan.kind === "chats" && state === "broken off" ? "Broken off before its answer" : stateNames[state];
export const kindNames: Record<StudyQuestion["kind"] | ChatCheck["kind"], string> = {
  lookup: "Look up a value", calculation: "Calculation", table: "Table", figure: "Figure", premise: "Wrong assumption in the question", missing: "Not in the sources",
  unnamed: "App not named", named: "App named", rewrite: "Rewrite, no search needed", denied: "App not allowed", decision: "Uses a decision of a project", editions: "Editions that contradict each other", note: "Missing table note",
};
export const reachedNames: Record<Delivered["text"], string> = { whole: "All of it reached the model", partly: "Only a part of it reached the model", not: "It did not reach the model" };
export const verdictNames: Record<Verdict, string> = { right: "Right", partly: "Partly right", wrong: "Wrong", abstained: "Says that it cannot tell" };
export const supports: { [Name in "page" | "conditions"]: Record<Support[Name], string> } = {
  page: { right: "Cites the right page", wrong: "Cites a wrong page", none: "Cites no page" },
  conditions: { stated: "States the conditions", missing: "Leaves out a condition", none: "There are none to state" },
};
const lossNames: Record<Loss, string> = {
  "no answer": "No answer came", "also with verified material": "The model was not right with verified material either", "nothing found": "The app found nothing",
  "not all delivered": "Not all of the evidence stood in the request", "only with the app's evidence": "Right with verified material, but not with what the app found", "not known": "Not known, since the answer with verified material has no verdict",
};
export const endings: Record<EndedBy, string> = {
  limit: "the next request did not fit under the limit", stopped: "you stopped it", unlisted: "a request was not on the list of what may leave", changed: "what the run sends has changed since", over: "every answer has a state",
};
export const dollars = (usd: number) => `$${usd.toFixed(4)}`;
export const given = ({ at, maxUsd, ended }: Given) => `Allowed at ${at} with a limit of $${maxUsd}${ended ? `. Ended at ${ended.at}, because ${endings[ended.why]}` : ""}.`;

const tallied = (counts: Record<string, number>, names: Record<string, string>) => Object.entries(counts).filter(([, n]) => n).map(([name, n]) => `${names[name].split(":")[0]}: ${n}`).join(". ");

const namesOf = (run: StudyRun | ChatRun) => Object.fromEntries(placeStates.map((state) => [state, stateName(run, state)]));

/** One run in counts. `held`: another command is at work, so an answer that looks broken off can be under way. */
export function runCounts(run: StudyRun | ChatRun, held = false): string {
  const outcomes = [...run.outcomes().values()], states = Object.fromEntries(placeStates.map((state) => [state, outcomes.filter((one) => one.state === state).length])), grades = [...counted(run).values()], by = graders(grades, "a person");
  return [`Run ${run.plan.id}, planned at ${run.plan.plannedAt}: ${plural(outcomes.length, run.plan.kind === "chats" ? "chat" : "answer")}. ${tallied(states, namesOf(run))}. Spent ${dollars(outcomes.reduce((sum, { usd }) => sum + usd, 0))}.`,
    ...held && states["broken off"] ? ["Another command is at work on this study, so what is broken off here can still be under way."] : [],
    ...run.permissions().map(given),
    ...grades.length ? [`Graded: ${grades.filter(({ verdict }) => verdict).length} of ${grades.length} answers have a verdict, and ${grades.filter(({ support }) => support).length} were checked against their sources.`] : [], ...by ? [by] : []].join("\n");
}

/** How many of these verdicts, or judgements of the support, are whose. */
const whose = (grades: Counted[], what: "verdictBy" | "supportBy") => ({ ai: grades.filter((one) => one[what] === "ai").length, person: grades.filter((one) => one[what] === "person").length });
/** Said wherever an AI gave a grade that counts, so that none passes for a person's. */
function graders(grades: Counted[], person: string): string {
  const said = whose(grades, "verdictBy"), judged = whose(grades, "supportBy");
  return said.ai || judged.ai ? `Verdicts that count: ${said.ai} by an AI, ${said.person} by ${person}. Checked against their sources: ${judged.ai} by an AI, ${judged.person} by ${person}.` : "";
}

const table = (head: string[], rows: string[][]) => `<table><thead><tr>${head.map((one) => `<th scope="col">${one}</th>`).join("")}</tr></thead><tbody>${rows.map(([first, ...rest]) => `<tr><th scope="row">${first}</th>${rest.map((one) => `<td>${one}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
const ids = (all: string[]) => all.length ? all.join(", ") : "None";
/** Named as sets where questions share a page, since those are no evidence apart from each other. */
const apart = (all: string[], sets: string[][]) => {
  const rests = sets.filter((set) => set.some((id) => all.includes(id))).length;
  return `${all.length}${rests < all.length ? `, on ${plural(rests, "separate source")}` : ""}<br><small>${ids(all)}</small>`;
};

const measures: Array<[string, (of: ArmResult) => string]> = [
  ["Good answers", ({ good, verdicts: said }) => `<strong>${good}</strong> of ${Object.values(said).reduce((sum, n) => sum + n, 0)} graded`],
  ["Verdicts", ({ verdicts: said, open }) => `${tallied(said, verdictNames) || "None yet"}${open ? `. To be graded: ${open}` : ""}`],
  ["Correct abstentions", ({ abstentions }) => `${abstentions.right} of ${abstentions.of}`],
  ["Claims without support", ({ support }) => support.of ? `${support.unsupported} in ${plural(support.of, "answer")}` : "Not checked yet"],
  ["Cited page", ({ support }) => tallied(support.page, supports.page) || "Not checked yet"],
  ["Conditions", ({ support }) => tallied(support.conditions, supports.conditions) || "Not checked yet"],
  ["What became of them", ({ states }) => tallied(states, stateNames)],
  ["Evidence in the request", ({ delivered, pictures }) => `${tallied(delivered, { whole: "Whole", partly: "In part", not: "Missing" }) || "None given"}${pictures.changed ? `. Pictures made smaller: ${pictures.changed}` : ""}${pictures.missing ? `. Pictures missing: ${pictures.missing}` : ""}`],
  ["Time of an answer, median", ({ medianMs }) => medianMs === null ? "Not known" : `${amount(Math.round(medianMs / 100) / 10)} s`],
  ["Tokens in and out", ({ tokens }) => `${amount(tokens.input)} and ${amount(tokens.output)}`],
  ["Cost", ({ usd }) => dollars(usd)],
];

function results(run: StudyRun, frozen: Frozen, version: number, captured: Captured, heldOut: boolean): string {
  const questions = frozen.questions.filter((one) => !heldOut || one.heldOut), result = studyResult(questions, run.plan, run.outcomes(), counted(run, version), captured), sets = independent(questions);
  const shared = sets.filter((set) => set.length > 1);
  return `${table(["", ...arms.map((arm) => `${arm}. ${armNames[arm]}`)], measures.map(([name, show]) => [name, ...arms.map((arm) => show(result.arms[arm]))]))}
<h3>What the evidence changed</h3>${table(["", "Compared", "Gains", "Regressions"], result.changes.map(({ from, to, compared, gains, regressions }) => [`From ${from} to ${to}`, String(compared), apart(gains, sets), apart(regressions, sets)]))}
${result.losses.length ? `<h3>Where the app's evidence did not lead to a good answer</h3>${table(["Reason", "Questions"], Object.entries(lossNames).flatMap(([name, label]) => {
    const own = result.losses.filter(({ why: one }) => one === name).map(({ question }) => question);
    return own.length ? [[label, `${own.length}<br><small>${ids(own)}</small>`]] : [];
  }))}` : ""}${shared.length ? `<p><small>These questions rest on the same page, so they are no evidence apart from each other: ${shared.map((set) => set.join(" and ")).join("; ")}.</small></p>` : ""}`;
}

const byName = { person: "you", ai: "the AI" };
/** A grade in one line, or that there is none yet. Where an AI graded too, with whose it is. */
function gradeOf(text: string | undefined, { verdict, support, verdictBy, supportBy }: Counted = {}, byAi = false): string {
  const mark = verdict && (["right", "abstained"].includes(verdict) ? verdict === "right" ? "right" : "unknown" : "wrong");
  return `<p>${mark ? `${icon(mark, "", shapes[mark])} ${verdictNames[verdict]}${byAi ? `, says ${byName[verdictBy!]}` : ""}` : text ? "To be graded" : "No answer to grade"}${
    support ? `. ${supports.page[support.page]}. ${supports.conditions[support.conditions]}. ${plural(support.unsupported, "claim")} without support${byAi ? `, says ${byName[supportBy!]}` : ""}` : ""}</p>`;
}
const measured = ({ ms, tokens, usd }: Outcome) => [...ms === undefined ? [] : [`${amount(ms / 1000)} s`], ...tokens ? [`${amount(tokens.input)} tokens in, ${amount(tokens.output)} out`] : [], dollars(usd)];
const answerText = (text?: string) => text ? `<details><summary>Answer</summary><p class="given">${html(text)}</p></details>` : "";

function answer(arm: Arm, model: string, outcome: Outcome, graded: Counted | undefined, byAi: boolean): string {
  const { state, text, delivered } = outcome, facts = [model, stateNames[state], ...measured(outcome), ...delivered ? [`${delivered.passages.sent} of ${plural(delivered.passages.of, "passage")} in the request`] : []];
  return `<section><h3>${arm}. ${armNames[arm]}</h3>${gradeOf(text, graded, byAi)}<p><small>${html(facts.join(" · "))}</small></p>${answerText(text)}</section>`;
}

/** Under what a run was allowed and held. */
function conditions(run: StudyRun | ChatRun): string {
  const { plan } = run, { longestAnswer } = plan, permissions = run.permissions(), spent = [...run.outcomes().values()].reduce((sum, { usd }) => sum + usd, 0);
  return `<dt>Spent</dt><dd>${dollars(spent)}</dd><dt>Permission</dt><dd>${permissions.length ? permissions.map(given).join("<br>") : Object.values(plan.models).every(({ free }) => free) ? "None needed, since the models are scripted" : "None given, so nothing was sent"}</dd>
<dt>Longest answer allowed</dt><dd>${typeof longestAnswer === "number" ? amount(longestAnswer) : Object.entries(longestAnswer).map(([model, tokens]) => `${html(model)}: ${amount(tokens)}`).join(", ")} tokens, with the thinking of the model. Effort: ${plan.effort}</dd><dt>Fingerprint of the frozen study</dt><dd><code>${plan.fingerprint}</code></dd>`;
}
const paragraph = (line: string) => line && `<p>${line}</p>`;
/** The versions of what a right answer says that a run is judged by, with how each is named. */
function byVersion(study: Study, run: StudyRun | ChatRun, show: (frozen: Frozen, version: number) => string): string {
  const { plan } = run, all = study.versions(), first = all.findIndex(({ fingerprint }) => fingerprint === plan.fingerprint);
  return all.slice(first).map((frozen, index) => `<h2>${all.length > first + 1 ? index ? `Result by the correction of ${frozen.frozenAt}` : "Result by the facts as they were at first" : "Result"}</h2>${paragraph(graders([...counted(run, first + index + 1).values()], "you"))}${show(frozen, first + index + 1)}`).join("");
}

function runReport(study: Study, run: StudyRun): string {
  const { plan } = run, captured = study.captured()!, outcomes = run.outcomes(), grades = counted(run), byAi = gradedByAi(study), newest = study.frozen()!;
  return `<section><h2>Run ${plan.id}</h2><dl><dt>Planned</dt><dd>${plan.plannedAt}</dd><dt>Models</dt><dd>${html(Object.keys(plan.models).map((model) => `${model}: ${plural(plan.places.filter((place) => place.model === model && place.arm === "A").length, "question")}`).join(", "))}</dd>
${conditions(run)}<dt>Relay's code</dt><dd><code>${html(plan.code)}</code></dd></dl>
${byVersion(study, run, (frozen, version) => `${results(run, frozen, version, captured, false)}${
    frozen.questions.some(({ heldOut }) => heldOut) ? `<h2>Of these, the questions held out from tuning</h2>${results(run, frozen, version, captured, true)}` : ""}`)}
<h2>Every planned answer</h2>${newest.questions.map((question) => `<article><h3>${question.id}${question.heldOut ? " <small>Held out</small>" : ""}</h3><blockquote>${html(question.text)}</blockquote>${expectations(question.expects)}${arms.map((arm) => {
    const place = plan.places.find((one) => one.question === question.id && one.arm === arm)!;
    return answer(arm, place.model, outcomes.get(place.id)!, grades.get(place.id), byAi);
  }).join("")}</article>`).join("")}</section>`;
}

/** What the agent asked for, such as "handbook.find" for a call of an app. */
export const callName = ({ tool, input }: Called) => tool === "app_call" ? String((input as { operation?: unknown }).operation) : [tool, (input as { appId?: unknown } | null)?.appId].filter(Boolean).join(" ");
const consults: Record<ChatCheck["consults"], string> = { yes: "Yes", no: "No", either: "Either is right" };
const did = { consulted: "Consulted", tried: "Only tried", no: "Not consulted" };

/** Which operations of the app under test gave the agent something, and how often. */
function operationsUsed(calls: Called[], app: string): string {
  const own = calls.filter((call) => call.tool === "app_call" && (call.input as { appId?: unknown }).appId === app && !callFailed(call)).map(callName);
  return [...new Set(own)].map((name) => `${name}: ${own.filter((one) => one === name).length}`).join(", ");
}

/** One step of a chat: what was asked for, how much came back and whether it reached the model. */
function step(call: Called, ranked: string): string {
  const { input, output, reached: { text, passages, pictures } } = call, asked = call.tool === "app_call" ? (input as { arguments?: unknown }).arguments : input;
  const data = (output as { data?: Record<string, unknown> } | null)?.data;
  return `<li><p><strong>${html(callName(call))}</strong> <code>${html(JSON.stringify(asked))}</code></p><p><small>${[callFailed(call) ? "It failed" : Array.isArray(data?.[ranked]) ? `${plural(passages.of, "passage")} came back, ${passages.sent} of them whole in a request` : "It answered", reachedNames[text],
    ...pictures.of ? [pictures.same ? "Its picture reached the model" : pictures.changed ? "Its picture reached the model, made smaller" : "Its picture did not reach the model"] : []].join(". ")}.</small></p><details><summary>What came back</summary><p class="given">${html(JSON.stringify(output, null, 2) ?? "Nothing")}</p></details></li>`;
}

/** "consulted in 3 of 4", which counts the chats with an answer alone. */
const consultedIn = ({ answered, consulted: n, tried }: ChatResult) => `consulted in ${n} of ${answered}${tried ? `, only tried in ${tried}` : ""}`;

function chatReport(study: Study, run: ChatRun): string {
  const { plan } = run, { source: { app, search }, chats, questions } = study.frozen()!, outcomes = run.outcomes(), grades = counted(run), byAi = gradedByAi(study), names = namesOf(run);
  const side = (index: number) => `${plan.sides[index].model} on ${plan.sides[index].commit}`, own = (index: number) => plan.places.filter((place) => place.side === index);
  const known = chats.filter(({ sources }) => sources), unknown = chats.filter(({ sources }) => !sources).map(({ id }) => id);
  const shared = independent([...questions, ...known.map(({ id, sources = [] }) => ({ id, sources }))]).filter((set) => set.length > 1 && set.some((id) => known.some((one) => one.id === id)));
  return `<section><h2>Run ${plan.id}, ordinary chats</h2><dl><dt>Planned</dt><dd>${plan.plannedAt}</dd>${conditions(run)}<dt>What ${html(app.name)} offered</dt><dd>${html(plan.offered.reads.map(({ name }) => name).join(", "))}<br><code>${plan.offered.hash}</code></dd></dl>
<h3>The versions of Relay</h3>${table(["Side", "Chats", "Its checkout and code", `Operations of ${html(app.name)} that it used`], plan.sides.map(({ checkout, code }, index) =>
    [html(side(index)), String(own(index).length), `${html(checkout)}<br><small>${html(code)}</small>`, html(operationsUsed(own(index).flatMap(({ id }) => outcomes.get(id)!.calls ?? []), app.id)) || "Nothing"]))}
${byVersion(study, run, (frozen, version) => table(["Kind of check", "Side", html(app.name), "As the check wants it", "Verdicts", "What became of them"], chatResults(frozen.chats, app.id, plan, outcomes, counted(run, version)).map((one) =>
    [kindNames[one.kind], html(side(one.side)), `<strong>${consultedIn(one)}</strong>`, one.asWanted.of ? `${one.asWanted.right} of ${one.asWanted.of}` : one.answered ? "Either is right" : "No answer", `${tallied(one.verdicts, verdictNames) || "None yet"}${one.open ? `. To be graded: ${one.open}` : ""}`, tallied(one.states, names)])))}
<p><small>“Consulted” means that Relay's own record holds a result that ${html(app.name)} gave the agent. “Only tried” means that every such call failed. Only chats with an answer are counted. No person judged this.</small></p>
<p><small>${shared.length ? `These rest on the same page, so they are no evidence apart from each other: ${shared.map((set) => set.join(" and ")).join("; ")}.` : known.length ? "No chat check shares a page with a question or another check." : ""}${unknown.length ? ` Whether a chat check shares a page with a question is not known for: ${unknown.join(", ")}. The study names no source for ${unknown.length === 1 ? "it" : "them"}.` : ""}</small></p>
<h2>Every planned chat</h2>${chats.map((check) => `<article><h3>${check.id} <small>${kindNames[check.kind]}</small></h3><blockquote>${html(check.text)}</blockquote>${expectations(check.expects)}<p>Should Relay consult ${html(app.name)}? ${consults[check.consults]}</p>${
    plan.places.filter(({ question }) => question === check.id).toSorted((a, b) => a.side - b.side).map(({ id, side: index }) => {
      const outcome = outcomes.get(id)!, { state, calls, text } = outcome;
      return `<section><h3>${html(side(index))}</h3>${calls ? `<p><strong>${did[consulted(calls, app.id)]}</strong></p>` : ""}${gradeOf(text, grades.get(id), byAi)}<p><small>${html([stateName(run, state), ...measured(outcome)].join(" · "))}</small></p>${
        calls?.length ? `<ol>${calls.map((call) => step(call, search.ranked)).join("")}</ol>` : calls ? "<p>The agent asked for nothing.</p>" : ""}${answerText(text)}</section>`;
    }).join("")}</article>`).join("")}</section>`;
}

const gradedByAi = (study: Study) => study.ai.passes().length > 0;
const whyChecked: Record<SpotCheck["why"], string> = { random: "Picked at random", unsure: "The AI was unsure" };
/** Which answer a check was of, for whoever may know it now. */
function checkedAnswer({ run: { plan }, id }: SpotCheck): string {
  if (plan.kind === "chats") {
    const { question, side } = plan.places.find((one) => one.id === id)!, { model, commit } = plan.sides[side];
    return `${question}, ${html(model)} on ${commit}, run ${plan.id}`;
  }
  const { question, arm, model } = plan.places.find((one) => one.id === id)!;
  return `${question}, ${arm}. ${armNames[arm]}, ${html(model)}, run ${plan.id}`;
}
/** Whether the first word of a model's name, which is its family, stands in the grader's name too. */
const familyIn = (model: string, grader: string) => grader.toLowerCase().split(/[^a-z]+/).includes(/[a-z]+/.exec(model.toLowerCase())?.[0] ?? model);

/** Who graded a study in which an AI did, and how far a person agreed with it. Nothing for a study that a person graded alone. */
function whoGraded(study: Study, runs: Array<StudyRun | ChatRun>): string {
  if (!gradedByAi(study)) return "";
  const passes = study.ai.passes(), checks = study.ai.spotChecks(), judged = checks.filter(({ person }) => person), differ = judged.filter(({ ai, person }) => ai !== person);
  const grades = runs.flatMap((run) => [...counted(run).values()]), verdictsBy = whose(grades, "verdictBy"), supportBy = whose(grades, "supportBy");
  const old = checks.filter(({ before }) => before).length, byAi = runs.flatMap((run) => [...run.aiGrades().values()]).filter(({ aiVerdict }) => aiVerdict).length, open = grades.length - verdictsBy.ai - verdictsBy.person, over = judged.length === checks.length && !open;
  const graders = [...new Set(passes.map(({ model }) => model))], asked = [...new Set(runs.flatMap(({ plan }) => Object.keys(plan.models)))];
  const related = asked.filter((model) => graders.some((grader) => familyIn(model, grader)));
  const whole = (name: string) => `<span class="state">${name}</span>`;
  const row = (label: string, own: SpotCheck[]) => {
    const done = own.filter(({ person }) => person), same = done.filter(({ ai, person }) => ai === person).length;
    return [label, String(own.length), String(done.length), `<strong>${same}</strong> of ${done.length}`, `${done.length - same} of ${done.length}`];
  };
  return `<section><h2>${over ? "Graded by AI, spot-checked by you" : "Graded by AI. The check by you is not over"}</h2>
<p>Of ${plural(grades.length, "answer")} the AI graded ${amount(byAi)}, and you looked at ${amount(verdictsBy.person)}. Where both of you did, your verdict counts. No person checked the other ${amount(verdictsBy.ai)}.${open ? ` Still without a verdict: ${amount(open)}.` : ""}</p>
<dl><dt>The AI</dt><dd>${html(graders.join(", "))}. It did not see which answer had which evidence, or which model gave it.</dd>${
    related.length ? `<dt>Same family</dt><dd>The AI is of the same family as ${html(related.join(", "))}, whose answers it graded, so it can favour them.</dd>` : ""}
<dt>Cited pages, conditions and claims without support</dt><dd>${supportBy.ai ? `The AI alone judged these, in ${plural(supportBy.ai, "answer")}. No person checked that.` : "The AI has not judged these yet."}${supportBy.person ? ` In ${plural(supportBy.person, "other answer")} you did.` : ""}</dd></dl>
<h2>How far you and the AI agree</h2>${table(["", "To check", "You judged", "Both agree", "You differ"], [row("Picked at random by the code, of those that the AI was sure of", checks.filter(({ why }) => why === "random")), row("The AI was unsure", checks.filter(({ why }) => why === "unsure")), row("Together", checks)])}
<p><small>The random ones alone tell how far to trust the verdicts that you did not check.${old ? ` ${plural(old, "check")} here ${old === 1 ? "was" : "were"} by facts that were corrected later, so an answer can count twice.` : ""}</small></p>${
    differ.length ? `<h2>Where you and the AI differ</h2>${table(["Answer", "The AI", "You", "Why you checked it"], differ.map((one) => [checkedAnswer(one), whole(verdictNames[one.ai]), whole(verdictNames[one.person!]), `${whyChecked[one.why]}${one.before ? ", by the facts before their correction" : ""}`]))}` : ""}</section>
`;
}

/** The whole report as a page of its own, with every run, the newest first. The chats stand apart, since they measure Relay's agent and not the evidence. */
export function studyReport(study: Study, runs: StudyRun[], chats: ChatRun[] = []): string {
  const { app, capturedAt } = study.captured()!, frozen = study.frozen()!;
  return studyPage("Does the app's evidence help?", `<p class="lead">${runs.length ? `Each question was answered three times by the same model: without a source, with what ${html(frozen.source.app.name)} found, and with verified material. ${gradedByAi(study) ? "" : "A person graded the answers without seeing which was which."}`.trim() : "The questions were not asked yet. Only the ordinary chats with Relay's agent have run."}</p>
${whoGraded(study, [...runs, ...chats])}<section><h2>What was asked, and of what</h2><dl><dt>Questions</dt><dd>${frozen.questions.length}. Without an answer in the sources: ${frozen.questions.filter(({ kind }) => kind === "missing").length}. Held out from tuning: ${frozen.questions.filter(({ heldOut }) => heldOut).length}</dd>
<dt>Fingerprints</dt><dd>${study.versions().map(({ fingerprint, frozenAt }) => `<code>${fingerprint}</code> <small>${frozenAt}</small>`).join("<br>")}</dd><dt>Evidence captured</dt><dd>${capturedAt}</dd><dt>What the app held</dt><dd>${html(app.revisions.join(", "))}</dd>
<dt>Its manifest and operations</dt><dd><code>${app.manifest}</code><br><code>${app.operations}</code></dd><dt>Its text extraction</dt><dd>${app.extraction}</dd><dt>Its index</dt><dd>${app.index}</dd></dl></section>
${runs.toReversed().map((run) => runReport(study, run)).join("")}${chats.length ? `
<section><h2>Does Relay's agent consult the app by itself?</h2><p>Here Relay's own agent answered each chat check in an ordinary chat that had the app, unless the check does not allow it.${runs.length ? " These results do not count above." : ""}</p></section>${chats.toReversed().map((run) => chatReport(study, run)).join("")}` : ""}
<section><h2>What this cannot tell</h2><ul><li>So few questions show clear failures, and no small differences.</li>${runs.length ? "<li>The app was asked once for each question, in the question's own words. An agent can ask again in other words.</li>" : ""}
<li>“In the request” says that the model was sent something, and not that it used it.</li><li>An answer that failed, timed out or was broken off counts at the most that it can have cost, where the provider did not say.</li>${chats.length ? `
<li>So few chats show whether the agent misses the app, and not how often.</li><li>In the chats no web search could work, and the agent saw that it failed. With the web it can answer otherwise.</li><li>The words of a chat's answer can tell whoever grades it that the agent asked the app.</li>` : ""}</ul></section>`);
}

/** What a run of chats shows in counts, with nothing of what the study or the app says. */
export function chatCounts(study: Study, run: ChatRun): string {
  const { chats, source } = study.frozen()!;
  return chatResults(chats, source.app.id, run.plan, run.outcomes(), counted(run)).map((one) => {
    const { model, commit } = run.plan.sides[one.side];
    return `${one.kind}, ${model} on ${commit}: ${consultedIn(one)}${one.asWanted.of ? `, as the check wants it in ${one.asWanted.right} of ${one.asWanted.of}` : ""}. Right: ${one.verdicts.right} of ${verdicts.reduce((sum, name) => sum + one.verdicts[name], 0)} graded.`;
  }).join("\n");
}

/** The newest run's result in counts, by the expected facts as they are now. */
export function resultCounts(study: Study, run: StudyRun): string {
  const { arms: result, changes } = studyResult(study.frozen()!.questions, run.plan, run.outcomes(), counted(run), study.captured()!);
  return [...arms.map((arm) => `${arm}, ${armNames[arm].toLowerCase()}: ${result[arm].good} good of ${verdicts.reduce((sum, name) => sum + result[arm].verdicts[name], 0)} graded.`),
    ...changes.map(({ from, to, gains, regressions }) => `From ${from} to ${to}: ${plural(gains.length, "gain")}, ${plural(regressions.length, "regression")}.`)].join("\n");
}
