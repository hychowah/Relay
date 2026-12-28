import { fields } from "./checks.ts";
import type { EvaluationHost } from "./host.ts";
import type { Found, ReplayInputs } from "./replay.ts";
import type { Known } from "./score.ts";
import { type Answer, invalid, listOf, type Outcome, type Trial, valueReader } from "./trial.ts";
import type { Usable } from "./usable.ts";

/** Asks again what was asked, on the state of memory that the answer had: could it have found better evidence? */
export function retrieval(host: EvaluationHost, usable: Usable): Trial<ReplayInputs, Outcome> {
  return {
    decides: "retrieval",
    hand: (replay, checks) => replay.lacksRetrieval().length ? undefined : replay.retrieval(checks),
    take({ state, questions }, { answers }) {
      const value = valueReader(state);
      return { answers: questions.map(({ check, projectId, lookups }): Answer => {
        const answer = Array.isArray(answers) && answers.map(fields).find((item) => item.check === check);
        if (!answer) throw invalid("Answer each question.");
        const compared = lookups.flatMap(({ tool, input, projectId }) => tool === "project_read" ? state.projects.filter(({ name }) => name === input.project).map(({ id }) => id) : projectId ?? []);
        return { check, projectId, compared, retrieved: listOf(answer.retrieved, value), given: listOf(answer.given, value) };
      }) };
    },
    tried(outcome, { inputs }) {
      // What there was in any project and of any bot, of which the side knows nothing: a value out of its reach is no fault of its search.
      const { memories } = usable.state(inputs.cutoff!.position, host.memory.values()), handed = new Set(outcome.there);
      const there = usable.kept([...new Set([...handed, ...memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId))])]);
      const whole = (list: Found[]): Known[] => list.flatMap((item) => "content" in item ? item : there.filter(({ versionId }) => versionId === item.versionId));
      return ({ projectId: asked, compared, retrieved, given }) => {
        const within = [null, asked, ...compared];
        return { saved: null, there, retrieved: whole(retrieved), given: whole(given), answer: null, inReach: ({ versionId, projectId }) => handed.has(versionId!) && within.includes(projectId) };
      };
    },
  };
}
