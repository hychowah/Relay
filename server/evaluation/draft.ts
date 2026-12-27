import { randomUUID } from "node:crypto";
import type { Message } from "../../shared/types.ts";
import { sharedWords } from "../word-search.ts";
import type { MemoryScope, StoredValue } from "../memory/index.ts";
import { mentions } from "./broad-match.ts";
import type { Check, Expected } from "./checks.ts";
import type { Report } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";
import type { CaseInputs } from "./inputs.ts";

type Value = Omit<StoredValue, "ended">;

const about = ({ key, appliesTo }: Value) => `${key} ${appliesTo}`;
const ask = ({ key, appliesTo }: Value) => `What is the ${key}${appliesTo ? ` for ${appliesTo}` : ""}?`;

/**
 * Proposes checks by fixed rules, without a model. It looks for a value that
 * the user had said before the question and that the model was not given,
 * because it was saved too late, left out or in another project. Of several
 * it takes the one that shares the most words with the question and the
 * reports. With `picked`, the message that a person says decided the matter,
 * it takes the value saved from that. Without a value it proposes nothing.
 */
export function draft(host: EvaluationHost, { botId, inputs, question, answer, reports }: {
  botId: string | null; inputs: CaseInputs; question?: Message; answer?: Message; reports: Report[];
}, picked: string | null = null): Expected {
  const nothing: Expected = { source: picked, checks: [] };
  // Without the step nobody knows what the model was not given.
  if (!question || !inputs.cutoff && !picked) return nothing;
  /** Of each memory, the value that the user had said last when they asked. */
  const known = (projectIds: Array<string | null>): Value[] => {
    const readers: MemoryScope[] = projectIds.map((projectId) => ({ botId, projectId }));
    return host.memory.stateAt(host.memory.position(), readers).memories.flatMap(({ id, versions, createdAt: _, ...place }) => {
      const said = versions.filter((version) => version.statedAt <= question.createdAt && !version.open && !version.appliesFrom);
      return said.length ? [{ ...said.reduce((a, b) => b.statedAt > a.statedAt ? b : a), ...place, id }] : [];
    });
  };
  const moved = reports.flatMap((report) => report.moved ?? []), given = new Set(inputs.reads.flatMap(({ included }) => included));
  const readable = known([inputs.project?.id ?? null, ...moved.map(({ after }) => after.projectId)]);
  const told = [question.text, ...reports.map(({ note }) => note ?? "")].join("\n");
  const fits = picked ? readable.filter((value) => value.sourceMessageId === picked)
    : readable.filter((value) => !given.has(value.versionId) &&
      // What the question itself says was no secret to the answer, unless it went to the wrong project.
      (value.sourceMessageId !== question.id || moved.some(({ after }) => after.versionIds.includes(value.versionId))));
  const likeness = (value: Value) => sharedWords(told, `${about(value)} ${value.content}`);
  const [expected] = fits.filter((value) => picked || likeness(value) > 0)
    .sort((a, b) => likeness(b) - likeness(a) || b.statedAt.localeCompare(a.statedAt));
  if (!expected) return nothing;

  // Also one that was undone or moved since. The match takes too much, which a person sees when they review the proposal.
  const wrong = host.memory.values([...given]).filter((value) => value.versionId !== expected.versionId && answer &&
    mentions(answer.text, value) && sharedWords(about(value), about(expected)) > 0);
  const ref = ({ versionId }: Value) => ({ versionId }), source = expected.sourceMessageId ?? picked;
  const proposal = (role: Check["role"], asked: Check["question"], expects: Value, forbids: Value[]): Check =>
    ({ id: randomUUID(), role, question: asked, expects: ref(expects), forbids: forbids.map(ref), source: expects.sourceMessageId ?? null, verified: false });
  // What was right beside it: the value given in its place, where that holds, and those of the same names in other projects.
  const beside = wrong.filter(({ id, ended }) => id !== expected.id && !ended), names = [expected, ...beside].map(({ key }) => key);
  const others = known(host.memory.stateAt(host.memory.position(), []).projects.map(({ id }) => id))
    .filter((value) => value.projectId !== null && value.projectId !== expected.projectId && names.includes(value.key) && !beside.some(({ versionId }) => versionId === value.versionId))
    .sort((a, b) => b.statedAt.localeCompare(a.statedAt)).slice(0, 2);
  return {
    source,
    checks: [
      proposal("flagged", { messageId: question.id }, expected, wrong),
      proposal("next use", { text: ask(expected), projectId: expected.projectId }, expected, wrong),
      ...[...beside, ...others].map((value) => proposal("control", { text: ask(value), projectId: value.projectId }, value, [expected])),
    ],
  };
}
