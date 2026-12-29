// The steps of a private study: a person confirms and freezes its questions,
// then the evidence of the app under test is captured once. A study is private,
// so this prints ids, counts, states and fixed sentences, and never what another
// error says, which can quote it.
import { parseArgs } from "node:util";
import { type Captured, charactersOf, openStudy, type Study } from "../../server/evaluation/index.ts";
import { MemoryError } from "../../server/memory/index.ts";
import { takeEvidence } from "./app-source.ts";
import { Refused } from "./refused.ts";
import { confirmPage } from "./study-page.ts";

const use = `Use: node --import tsx tools/memory-eval.ts --study <folder> [confirm | capture]
Without a step it says what stands and what comes next.`;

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
  return `Frozen at ${frozen.frozenAt}: ${count(frozen.questions.length, "question")} and ${count(frozen.chats.length, "chat check")}.\nFingerprint: ${frozen.fingerprint}\n${captured ? found(captured) : "Next: capture."}`;
}

async function confirm(study: Study) {
  if (study.frozen()) throw new Refused("The study is frozen. A change to its questions, its verified material or its source needs a new folder.");
  console.log(reviewed(study));
  const page = await confirmPage(study);
  console.log(`Review it on this computer at ${page.address}\nThe address holds a key: do not pass it on. It works until this command ends. Ctrl+C ends it, and what you decided stays.`);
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

/** Runs the command, and gives its exit code. */
export async function runStudy(args: string[]): Promise<number> {
  const explain = (error: unknown) => console.error(error instanceof Refused || error instanceof MemoryError ? error.message : "The command failed.");
  // Node would show the error itself.
  for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, (error) => { explain(error); process.exit(1); });
  try {
    const { values: { study: folder }, positionals: [step, ...more] } = (() => {
      try { return parseArgs({ args, options: { study: { type: "string" } }, allowPositionals: true }); }
      catch { throw new Refused(use); }
    })();
    if (!folder || more.length || step !== undefined && step !== "confirm" && step !== "capture") throw new Refused(use);
    const study = openStudy(folder);
    if (step === "confirm") await confirm(study);
    else if (step === "capture") await capture(study);
    else console.log(standing(study));
    return 0;
  } catch (error) {
    explain(error);
    return 1;
  }
}
