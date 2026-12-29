import { type Arm, arms, type Captured, type Graded, type Outcome, type Plan, type PlaceState, placeStates, type StudyQuestion, type Verdict, verdicts } from "./study.ts";

// What counts in a study: what each arm got right, and what the evidence changed
// from one arm to the next. It reads what a person said and judges nothing itself.

export interface ArmResult {
  /** Every planned answer, by what became of it. */
  states: Record<PlaceState, number>;
  verdicts: Record<Verdict, number>;
  /** Answers that wait for a verdict. */
  open: number;
  /** Right, or an abstention from a question that the sources do not answer. */
  good: number;
  /** Such abstentions, of the graded answers to such questions. */
  abstentions: { right: number; of: number };
  /** Of the answers whose support was judged. */
  support: { of: number; unsupported: number; page: Record<"right" | "wrong" | "none", number>; conditions: Record<"stated" | "missing" | "none", number> };
  delivered: Record<"whole" | "partly" | "not", number>;
  /** Pictures of the evidence that were not in the request as they are, but smaller, or not at all. */
  pictures: { changed: number; missing: number };
  /** Half of the answers took no longer. An error is no answer. */
  medianMs: number | null;
  tokens: { input: number; output: number };
  usd: number;
}

/** Why the app's evidence did not lead to a good answer. "not known": the answer with verified material has no verdict to compare with. */
export type Loss = "no answer" | "also with verified material" | "nothing found" | "not all delivered" | "only with the app's evidence" | "not known";

export interface StudyResult {
  arms: Record<Arm, ArmResult>;
  /** Good in the second arm and not in the first, or the reverse, of the questions with a verdict in both. */
  changes: Array<{ from: Arm; to: Arm; compared: number; gains: string[]; regressions: string[] }>;
  losses: Array<{ question: string; why: Loss }>;
}

/** Sets of questions that rest on a common page, and so are no evidence apart from each other. A question that shares none is a set by itself. */
export function independent(questions: StudyQuestion[]): string[][] {
  const sets: Array<{ ids: string[]; pages: Set<string> }> = [];
  for (const { id, sources } of questions) {
    const own = { ids: [id], pages: new Set(sources.map(({ revision, page }) => JSON.stringify([revision, page]))) };
    for (const other of sets.filter(({ pages }) => [...own.pages].some((page) => pages.has(page)))) {
      own.ids.unshift(...other.ids);
      for (const page of other.pages) own.pages.add(page);
      sets.splice(sets.indexOf(other), 1);
    }
    sets.push(own);
  }
  return sets.map(({ ids }) => ids);
}

const none = <const Name extends string>(names: readonly Name[]) => Object.fromEntries(names.map((name) => [name, 0])) as Record<Name, number>;

/** The result of a run on these questions, by grades that belong to one version of what a right answer says. */
export function studyResult(questions: StudyQuestion[], plan: Plan, outcomes: Map<string, Outcome>, grades: Map<string, Graded>, captured: Captured): StudyResult {
  const asked = new Map(questions.map((one) => [one.id, one]));
  const places = plan.places.filter(({ question }) => asked.has(question)).map((place) => ({ ...place, ...outcomes.get(place.id)!, ...grades.get(place.id), missing: asked.get(place.question)!.kind === "missing" }));
  const good = ({ verdict, missing }: { verdict?: Verdict; missing: boolean }) => verdict === "right" || missing && verdict === "abstained";
  const of = (question: string, arm: Arm) => places.find((place) => place.question === question && place.arm === arm)!;

  const result = (arm: Arm): ArmResult => {
    const own = places.filter((place) => place.arm === arm), states = none(placeStates), said = none(verdicts), times = own.flatMap(({ state, ms }) => state === "failed" ? [] : ms ?? []).sort((a, b) => a - b);
    const support = { of: 0, unsupported: 0, page: none(["right", "wrong", "none"]), conditions: none(["stated", "missing", "none"]) }, delivered = none(["whole", "partly", "not"]);
    for (const place of own) {
      states[place.state]++;
      if (place.verdict) said[place.verdict]++;
      if (place.delivered) delivered[place.delivered.text]++;
      if (!place.support) continue;
      support.of++;
      support.unsupported += place.support.unsupported;
      support.page[place.support.page]++;
      support.conditions[place.support.conditions]++;
    }
    const sum = (what: (place: typeof own[number]) => number | undefined) => own.reduce((all, place) => all + (what(place) ?? 0), 0), graded = own.filter(({ verdict }) => verdict);
    return {
      states, verdicts: said, open: own.filter(({ text, verdict }) => text && !verdict).length, good: graded.filter(good).length,
      abstentions: { right: graded.filter(({ missing, verdict }) => missing && verdict === "abstained").length, of: graded.filter(({ missing }) => missing).length },
      support, delivered, pictures: { changed: sum(({ delivered }) => delivered?.pictures.changed), missing: sum(({ delivered }) => delivered && delivered.pictures.of - delivered.pictures.same - delivered.pictures.changed) },
      medianMs: times[Math.ceil(times.length / 2) - 1] ?? null,
      tokens: { input: sum(({ tokens }) => tokens?.input), output: sum(({ tokens }) => tokens?.output) }, usd: sum(({ usd }) => usd),
    };
  };

  const changes = ([["A", "B"], ["A", "C"], ["B", "C"]] as const).map(([from, to]) => {
    const both = questions.filter(({ id }) => of(id, from).verdict && of(id, to).verdict).map(({ id }) => ({ id, before: good(of(id, from)), after: good(of(id, to)) }));
    return { from, to, compared: both.length, gains: both.filter(({ before, after }) => !before && after).map(({ id }) => id), regressions: both.filter(({ before, after }) => before && !after).map(({ id }) => id) };
  });
  const found = new Map(captured.questions.map(({ id, state }) => [id, state]));
  const losses = questions.flatMap(({ id }): StudyResult["losses"] => {
    const own = of(id, "B"), verified = of(id, "C");
    if (own.state === "not run" || own.state === "unavailable" || own.text && !own.verdict || good(own)) return [];
    const why: Loss = !own.text ? "no answer" : verified.verdict && !good(verified) ? "also with verified material" : found.get(id) === "missed" ? "nothing found"
      : own.delivered?.text !== "whole" ? "not all delivered" : good(verified) ? "only with the app's evidence" : "not known";
    return [{ question: id, why }];
  });
  return { arms: Object.fromEntries(arms.map((arm) => [arm, result(arm)])) as Record<Arm, ArmResult>, changes, losses };
}
