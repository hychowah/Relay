// What a study shows of its runs: the private report, and the counts that the
// command may print, which hold ids and numbers and never a text.
import { type Arm, type ArmResult, arms, type Captured, type EndedBy, type Frozen, type Given, type Graded, independent, type Loss, type Outcome, type PlaceState, placeStates, type Study, type StudyRun, studyResult, type Support, type Verdict, verdicts } from "../../server/evaluation/index.ts";
import { amount, expectations, html, icon, plural, shapes, studyPage } from "./page.ts";

export const armNames: Record<Arm, string> = { A: "Without a source", B: "With what the app found", C: "With verified material" };
export const stateNames: Record<PlaceState, string> = {
  "not run": "Not run", answered: "Answered", "cut short": "Cut short at the longest answer", "no text": "No text", "timed out": "Timed out", failed: "The provider or the agent failed",
  "broken off": "Broken off with the command", unavailable: "Unavailable: the app no longer has the source",
};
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

/** One run in counts. `held`: another command is at work, so an answer that looks broken off can be under way. */
export function runCounts(run: StudyRun, held = false): string {
  const outcomes = [...run.outcomes().values()], states = Object.fromEntries(placeStates.map((state) => [state, outcomes.filter((one) => one.state === state).length])), grades = [...run.grades().values()];
  return [`Run ${run.plan.id}, planned at ${run.plan.plannedAt}: ${plural(outcomes.length, "answer")}. ${tallied(states, stateNames)}. Spent ${dollars(outcomes.reduce((sum, { usd }) => sum + usd, 0))}.`,
    ...held && states["broken off"] ? ["Another command is at work on this study, so what is broken off here can still be under way."] : [],
    ...run.permissions().map(given),
    ...grades.length ? [`Graded: ${grades.filter(({ verdict }) => verdict).length} of ${grades.length} answers have a verdict, and ${grades.filter(({ support }) => support).length} were checked against their sources.`] : []].join("\n");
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
  const questions = frozen.questions.filter((one) => !heldOut || one.heldOut), result = studyResult(questions, run.plan, run.outcomes(), run.grades(version), captured), sets = independent(questions);
  const shared = sets.filter((set) => set.length > 1);
  return `${table(["", ...arms.map((arm) => `${arm}. ${armNames[arm]}`)], measures.map(([name, show]) => [name, ...arms.map((arm) => show(result.arms[arm]))]))}
<h3>What the evidence changed</h3>${table(["", "Compared", "Gains", "Regressions"], result.changes.map(({ from, to, compared, gains, regressions }) => [`From ${from} to ${to}`, String(compared), apart(gains, sets), apart(regressions, sets)]))}
${result.losses.length ? `<h3>Where the app's evidence did not lead to a good answer</h3>${table(["Reason", "Questions"], Object.entries(lossNames).flatMap(([name, label]) => {
    const own = result.losses.filter(({ why: one }) => one === name).map(({ question }) => question);
    return own.length ? [[label, `${own.length}<br><small>${ids(own)}</small>`]] : [];
  }))}` : ""}${shared.length ? `<p><small>These questions rest on the same page, so they are no evidence apart from each other: ${shared.map((set) => set.join(" and ")).join("; ")}.</small></p>` : ""}`;
}

function answer(arm: Arm, model: string, { state, ms, usd, tokens, text, delivered }: Outcome, { verdict, support }: Graded = {}): string {
  const mark = verdict && (["right", "abstained"].includes(verdict) ? verdict === "right" ? "right" : "unknown" : "wrong");
  const facts = [model, stateNames[state], ...ms === undefined ? [] : [`${amount(ms / 1000)} s`], ...tokens ? [`${amount(tokens.input)} tokens in, ${amount(tokens.output)} out`] : [], dollars(usd), ...delivered ? [`${delivered.passages.sent} of ${plural(delivered.passages.of, "passage")} in the request`] : []];
  return `<section><h3>${arm}. ${armNames[arm]}</h3><p>${mark ? `${icon(mark, "", shapes[mark])} ${verdictNames[verdict]}` : text ? "To be graded" : "No answer to grade"}${
    support ? `. ${supports.page[support.page]}. ${supports.conditions[support.conditions]}. ${plural(support.unsupported, "claim")} without support` : ""}</p><p><small>${html(facts.join(" · "))}</small></p>${text ? `<details><summary>Answer</summary><p class="given">${html(text)}</p></details>` : ""}</section>`;
}

function runReport(study: Study, run: StudyRun): string {
  const { plan } = run, versions = study.versions(), captured = study.captured()!, outcomes = run.outcomes(), grades = run.grades(), newest = versions.at(-1)!, first = versions.findIndex(({ fingerprint }) => fingerprint === plan.fingerprint);
  const spent = [...outcomes.values()].reduce((sum, { usd }) => sum + usd, 0), permissions = run.permissions(), late = versions.length > first + 1;
  return `<section><h2>Run ${plan.id}</h2><dl><dt>Planned</dt><dd>${plan.plannedAt}</dd><dt>Models</dt><dd>${html(Object.keys(plan.models).map((model) => `${model}: ${plural(plan.places.filter((place) => place.model === model && place.arm === "A").length, "question")}`).join(", "))}</dd>
<dt>Spent</dt><dd>${dollars(spent)}</dd><dt>Permission</dt><dd>${permissions.length ? permissions.map(given).join("<br>") : Object.values(plan.models).every(({ free }) => free) ? "None needed, since the models are scripted" : "None given, so nothing was sent"}</dd>
<dt>Longest answer</dt><dd>${amount(plan.longestAnswer)} tokens, with the thinking of the model. Effort: ${plan.effort}</dd><dt>Fingerprint of the frozen study</dt><dd><code>${plan.fingerprint}</code></dd><dt>Relay's code</dt><dd><code>${html(plan.code)}</code></dd></dl>
${versions.slice(first).map((frozen, index) => `<h2>${late ? index ? `Result by the correction of ${frozen.frozenAt}` : "Result by the facts as they were at first" : "Result"}</h2>${results(run, frozen, first + index + 1, captured, false)}${
    frozen.questions.some(({ heldOut }) => heldOut) ? `<h2>Of these, the questions held out from tuning</h2>${results(run, frozen, first + index + 1, captured, true)}` : ""}`).join("")}
<h2>Every planned answer</h2>${newest.questions.map((question) => `<article><h3>${question.id}${question.heldOut ? " <small>Held out</small>" : ""}</h3><blockquote>${html(question.text)}</blockquote>${expectations(question.expects)}${arms.map((arm) => {
    const place = plan.places.find((one) => one.question === question.id && one.arm === arm)!;
    return answer(arm, place.model, outcomes.get(place.id)!, grades.get(place.id));
  }).join("")}</article>`).join("")}</section>`;
}

/** The whole report as a page of its own, with every run, the newest first. */
export function studyReport(study: Study, runs: StudyRun[]): string {
  const { app, capturedAt } = study.captured()!, frozen = study.frozen()!;
  return studyPage("Does the app's evidence help?", `<p class="lead">Each question was answered three times by the same model: without a source, with what ${html(frozen.source.app.name)} found, and with verified material. A person graded the answers without seeing which was which.</p>
<section><h2>What was asked, and of what</h2><dl><dt>Questions</dt><dd>${frozen.questions.length}. Without an answer in the sources: ${frozen.questions.filter(({ kind }) => kind === "missing").length}. Held out from tuning: ${frozen.questions.filter(({ heldOut }) => heldOut).length}</dd>
<dt>Fingerprints</dt><dd>${study.versions().map(({ fingerprint, frozenAt }) => `<code>${fingerprint}</code> <small>${frozenAt}</small>`).join("<br>")}</dd><dt>Evidence captured</dt><dd>${capturedAt}</dd><dt>What the app held</dt><dd>${html(app.revisions.join(", "))}</dd>
<dt>Its manifest and operations</dt><dd><code>${app.manifest}</code><br><code>${app.operations}</code></dd><dt>Its text extraction</dt><dd>${app.extraction}</dd><dt>Its index</dt><dd>${app.index}</dd></dl></section>
${runs.toReversed().map((run) => runReport(study, run)).join("")}
<section><h2>What this cannot tell</h2><ul><li>So few questions show clear failures, and no small differences.</li><li>The app was asked once for each question, in the question's own words. An agent can ask again in other words.</li>
<li>“In the request” says that the model was sent something, and not that it used it.</li><li>An answer that failed, timed out or was broken off counts at the most that it can have cost, where the provider did not say.</li></ul></section>`);
}

/** The newest run's result in counts, by the expected facts as they are now. */
export function resultCounts(study: Study, run: StudyRun): string {
  const { arms: result, changes } = studyResult(study.frozen()!.questions, run.plan, run.outcomes(), run.grades(), study.captured()!);
  return [...arms.map((arm) => `${arm}, ${armNames[arm].toLowerCase()}: ${result[arm].good} good of ${verdicts.reduce((sum, name) => sum + result[arm].verdicts[name], 0)} graded.`),
    ...changes.map(({ from, to, gains, regressions }) => `From ${from} to ${to}: ${plural(gains.length, "gain")}, ${plural(regressions.length, "regression")}.`)].join("\n");
}
