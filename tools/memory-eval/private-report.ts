// Writes a private comparison as text for the command, with nothing private in it.
import type { ComparisonView } from "../../server/evaluation/index.ts";

type Tried = ComparisonView["cases"][number]["sides"][number];

const plural = (count: number, one: string, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const words = { right: "right", wrong: "wrong", "not ready": "not there yet", "out of reach": "out of reach", "to review": "to be judged", "not tested": "not tested" };
const unknown: Record<NonNullable<Tried["timing"]>["unknown"][number], string> = {
  usable: "whether it saved the value, which a person must judge", needed: "when memory was read", reply: "what it would reply, since none came",
  answer: "what a model would answer", chats: "whether the answer came from memory, since the model searched the chats", tools: "what a tool would have given that a replay does not have",
  check: "what the model would have said in a check, which the recording does not tell",
  refused: "what the model would have done next, where this version refused a call that Relay had not refused then",
  elsewhere: "what came of a change to memory in between from another chat, an earlier message or by hand, which no version got here",
};
const lacking: Record<keyof ComparisonView["lacks"], string> = {
  question: "its question", source: "the message that decided it", step: "the state of memory at its start", bot: "the bot's text as it was", tools: "an app, a page or a screenshot",
  messages: "a message in between", search: "the words of a search", values: "values forgotten since", page: "a project page as it was", changed: "a project as it was", calls: "what the model did then",
};

const whereGiven: Record<NonNullable<Tried["checks"][number]["measured"]>["places"][number]["by"], string> = { context: "in the context", memory_search: "in a search", project_read: "in another project that was read" };

/** What it took to give the model what each check needs, a line for each. `ids`: the checks of the case, so that a number means the same one on each side. */
const taken = (name: string, { checks }: Tried, ids: string[]): string[] => checks.flatMap(({ id, measured }) => measured ? `    ${name}, check ${ids.indexOf(id) + 1}: ${[
  `${plural(measured.memories, "memory", "memories")}, ${plural(measured.characters, "character")}`,
  measured.places.length ? `the needed one is ${measured.places.map(({ by, at, of }) => `number ${at} of ${of} ${whereGiven[by]}`).join(" and ")}` : "",
  plural(measured.conflicting, "conflicting value"), `found in ${measured.ms.toFixed(1)} ms`].filter(Boolean).join("; ")}` : []);

/** The results of one side of a case: each check in a word or, when it was tried more than once, how often it was right. */
function results(tried: Tried[]): string {
  const [first, ...more] = tried.filter(({ status }) => status === "done");
  if (!first) return tried[0].status;
  if (!first.checks.length) return "no check that counts";
  return first.checks.map(({ id, result }) => {
    const all = [result, ...more.map(({ checks }) => checks.find((check) => check.id === id)?.result ?? "not tested")];
    return all.length === 1 ? words[result] : `right ${all.filter((one) => one === "right").length} of ${all.length} times`;
  }).join(", ");
}

/** When the value could be used and was needed, and what is not known. */
function timing({ timing, usd }: Tried): string {
  if (!timing) return "";
  const { usableMs, neededMs, replyMs, lateMs, alsoSaved } = timing;
  return `; ${[
    usableMs === null ? timing.unknown.includes("usable") ? "" : "the value was not usable" : `the value was usable after ${seconds(usableMs)}`,
    neededMs === null ? "" : `needed after ${seconds(neededMs)}`, `replied in ${seconds(replyMs)}`, usd === undefined ? "" : `cost $${usd.toFixed(4)}`,
    lateMs > 0 ? `a message came ${seconds(lateMs)} later than in the original, because the reply before it was not over` : "",
    alsoSaved ? `also saved ${plural(alsoSaved, "other value")} from that message` : "",
    timing.unknown.length ? `not known: ${timing.unknown.map((what) => unknown[what]).join("; ")}` : "",
  ].filter(Boolean).join(", ")}`;
}

const ended: Record<NonNullable<NonNullable<ComparisonView["permission"]>["ended"]>, string> = {
  limit: "it ended because the next request could have gone past the limit", refused: "it ended because Relay could not reach the provider", forgotten: "it ended because something was forgotten",
  restart: "it ended because Relay was started again", over: "it ended with the comparison",
  unlisted: "it ended because a version's agent sent something that is not on Relay's list of what may leave (server/evaluation/outgoing.ts), so that was not sent", idle: "it ended with the comparison, because nothing had come from its command for 20 minutes",
};

/** What the user is asked to allow. */
export const asking = ({ id, sides, permission }: ComparisonView): string => {
  const { provider, cases, models, sends } = permission!;
  return [`Comparison ${id} needs your permission. Nothing has left this computer yet.`, `If you allow it, Relay sends to ${provider}, for the model ${models.join(" and ")}, private text of ${plural(cases, "case")}:`,
    ...sends.map((what) => `  - ${what}`), ...sides.flatMap(({ name, times, provider }) => provider ? `  ${name} tries each case ${plural(times, "time")}.` : [])].join("\n");
};

export function report({ id, status, kind, sides, differs, cause, chance, permission, cases, counted, unjudged, outdated, leftOut, lacks, removed }: ComparisonView): string {
  const attempts = cases.flatMap((item) => item.sides), count = (wanted: string) => attempts.filter((attempt) => attempt.status === wanted).length;
  const again = kind === "manager";
  const lines = [`Comparison ${id}${status === "done" ? "" : `, ${status}`}: ${plural(counted, "check")} on ${plural(cases.length, "case")}.${permission ? "" : " No real model ran, so it cost $0."}`];
  if (permission) lines.push(`${permission.provider} was asked for ${permission.models.join(" and ")}: spent $${permission.spentUsd.toFixed(4)}${permission.allowed ? ` of at most $${permission.allowed.maxUsd}, on ${permission.allowed.used} of ${plural(permission.allowed.cases, "case")} allowed` : ". Nobody allowed it, so nothing was sent"}. ${permission.state === "given" ? "The permission holds." : permission.ended ? `The permission holds no more: ${ended[permission.ended]}.` : ""}`.trim());
  sides.forEach(({ name, right, wrong, notThere, outOfReach, toReview, better }, index) => {
    const ms = attempts.reduce((sum, attempt) => sum + (attempt.side === index && attempt.ms || 0), 0);
    lines.push(`  ${name}: ${right} right, ${wrong} wrong, ${notThere} not there yet, ${outOfReach} out of reach, ${toReview} to be judged; right where another is not: ${better}; ${seconds(ms)}`);
  });
  if (chance && differs.length) lines.push(`What differs: ${differs.join(", ")}. A model answers differently each time, and each case was tried only once, so a difference in the results can be chance. Name a side with :3 after its model to try each case three times.`);
  else lines.push(cause ? `Only the ${cause === "model" ? "model" : `stage "${cause}"`} differs, so what differs in the results comes from it.`
    : differs.length ? `What differs: ${differs.join(", ")}. Nobody can tell from this which part helped.` : "The sides are the same version of memory.");
  const most = (of: "notThere" | "outOfReach") => Math.max(0, ...sides.map((side) => side[of])), [early, beyond] = [most("notThere"), most("outOfReach")];
  if (again) {
    if (sides.some(({ model }) => model === "recorded")) lines.push("The model's original calls were played back, so this does not show what a model would do with other instructions or other memories before it. Its answers are not judged. Beside a model whose answer to a check is judged, that check makes no side better.");
    if (early) lines.push("Not there yet: that version had not saved the value, or not yet, when the question was asked. This counts also where the answer was right.");
    if (beyond) lines.push("Out of reach: that version had the value, but only in another project than the question was in, or for another bot.");
  } else {
    // Nobody's search could have found these.
    if (early) lines.push(`Not there yet: ${plural(early, "check needs", "checks need")} a value that memory did not have, as the check says it, when the answer was made. No search of it could have found that.`);
    if (beyond) lines.push(`Out of reach: ${plural(beyond, "check needs", "checks need")} a value that memory had then, but only in another project than the question was in, or for another bot. No search for that question could have found it.`);
  }
  for (const { id, unavailable, chatSearch, sides: tried } of cases) {
    const found = chatSearch === null ? "nobody has named the message that decided it" : `a search of the chats ${chatSearch ? "finds" : "does not find"} the message that decided it`;
    if (unavailable) { lines.push(`  case ${id}: cannot be used now (${unavailable})`); continue; }
    const own = sides.map((_, index) => tried.filter(({ side }) => side === index));
    lines.push(again ? `  case ${id}: ${found}` : `  case ${id}: ${own.flatMap((tried, index) => tried.length ? `${sides[index].name}: ${results(tried)}` : []).join("; ")}; ${found}`);
    const ids = [...new Set(tried.toSorted((a, b) => b.checks.length - a.checks.length).flatMap(({ checks }) => checks.map(({ id }) => id)))];
    own.forEach((all, index) => { for (const one of all) lines.push(...taken(sides[index].name, one, ids)); });
    if (again) own.forEach((tried, index) => { if (tried.length) lines.push(`    ${sides[index].name}: ${results(tried)}${tried.length === 1 ? timing(tried[0]) : tried.map((one, n) => one.timing ? `\n      time ${n + 1}${timing(one).replace(";", ":")}` : "").join("")}`); });
  }
  const left = [[leftOut.incomplete, "incomplete"], [leftOut.disputed, "not confirmed"], [leftOut.excluded, "taken out"], [leftOut.unavailable, "unavailable"], [leftOut.unseen, "kept for a first use"]] as const;
  lines.push(`Cases left out: ${left.map(([count, why]) => `${count} ${why}`).join(", ")}.`);
  const missing = Object.entries(lacks) as Array<[keyof typeof lacks, number]>;
  if (missing.length) lines.push(`What the incomplete ones lack: ${missing.map(([what, count]) => `${lacking[what]} (${count})`).join(", ")}.`);
  if (cases.some(({ sides }) => sides.some(({ checks }) => checks.some(({ measured }) => measured?.conflicting)))) lines.push("A conflicting value is called the same as the needed one, or the check forbids it. That need be no fault: a general value and an exception to it can both belong there.");
  if (unjudged) lines.push(`Judged by nobody yet: ${unjudged}.`);
  if (outdated) lines.push(`Results that no longer hold: ${plural(outdated, "check")}. The check has changed since, or how Relay scores. Score them again with --rescore ${id}, which costs nothing, or compare again where the question has changed.`);
  if (count("failed")) lines.push(`${plural(count("failed"), "attempt")} failed: that version did not manage the case${permission ? ", or its model gave no answer" : ""}.`);
  if (count("ended")) lines.push(`${plural(count("ended"), "attempt")} ended early: stopped, ${permission ? "without permission, " : ""}or what the case uses changed.`);
  if (removed) lines.push(`${plural(removed, "attempt")} gone since, with a forgotten value, a deleted chat or a deleted case.`);
  return lines.join("\n");
}
