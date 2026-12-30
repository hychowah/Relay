// The steps of a private study: a person confirms and freezes its questions, the
// evidence of the app under test is captured once, models answer with and without
// it, Relay's agent is tried in ordinary chats that have the app, and a person
// grades the answers, or checks a part of what an AI outside Relay said of them.
// A study is private, so this prints ids, counts, states and fixed sentences, and
// never what another error says, which can quote it.
import { realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";
import { type Captured, charactersOf, type ChatRun, openStudy, type Study, type StudyModels, type StudyRun } from "../../server/evaluation/index.ts";
import { MemoryError } from "../../server/memory/index.ts";
import { answerAll, planAnswers, shares } from "./answers.ts";
import { offeredBy, takeEvidence } from "./app-source.ts";
import { chatAll, planChats } from "./chats.ts";
import { Refused } from "./refused.ts";
import { confirmPage, gradePage, permissionPage } from "./study-page.ts";
import { chatCounts, resultCounts, runCounts, studyReport } from "./study-report.ts";

const use = `Use: node --import tsx tools/memory-eval.ts --study <folder> [confirm | capture | answer [<model>=<questions> ...] | chats [<model>[:times][@checkout] ...] | for-ai | from-ai [<number>] | grade | report]
Without a step it says what stands and what comes next. "answer" plans a run on the models that it names, and "chats" one of ordinary chats. Without a model each goes on with its newest run.
A person grades every answer with "grade". Or an AI grades first: "for-ai" writes what it may see, "from-ai 10" takes back what it says, and "grade" then shows a person those that it was unsure of and 10 others at random.`;

const count = (n: number, one: string) => `${n.toLocaleString("en-GB")} ${one}${n === 1 ? "" : "s"}`;
const which = (ids: string[]) => ids.length ? ` (${ids.join(", ")})` : "";

function reviewed(study: Study): string {
  const { questions, chats, reviews, overBudget } = study.draft(), ids = (decision: string | null) => [...reviews].filter(([, one]) => one.decision === decision).map(([id]) => id);
  const change = ids("needs a change"), open = ids(null).length;
  return `${count(questions.length, "question")} and ${count(chats.length, "chat check")}: ${ids("confirmed").length} confirmed, ${change.length} to be changed${which(change)}, ${open} to be reviewed.${
    overBudget.length ? `\nVerified material over the budget: ${overBudget.join(", ")}. The study cannot be frozen like this.` : ""}`;
}

function found({ questions, capturedAt }: Captured): string {
  const ids = (state: string) => questions.filter((one) => one.state === state).map(({ id }) => id), asked = questions.filter((one) => one.state !== "unavailable");
  const cut = asked.filter(({ leftOut }) => leftOut.passages || leftOut.pictures).map(({ id }) => id);
  return `Evidence captured at ${capturedAt}: ${ids("found").length} found, ${ids("missed").length} missed${which(ids("missed"))}, ${ids("unavailable").length} unavailable${which(ids("unavailable"))}.
Cut to the budget: ${cut.length}${which(cut)}. Longest answer of the app: ${count(Math.max(0, ...asked.map(({ answer }) => charactersOf(answer.data))), "character")}.`;
}

function standing(study: Study): string {
  const frozen = study.frozen(), captured = study.captured();
  if (!frozen) return `${reviewed(study)}\nNext: confirm.`;
  return `Frozen at ${frozen.frozenAt}: ${count(frozen.questions.length, "question")} and ${count(frozen.chats.length, "chat check")}.\nFingerprint: ${frozen.fingerprint}\n${captured ? `${found(captured)}\n${answered(study)}` : "Next: capture."}`;
}

/** Every run, and what comes next for the newest. */
function answered(study: Study): string {
  const runs = everyRun(study), held = study.held(), open = [study.runs().at(-1), study.chatRuns().at(-1)].find((run) => run && left(run) && !run.obstacle());
  const next = open ? `${stepOf(open)}, which goes on with the newest run, or ${toJudge(study) ?? "grade"}` : toJudge(study) ?? (study.runs().length ? "report" : "answer, with each model and its number of questions, such as deepseek-flash=15");
  return [...runs.map((run) => runCounts(run, held)), ...study.frozen()!.chats.length && !study.chatRuns().length ? ["The chat checks wait for the step chats, with each model, such as deepseek-flash:2."] : [], `Next: ${next}.`].join("\n");
}
/** Of both kinds, the first one first. */
const everyRun = (study: Study): Array<StudyRun | ChatRun> => [...study.runs(), ...study.chatRuns()].sort((one, other) => Number(one.plan.id) - Number(other.plan.id));
const stepOf = ({ plan }: StudyRun | ChatRun) => plan.kind === "chats" ? "chats" : "answer";
/** The newest run with an answer that waits for a grade. */
const toGrade = (study: Study) => everyRun(study).findLast((run) => [...run.grades().values()].some(({ verdict, support }) => !verdict || !support));
/** The steps for the answers that wait for a grade, or undefined when none does. */
function toJudge(study: Study): string | undefined {
  const waits = study.ai.waiting(), begun = study.ai.passes().length > 0;
  if (!begun && !waits?.given) {
    if (!toGrade(study)) return undefined;
    return everyRun(study).some((run) => [...run.grades().values()].some(({ verdict }) => verdict)) ? "grade" : "grade, or for-ai to have an AI grade first";
  }
  const person = begun ? toCheck(study) : 0, wait = (n: number) => `${count(n, "answer")} ${n === 1 ? "waits" : "wait"}`;
  return [
    ...waits ? [waits.given ? "from-ai, once the AI has written from-ai.json" : `for-ai, since ${wait(waits.answers)} for an AI${waits.pass === "support" ? " to look at the sources" : ""}`] : [],
    ...person ? [`grade, where ${wait(person)} for a person`] : [],
  ].join("; and ") || undefined;
}
/** How many answers of the check list a person has still to judge. */
const toCheck = (study: Study) => study.ai.spotChecks().filter(({ person }) => !person).length;
const left = (run: StudyRun | ChatRun) => [...run.outcomes().values()].filter(({ state }) => state === "not run").length;

const shown = (what: string, address: string, stays: string) => `${what} on this computer at ${address}\nThe address holds a key: do not pass it on. It works until this command ends. Ctrl+C ends it, and ${stays}.`;

async function confirm(study: Study) {
  const { differs } = study.draft();
  if (differs?.refusal) throw new Refused(differs.refusal);
  console.log(differs ? `Corrected in study.json: ${differs.facts.join(", ")}.` : reviewed(study));
  const page = await confirmPage(study);
  console.log(shown("Review it", page.address, "what you decided stays"));
  await page.frozen;
  page.close();
  console.log(standing(study));
}

async function capture(study: Study) {
  const frozen = study.frozen(), before = study.captured();
  if (!frozen) throw new Refused("Confirm and freeze the study first.");
  const { app, taken } = await takeEvidence(frozen);
  if (before) {
    const other = study.differing(taken);
    console.log(`The evidence was captured at ${before.capturedAt} and stays. Asked today, the app gives another answer to ${other.length} of ${count(taken.length, "question")}${which(other)}.`);
    return;
  }
  study.keep(app, taken);
  console.log(found(study.captured()!));
}

async function answer(study: Study, wanted: string[], models: StudyModels) {
  if (!study.captured()) throw new Refused("Freeze the study and capture the evidence first.");
  const run = wanted.length ? planAnswers(study, wanted, models) : study.runs().at(-1);
  if (!run) throw new Refused("Plan a run first: name each model with its number of questions, such as deepseek-flash=15.");
  console.log(`${wanted.length ? "Planned" : "Going on with"} run ${run.plan.id}: ${shares(study, run).map(({ model, questions, pictured }) => `${model} gets ${count(questions, "question")}${pictured ? `, ${pictured} with pictures` : ""}`).join("; ")}. Each is answered three times.`);
  await carryOut(study, run, models, () => answerAll(study, run, models));
}

async function chats(study: Study, wanted: string[], models: StudyModels) {
  if (!study.captured()) throw new Refused("Freeze the study and capture the evidence first.");
  const offered = await offeredBy(study.frozen()!.source), run = wanted.length ? planChats(study, wanted, offered, models) : study.chatRuns().at(-1);
  if (!run) throw new Refused("Plan a run first: name each model, such as deepseek-flash:2, and with @ the folder of another version of Relay.");
  run.offers(offered);
  const { id, sides, places } = run.plan;
  console.log(`${wanted.length ? "Planned" : "Going on with"} run ${id}: ${sides.map(({ model, commit }, side) => `${model} on commit ${commit} gets ${count(places.filter((place) => place.side === side).length, "chat")}`).join("; ")}.`);
  await carryOut(study, run, models, () => chatAll(study, run, models));
}

/** Whether the agent's folder, whose path every model is told, tells the name of the account. */
const underHome = () => `${realpathSync(tmpdir())}${sep}`.startsWith(`${realpathSync(homedir())}${sep}`);

/** Asks the user for what a planned run needs, does it, and says what came of it. */
async function carryOut(study: Study, run: StudyRun | ChatRun, models: StudyModels, doIt: () => Promise<void>) {
  const step = stepOf(run);
  if (!left(run)) throw new Refused(`Every ${step === "chats" ? "chat" : "answer"} of this run has a state already. Next: ${toJudge(study) ?? "report"}.`);
  if (Object.values(run.plan.models).some(({ free }) => !free) && underHome()) throw new Refused("The agent program tells every model the path of its temporary folder. That is now under your home folder, whose path holds the name of your account. Set TMPDIR to a folder outside it, such as /tmp.");
  const obstacle = run.obstacle();
  if (obstacle) throw new Refused(obstacle);
  // However this ends, the user must know what is left of their limit.
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) process.once(signal, () => { console.log(runCounts(run)); process.exit(code); });
  const page = run.permission(models).state === "none needed" ? undefined : await permissionPage(run, models);
  if (page) console.log(shown(run.permission(models).state === "given" ? "Allowed already. See how far it is, or stop it," : "Nothing is sent yet. See what would be sent, and allow it with a limit,", page.address, "the permission stays"));
  await page?.allowed;
  try { await doIt(); }
  finally { console.log(runCounts(run)); }
  page?.close();
  const since = left(run) ? run.obstacle() : undefined;
  if (since) throw new Refused(since);
  const halted = run.halted();
  if (halted) console.log(halted);
  const open = left(run) > 0 && ["none needed", "given"].includes(run.permission(models).state);
  if (halted && open) console.log(`The run stopped. When that is put right, the step ${step} goes on with it, without another permission.`);
  else if (open) throw new Refused(`The agent program sent no request, so the run stopped. The step ${step} goes on with it.`);
  else console.log(`Next: ${left(run) ? `${step} again, which asks for another permission, or ${toJudge(study) ?? "grade"}` : toJudge(study) ?? "report"}.`);
}

/** What an AI may see of the answers that wait, in a file for it. */
function forAi(study: Study) {
  study.ai.give();
  const { pass, answers } = study.ai.waiting()!;
  console.log(`for-ai.json in the study's folder holds ${count(answers, "answer")} for ${pass === "verdict" ? "a verdict" : "a look at the sources"}. It holds private text.
Give it to an AI that knows nothing of this study. The file says what to write into from-ai.json beside it.
Next: from-ai${pass === "verdict" ? ", with how many of the verdicts that it is sure of a person also checks, such as from-ai 10" : ""}.`);
}

/** Takes back what the AI said. `others`: how many of its sure verdicts a person also checks. */
function fromAi(study: Study, others?: number) {
  const { pass, grades } = study.ai.take(others);
  if (pass === "support") console.log(`Kept for ${count(grades.length, "answer")} what the AI says of the sources.`);
  else {
    const on = (why: string) => grades.filter(({ check }) => check === why).length;
    console.log(`Kept ${count(grades.length, "verdict")} of the AI. A person checks ${on("unsure")} that it was unsure of and ${on("random")} others at random.`);
  }
  console.log(`Next: ${toJudge(study) ?? "report"}.`);
}

async function grade(study: Study) {
  // Once an AI has graded, a person judges its check list, and otherwise a whole run.
  const checking = study.ai.passes().length > 0, run = checking ? undefined : toGrade(study);
  if (checking && !toCheck(study)) throw new Refused(`There is no answer that waits for a person. Next: ${toJudge(study) ?? "report"}.`);
  if (!checking && !run) throw new Refused("There is no answer that waits for a grade.");
  if (run && left(run)) console.log(`${count(left(run), "answer")} of this run were not asked for. Ask for them first if you still want them, since you judge better before you have seen any sources.`);
  const page = await gradePage(study, run);
  console.log(shown(run ? `Grade run ${run.plan.id}` : "Check what the AI graded", page.address, "the grades so far stay"));
  await page.graded;
  page.close();
  console.log(run ? `${runCounts(run)}\nNext: ${toGrade(study) ? "grade, for an older run" : "report"}.` : `${everyRun(study).map((one) => runCounts(one)).join("\n")}\nNext: ${toJudge(study) ?? "report"}.`);
}

function report(study: Study, folder: string) {
  const runs = study.runs(), held = study.chatRuns(), answers = runs.at(-1), newest = held.at(-1);
  if (!answers && !newest) throw new Refused("There is no run to report yet.");
  writeFileSync(join(folder, "report.html"), studyReport(study, runs, held), { mode: 0o600 });
  console.log(`${everyRun(study).map((run) => runCounts(run)).join("\n")}${answers ? `\nThe newest run of answers:\n${resultCounts(study, answers)}` : ""}${newest ? `\nThe newest run of chats:\n${chatCounts(study, newest)}` : ""}\nThe report is report.html in the study's folder. It holds private text.`);
}

/** Runs the command, and gives its exit code. `models` is asked for only by the step that needs them. */
export async function runStudy(args: string[], models: () => StudyModels): Promise<number> {
  const explain = (error: unknown) => console.error(error instanceof Refused || error instanceof MemoryError ? error.message : "The command failed.");
  // Node would show the error itself.
  for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, (error) => { explain(error); process.exit(1); });
  try {
    if (args.some((arg) => /^--max-usd(=|$)/.test(arg))) throw new Refused("A study takes no --max-usd. The user allows a paid run on the study's own page, and types its limit there.");
    const { values: { study: folder }, positionals: [step, ...more] } = (() => {
      try { return parseArgs({ args, options: { study: { type: "string" } }, allowPositionals: true }); }
      catch { throw new Refused(use); }
    })();
    const others = step === "from-ai" && more.length === 1 && /^[1-9]\d{0,3}$/.test(more[0]) ? Number(more[0]) : undefined;
    if (!folder || more.length && step !== "answer" && step !== "chats" && !others || step !== undefined && !["confirm", "capture", "answer", "chats", "for-ai", "from-ai", "grade", "report"].includes(step)) throw new Refused(use);
    const study = openStudy(folder), release = step === undefined ? undefined : study.hold();
    if (step === "confirm") await confirm(study);
    else if (step === "capture") await capture(study);
    else if (step === "answer") await answer(study, more, models());
    else if (step === "chats") await chats(study, more, models());
    else if (step === "for-ai") forAi(study);
    else if (step === "from-ai") fromAi(study, others);
    else if (step === "grade") await grade(study);
    else if (step === "report") report(study, folder);
    else console.log(standing(study));
    release?.();
    return 0;
  } catch (error) {
    explain(error);
    return 1;
  }
}
