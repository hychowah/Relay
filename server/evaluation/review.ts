import { Hono } from "hono";
import { type Chat, MemoryError } from "../memory/index.ts";
import { searchWords } from "../word-search.ts";
import type { CaseParts, CaseRow, Cases, CaseStatus } from "./cases.ts";
import { fields, readChecks } from "./checks.ts";
import type { Flags, Report } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";
import { exchange } from "./inputs.ts";
import type { Said, Usable } from "./usable.ts";
import { blocked, type CaseView, type Placed, view } from "./view.ts";

/** A case in the list of them. Of one that cannot be used now there is no text. */
export interface ListedCase extends CaseRow {
  /** Who or what reported it, and when, also what was taken back. */
  reports: Array<Pick<Report, "by" | "kind" | "at" | "withdrawnAt">>;
  /** Confirmed, but kept for a first use. */
  heldBack: boolean;
  unavailable?: CaseView["unavailable"];
  question?: string | null;
}

/** How many messages are offered at a time. */
const offered = 20;

/** What a person can decide. "keep": confirmed, but kept out of the regression set until it is first used. */
const decisions: Record<string, { status: CaseStatus; set?: CaseParts["membership"]["set"] }> = {
  confirm: { status: "confirmed", set: "regression" }, keep: { status: "confirmed", set: "unseen" },
  dismiss: { status: "dismissed" }, defer: { status: "deferred" }, withdraw: { status: "withdrawn" },
};

/**
 * What a person does with the cases, over HTTP. `propose` drafts checks anew
 * from the message that a person says decided the matter. A refusal is thrown.
 */
export function reviewRoutes(host: EvaluationHost, flags: Flags, cases: Cases, usable: Usable, { off, now, propose, erase }: {
  off(): string | null; now(): string; propose(row: CaseRow, source: string): CaseParts["expected"]; erase(ids: string[]): void;
}): Hono {
  const app = new Hono(), show = (id: string): CaseView => view(host, flags, cases, usable, cases.get(id)!);
  /** The case, which must be prepared and usable to be changed. */
  const open = (id: string): CaseRow => {
    const row = cases.get(id);
    if (!row) throw new MemoryError("missing", "Test case not found.");
    const reason = off();
    if (reason) throw new MemoryError("conflict", `${reason} It cannot hold test cases.`);
    if (row.status === "preparing") throw new MemoryError("conflict", "This test case is still being prepared.");
    if (blocked(host, flags, cases, row)) throw new MemoryError("conflict", "This test case cannot be used now.");
    return row;
  };
  /** A change is made to the version that the person saw, so that it brings back nothing that was taken out since. */
  const seen = (id: string, version: unknown) => {
    const latest = cases.latest(id, "expected")!;
    if (version !== usable.version(latest.revision)) throw new MemoryError("conflict", "The checks have changed since. Look at them again.");
    return latest;
  };

  /** Whether a person has verified a check that can be used, without which no case is confirmed. */
  const isVerified = (id: string): boolean => {
    const { expected, unusable } = show(id);
    return expected!.data.checks.some((check) => check.verified && !unusable!.includes(check.id));
  };

  /** The question of a case. */
  const askedIn = ({ chatId, messageId }: CaseRow) => {
    const { messages, runs } = host.chat(chatId)!;
    return exchange({ messages, runs }, messageId).question;
  };

  /** Reads a message that can be named as the one that decided a case with this question: the user's own, and from before the answer. Undefined for any other. */
  const deciding = (question: ReturnType<typeof askedIn>) => {
    return (id: string, chat: Pick<Chat, "messages" | "runs"> | undefined): Extract<Said, { text: string }> | undefined => {
      const message = chat?.messages.find((message) => message.id === id);
      if (message?.role !== "user" || !question || message.createdAt > question.createdAt) return undefined;
      const said = usable.message(id, chat);
      return "text" in said ? said : undefined;
    };
  };

  const questionOf = ({ chatId, messageId }: CaseRow) => {
    const { messages, runs } = host.chat(chatId)!, { question } = exchange({ messages, runs }, messageId), said = question && usable.message(question.id, { messages, runs });
    return said && "text" in said ? said.text : null;
  };

  app.get("/api/cases", (c) => c.json({
    /** Why Relay makes no test cases here, or null when it does. */
    off: off(),
    cases: cases.all().map((row): ListedCase => {
      const unavailable = blocked(host, flags, cases, row), reports = flags.of(row.id).map(({ by, kind, at, withdrawnAt }) => ({ by, kind, at, withdrawnAt }));
      const heldBack = row.status === "confirmed" && cases.latest(row.id, "membership")?.data.set === "unseen";
      return { ...row, reports, heldBack, ...unavailable ? { unavailable } : { question: questionOf(row) } };
    }),
  }));
  app.get("/api/cases/:id", (c) => {
    if (!cases.get(c.req.param("id"))) throw new MemoryError("missing", "Test case not found.");
    return c.json(show(c.req.param("id")));
  });
  // The user's messages to choose the deciding one from, of the same bot: those that best fit the words `q`, or without words the newest.
  app.get("/api/cases/:id/messages", (c) => {
    const row = open(c.req.param("id")), words = c.req.query("q")?.trim(), question = askedIn(row), { botId } = host.chat(row.chatId)!;
    const chats = new Map<string, Chat | undefined>(), texts: Array<{ id: string; chatId: string; text: string }> = [];
    // Only what can be offered is ranked, since how rare a word is among the rest counts too.
    for (const { id, chatId, text, role, at } of host.texts()) {
      if (!at) break; // After the last message.
      if (role !== "user" || !question || at > question.createdAt) continue;
      if (!chats.has(chatId!)) chats.set(chatId!, host.chat(chatId!));
      if (chats.get(chatId!)?.botId === botId) texts.push({ id, chatId: chatId!, text });
    }
    texts.reverse();
    const read = deciding(question), opened = new Map<string, Pick<Chat, "messages" | "runs">>(), found: Placed[] = [];
    for (const { id, chatId } of words ? searchWords(words, texts, ({ text }) => text).map(({ item }) => item) : texts) {
      if (!opened.has(chatId)) {
        const { messages, runs } = chats.get(chatId)!;
        opened.set(chatId, { messages, runs });
      }
      const said = read(id, opened.get(chatId));
      if (said) found.push({ ...said, chatId });
      if (found.length === offered) break;
    }
    return c.json(found);
  });
  app.put("/api/cases/:id/checks", async (c) => {
    const { version, checks } = fields(await c.req.json()), { id } = open(c.req.param("id"));
    const { source, checks: before } = seen(id, version).data;
    host.transaction(() => {
      cases.revise(id, "expected", "user", now(), { source, checks: readChecks(checks, host, before) });
      if (cases.get(id)!.status === "confirmed" && !isVerified(id)) cases.setStatus(id, "candidate");
    });
    return c.json(show(id));
  });
  app.put("/api/cases/:id/source", async (c) => {
    const { version, messageId } = fields(await c.req.json()), row = open(c.req.param("id")), before = seen(row.id, version);
    if (typeof messageId !== "string" || !deciding(askedIn(row))(messageId, host.chat(host.chatOf(messageId) ?? "")))
      throw new MemoryError("invalid", "Choose a message of yours from before the answer.");
    // What a person wrote or verified stays.
    const checks = before.by === "user" ? before.data.checks : propose(row, messageId).checks;
    host.transaction(() => cases.revise(row.id, "expected", before.by, now(), { source: messageId, checks }));
    return c.json(show(row.id));
  });
  app.post("/api/cases/:id/review", async (c) => {
    const { version, decision } = fields(await c.req.json()), { id } = open(c.req.param("id"));
    if (!Object.hasOwn(decisions, decision)) throw new MemoryError("invalid", `Choose one of: ${Object.keys(decisions).join(", ")}.`);
    const { status, set } = decisions[decision];
    seen(id, version);
    if (set && !isVerified(id)) throw new MemoryError("conflict", "Verify at least one check that can be used first.");
    host.transaction(() => {
      cases.setStatus(id, status);
      if (set && cases.latest(id, "membership")?.data.set !== set) cases.revise(id, "membership", "user", now(), { set });
    });
    return c.json(show(id));
  });
  // Makes a second case of the same answer, for another problem with it, and gives it these reports.
  app.post("/api/cases/:id/split", async (c) => {
    const { reports } = fields(await c.req.json()), row = open(c.req.param("id")), own = flags.of(row.id).map(({ id }) => id);
    if (!Array.isArray(reports) || !reports.length || !reports.every((id) => own.includes(id))) throw new MemoryError("invalid", "Choose reports of this test case.");
    if (own.every((id) => reports.includes(id))) throw new MemoryError("invalid", "Leave at least one report in this test case. With one report, add a check for the other problem instead.");
    return c.json(show(host.transaction(() => {
      const { id } = cases.create(row.chatId, row.messageId, now());
      for (const report of reports) flags.putIn(id, report);
      return id;
    })), 201);
  });
  app.delete("/api/cases/:id", (c) => {
    if (!cases.get(c.req.param("id"))) throw new MemoryError("missing", "Test case not found.");
    erase([c.req.param("id")]);
    return c.json({ deleted: true });
  });
  return app;
}
