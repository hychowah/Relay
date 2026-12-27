import type { SavedMemory } from "../../shared/types.ts";
import { MemoryError } from "../memory/index.ts";
import type { EvaluationHost } from "./host.ts";

/** In place of what said something that the user has forgotten since. */
export type Gone = { forgotten: true };

/** What should be so: a value by its id or, where Relay holds none, as a person wrote it. */
export type Fact = Gone | { versionId: string } | Pick<SavedMemory, "projectId" | "key" | "content" | "appliesTo">;

/** One question and what a right answer to it holds. */
export interface Check {
  id: string;
  /** "flagged": the question itself. "next use": the same thing asked in a fresh chat. "control": something near it that was right and must stay so. */
  role: "flagged" | "next use" | "control";
  question: Gone | { messageId: string } | { text: string; projectId: string | null };
  /** Null: the message decided nothing, so nothing may be saved. */
  expects: Fact | null;
  forbids: Fact[];
  /** The message of the user that supports it. */
  source: string | null;
  /** The day (YYYY-MM-DD) from which it counts, for a requirement that came later. */
  from?: string;
  /** Only a person sets it. A check that is not verified is a proposal. */
  verified: boolean;
}

/** What should have come of a case. */
export interface Expected {
  /** The message of the user that decided the matter. Null: no rule found it, and nobody has picked it yet. */
  source: string | null;
  checks: Check[];
}

const invalid = (message: string) => new MemoryError("invalid", message);
/** Something that was sent and should have fields. */
export function fields(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object") throw invalid("Something sent here must be an object with fields.");
  return value;
}
const roles = ["flagged", "next use", "control"];

/** The messages that a check rests on. */
export const messagesOf = ({ source, question }: Check): string[] => [source ?? [], "messageId" in question ? question.messageId : []].flat();

/** Reads checks that a person wrote, edited or verified. What those of `before` name may be gone. */
export function readChecks(raw: unknown, host: EvaluationHost, before: Check[]): Check[] {
  const known = new Set(before.flatMap(messagesOf));
  if (!Array.isArray(raw) || raw.length > 20) throw invalid("Send at most 20 checks.");
  const text = (value: unknown, name: string, most = 2000) => {
    if (typeof value !== "string" || !value.trim() || value.length > most) throw invalid(`${name} must be a text of at most ${most} characters.`);
    return value.trim();
  };
  const project = (id: unknown) => {
    if (id !== null && (typeof id !== "string" || host.memory.projectName(id) === undefined)) throw invalid("Project not found.");
    return id as string | null;
  };
  const message = (id: unknown) => {
    if (typeof id !== "string" || !known.has(id) && !host.chatOf(id)) throw invalid("Message not found.");
    return id;
  };
  const fact = (sent: unknown): Fact => {
    const value = fields(sent);
    if (value.forgotten === true) return { forgotten: true };
    if (!("versionId" in value)) return {
      projectId: project(value.projectId ?? null), key: text(value.key, "The name", 100), content: text(value.content, "The value"),
      appliesTo: value.appliesTo ? text(value.appliesTo, "The case", 100) : "",
    };
    // One that is gone may stay, so that the rest of its check can be edited.
    return { versionId: text(value.versionId, "The value's id", 100) };
  };
  const checks = raw.map((item: Record<string, any>): Check => {
    if (!item || !roles.includes(item.role)) throw invalid(`A check is one of: ${roles.join(", ")}.`);
    if (item.from !== undefined && !/^\d{4}-\d\d-\d\d$/.test(item.from)) throw invalid("The day must be YYYY-MM-DD.");
    if (!Array.isArray(item.forbids) || item.forbids.length > 20) throw invalid("Send at most 20 forbidden values.");
    return {
      id: text(item.id, "The check's id", 100), role: item.role as Check["role"],
      question: item.question?.forgotten === true ? { forgotten: true } : item.question?.messageId !== undefined ? { messageId: message(item.question.messageId) }
        : { text: text(item.question?.text, "The question"), projectId: project(item.question.projectId ?? null) },
      expects: item.expects === null ? null : fact(item.expects), forbids: item.forbids.map(fact),
      source: item.source === null || item.source === undefined ? null : message(item.source),
      ...(item.from === undefined ? {} : { from: item.from as string }), verified: item.verified === true,
    };
  });
  if (new Set(checks.map(({ id }) => id)).size < checks.length) throw invalid("Each check needs an id of its own.");
  return checks;
}
