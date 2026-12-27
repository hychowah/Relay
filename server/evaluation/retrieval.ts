import { MemoryError } from "../memory/index.ts";
import { fields } from "./checks.ts";
import type { EvaluationHost } from "./host.ts";
import type { Found } from "./replay.ts";
import type { Kept, Known } from "./score.ts";
import type { Trial } from "./trial.ts";
import type { Usable } from "./usable.ts";

const invalid = (message: string) => new MemoryError("invalid", message);

/** Asks again what was asked, on the state of memory that the answer had: could it have found better evidence? */
export function retrieval(host: EvaluationHost, usable: Usable): Trial {
  const keptOf = (ids: string[]): Kept[] => usable.values(ids).flatMap((value) => "unavailable" in value ? [] : value);
  return {
    decides: "retrieval",
    hand: (replay, checks) => replay.lacksRetrieval().length ? undefined : replay.retrieval(checks),
    take({ state, questions }, { answers }) {
      const there = new Set(state.memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId)));
      const text = (value: unknown, most: number) => {
        if (typeof value !== "string" || value.length > most) throw invalid("A value found has a name, a case and a content.");
        return value;
      };
      const found = (list: unknown): Found[] => {
        if (!Array.isArray(list) || list.length > 10_000) throw invalid("Send what was found as a list.");
        return list.map((item) => {
          const { versionId, projectId, key, content, appliesTo } = fields(item);
          return there.has(versionId) ? { versionId } : { key: text(key, 1000), content: text(content, 100_000),
            ...projectId === undefined ? {} : { projectId: projectId === null ? null : text(projectId, 100) }, ...appliesTo === undefined ? {} : { appliesTo: text(appliesTo, 1000) } };
        });
      };
      return { answers: questions.map(({ check, projectId, lookups }) => {
        const answer = Array.isArray(answers) && answers.map(fields).find((item) => item.check === check);
        if (!answer) throw invalid("Answer each question.");
        const compared = lookups.flatMap(({ tool, input, projectId }) => tool === "project_read" ? state.projects.filter(({ name }) => name === input.project).map(({ id }) => id) : projectId ?? []);
        return { check, projectId, compared, retrieved: found(answer.retrieved), given: found(answer.given) };
      }) };
    },
    tried(outcome, { inputs }) {
      // What there was in any project and of any bot, of which the side knows nothing: a value out of its reach is no fault of its search.
      const { memories } = usable.state(inputs.cutoff!.position, host.memory.values()), handed = new Set(outcome.there);
      const there = keptOf([...new Set([...handed, ...memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId))])]);
      const whole = (list: Found[]): Known[] => list.flatMap((item) => "content" in item ? item : there.filter(({ versionId }) => versionId === item.versionId));
      return ({ projectId: asked, compared, retrieved, given }) => {
        const within = [null, asked, ...compared];
        return { saved: null, there, retrieved: whole(retrieved), given: whole(given), answer: null, inReach: ({ versionId, projectId }) => handed.has(versionId!) && within.includes(projectId) };
      };
    },
  };
}
