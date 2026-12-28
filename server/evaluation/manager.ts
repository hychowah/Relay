import { type Check, fields } from "./checks.ts";
import { type Found, idsOf, type ManagerAnswer, type ManagerInputs, type ManagerResult } from "./replay.ts";
import { rubric } from "./rubric.ts";
import { type Kept, type Known, score, type Verdict } from "./score.ts";
import { type Answer, invalid, listOf, type Outcome, type Timing, type Trial, valueReader } from "./trial.ts";
import type { Usable } from "./usable.ts";

export type ManagerOutcome = Outcome<Answer & ManagerAnswer> & Omit<ManagerResult, "answers">;

/** Goes through the user's messages again at their old pace, from the state before the one that decided the matter: would it have saved the right thing in time? */
export function manager(usable: Usable): Trial<ManagerInputs, ManagerOutcome> {
  /** A saved value where the scorer cannot take one without its project or case: what is not told is known only by `Known`. */
  const own = (value: Found): Known[] => "content" in value ? [value] : usable.kept([value.versionId]);
  /** Whether a value that stood would be the one that a check expects. */
  const is = (value: Known, check: Check, values: Kept[]): Verdict =>
    score({ expects: check.expects, forbids: [] }, { saved: null, there: [value as Kept], retrieved: null, given: null, answer: null }, rubric, values)["ready in time"].verdict;

  return {
    decides: "saving",
    hand: (replay, checks) => replay.lacksManager().length ? undefined : replay.manager(checks),
    take({ state, questions, events }, { answers, saves, lateMs, lacked }) {
      const value = valueReader(state), projects = new Set(state.projects.map(({ id }) => id)), messages = new Set(events.map(({ messageId }) => messageId));
      const time = (sent: unknown): number => {
        if (typeof sent !== "number" || !Number.isFinite(sent)) throw invalid("A time is a number of milliseconds.");
        return Math.round(sent);
      };
      const result = {
        saves: listOf(saves, (item) => {
          const { value: saved, from, after, until } = fields(item);
          if (!messages.has(from)) throw invalid("A saved value names the message it is from.");
          return { value: value(saved), from, after: time(after), until: until === null ? null : time(until) };
        }),
        answers: questions.map(({ check, projectId }) => {
          const answer = Array.isArray(answers) && answers.map(fields).find((item) => item.check === check);
          if (!answer) throw invalid("Answer each question.");
          const { inProject, readAt, text, replyMs, searchedChats } = answer;
          if (inProject !== null && !projects.has(inProject)) throw invalid("Project not found.");
          if (text !== null && (typeof text !== "string" || text.length > 100_000)) throw invalid("A reply is a text.");
          return { check, projectId, compared: listOf(answer.compared, String).filter((id) => projects.has(id)), retrieved: listOf(answer.retrieved, value), given: listOf(answer.given, value),
            inProject, readAt: readAt === null ? null : time(readAt), text, replyMs: time(replyMs), searchedChats: searchedChats === true };
        }),
        lateMs: time(lateMs), lacked: (["tools", "check", "refused"] as const).filter((what) => Array.isArray(lacked) && lacked.includes(what)),
      };
      const said = [...result.saves.flatMap(({ value }) => "content" in value ? value : []), ...result.answers.flatMap(({ text }) => text ? { key: "", content: text } : [])];
      return said.length ? { ...result, answers: [...result.answers, { check: "", projectId: null, compared: [], retrieved: said, given: [], inProject: null, readAt: null, text: null, replyMs: 0, searchedChats: false }] } : result;
    },
    tried(outcome, { expected, checks }) {
      const before = usable.kept(outcome.there), saves = outcome.saves.map((save) => ({ ...save, value: own(save.value)[0] })).filter(({ value }) => value);
      const saved = saves.filter(({ from }) => from === expected.source).map(({ value }) => value as Kept), known = [...before, ...knownBy(checks)];
      const whole = (list: Found[]): Known[] => list.flatMap((item) => "content" in item ? item : before.filter(({ versionId }) => versionId === item.versionId));
      return ({ readAt, inProject, compared, retrieved, given, text }, check) => {
        const within = [null, inProject, ...compared];
        return {
          // Only what the deciding message should have saved. What else it saved may be right too, since a check names one value: `timing` counts it.
          saved: check.expects === null ? saved : check.source === expected.source ? saved.filter((value) => !isOther(value, known, check, usable.kept(idsOf([check])))) : null,
          known: before,
          there: readAt === null ? null : [...before, ...saves.filter(({ after, until }) => after <= readAt && (until === null || until > readAt)).map(({ value }) => value as Kept)],
          retrieved: whole(retrieved), given: whole(given), answer: text, inReach: ({ projectId }) => projectId === undefined || within.includes(projectId),
        };
      };
    },
    timing(outcome, { expected, checks, replay }) {
      const check = checks.find(({ role, source }) => role === "flagged" && source === expected.source) ?? checks.find(({ source, expects }) => expects && source === expected.source);
      const answer = outcome.answers.find((item) => item.check === (check ?? checks[0])?.id);
      if (!answer) return undefined;
      const unknown: Timing["unknown"] = [], before = usable.kept(outcome.there), values = check ? usable.kept(idsOf([check])) : [];
      // One that was taken out again before it was needed was of no use.
      const useful = outcome.saves.filter(({ until }) => until === null || answer.readAt === null || until > answer.readAt);
      const mine = useful.flatMap(({ value, after }) => own(value).map((value) => ({ value, after }))).concat(before.map((value) => ({ value, after: 0 })));
      const came = check?.expects ? mine.map(({ value, after }) => ({ after, verdict: is(value, check, values) })) : [], right = came.filter(({ verdict }) => verdict === "right");
      if (!right.length && came.some(({ verdict }) => verdict === "to review")) unknown.push("usable");
      if (answer.readAt === null) unknown.push("needed");
      if (answer.text === "") unknown.push("reply");
      if (answer.text === null) unknown.push("answer");
      if (answer.searchedChats) unknown.push("chats");
      unknown.push(...outcome.lacked);
      if (replay.elsewhere()) unknown.push("elsewhere");
      const known = [...before, ...knownBy(checks)];
      return {
        check: answer.check, usableMs: right.length ? Math.min(...right.map(({ after }) => after)) : null, neededMs: answer.readAt, replyMs: answer.replyMs, lateMs: outcome.lateMs, unknown,
        alsoSaved: outcome.saves.filter(({ from, value }) => from === expected.source && own(value).some((value) => isOther(value as Kept, known, check ?? { expects: null }, values))).length,
      };
    },
  };

  /** What the checks expect, as values. */
  function knownBy(checks: Check[]): Kept[] {
    return checks.flatMap(({ expects }) => expects && "content" in expects ? expects : usable.kept(expects && "versionId" in expects ? [expects.versionId] : []));
  }
}

/** Whether a saved value is for certain another than what this check expects, wherever it was put, and than all that is known. */
const isOther = (value: Kept, known: Kept[], { expects }: Pick<Check, "expects">, values: Kept[]) =>
  score({ expects, forbids: [] }, { saved: [value], known, there: null, retrieved: null, given: null, answer: null }, rubric, values).write.why === "not decided";
