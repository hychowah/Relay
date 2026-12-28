import type { ManagerInputs, ManagerResult, ReplayInputs } from "../../server/evaluation/index.ts";
import type { open } from "./invented-cases.ts";

/** A side as the command tells Relay of it. */
export const made = (name: string, stages: Record<string, string> = {}, rest = "rest") => ({ name, memory: { contract: 1, rest,
  stages: { extraction: { id: stages.extraction ?? "extraction 1", contract: 1 }, search: { id: stages.search ?? "search 1", contract: 1 }, ranking: { id: stages.ranking ?? "ranking 1", contract: 1 }, consolidation: null } } });
export const sides = [made("old"), made("new", { ranking: "ranking 2" })];
export type Made = { id: string; attempts: Array<{ id: string; side: number; case: string }> };
/** The same two where messages are said again. */
export const manager = { kind: "manager", sides: sides.map((side) => ({ ...side, model: "script" })) };

type There = Pick<ReplayInputs, "state"> & { questions: Array<{ check: string; projectId: string | null }> };
/** What a side that finds nothing, or all that was there, sends back. */
export const answers = ({ questions, state }: There, finds = true) => ({ ms: 5, answers: questions.map(({ check, projectId }) => {
  const found = finds ? state.memories.filter((memory) => memory.projectId === projectId).flatMap(({ versions }) => versions.map(({ versionId }) => ({ versionId }))) : [];
  return { check, retrieved: found, given: found };
}) });
/** What a side sends back that saved these values, at these times, and gave each to the questions of its project after that. */
export function saidAgain(inputs: ManagerInputs, saved: Array<{ content: string; after: number; projectId: string; appliesTo?: string }> = [], text: string | null = null): ManagerResult & { ms: number } {
  const { events, questions } = inputs, saves = saved.map(({ after, appliesTo = "", ...value }) => ({ value: { key: "housing", appliesTo, ...value }, from: events[0].messageId, after, until: null }));
  return { ms: 5, saves, lateMs: 0, lacked: [], answers: answers(inputs).answers.map((answer, index) => {
    const question = questions[index], readAt = "messageId" in question ? events.find(({ messageId }) => messageId === question.messageId)!.after : question.after;
    const found = [...answer.given, ...saves.filter(({ after, value }) => after <= readAt && value.projectId === question.projectId).map(({ value }) => value)];
    return { check: answer.check, retrieved: found, given: found, inProject: question.projectId, readAt, compared: [], text, replyMs: 10, searchedChats: false };
  }) };
}
/** Asks for the inputs of an attempt. */
export const start = (db: ReturnType<typeof open>, { id }: { id: string }) => db.request("POST", `/api/attempts/${id}/start`);
