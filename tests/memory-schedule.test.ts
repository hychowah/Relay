import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ManagerInputs, ManagerResult } from "../server/evaluation/index.ts";
import { memoryTools, openMemory } from "../server/memory/index.ts";
import { type Model, NoReply, sayAgain } from "../tools/memory-eval/again.ts";
import { play, SimulatedClock } from "../tools/memory-eval/schedule.ts";

/** Says these messages, each with a reply and a check after it that take so long, and gives what happened when. */
async function said(events: Array<{ after: number; chatId: string; reply: number; check?: number }>) {
  const clock = new SimulatedClock(1000), log: string[] = [], checks: Array<Promise<unknown>> = [], names = "abcdef";
  const at = (what: string) => log.push(`${clock.now() - 1000} ${what}`);
  await clock.run((async () => {
    await play(clock, 1000, events.map((event, index) => ({ ...event, name: names[index] })), async ({ name, reply, check }, late) => {
      at(`${name}${late ? ` late by ${late}` : ""}`);
      await clock.after(reply);
      at(`${name} replied`);
      if (check) checks.push(clock.after(check).then(() => at(`${name} checked`)));
    });
    await Promise.all(checks);
  })());
  return log;
}

test("a message comes at its original time, also while the check after the one before it is still running", async () => {
  assert.deepEqual(await said([{ after: 0, chatId: "1", reply: 100, check: 6000 }, { after: 4000, chatId: "1", reply: 100 }]), ["0 a", "100 a replied", "4000 b", "4100 b replied", "6100 a checked"]);
});

test("a reply that runs past the next message of its chat delays that one and no other chat, and the one after it is at its time again", async () => {
  assert.deepEqual(await said([{ after: 0, chatId: "1", reply: 5000 }, { after: 1000, chatId: "1", reply: 10 }, { after: 2000, chatId: "2", reply: 10 }, { after: 9000, chatId: "1", reply: 10 }]),
    ["0 a", "2000 c", "2010 c replied", "5000 a replied", "5000 b late by 4000", "5010 b replied", "9000 d", "9010 d replied"]);
});

test("the time stands still during work outside, hours take none, and a wait can be given up", async () => {
  const clock = new SimulatedClock(0), stop = new AbortController(), began = performance.now();
  await clock.run((async () => {
    const waits = assert.rejects(clock.after(60_000, stop.signal), /no more/);
    await clock.hold(delay(30));
    assert.equal(clock.now(), 0);
    await clock.after(10);
    stop.abort(new Error("no more"));
    await waits;
    assert.equal(clock.now(), 10);
    await clock.after(10 * 3600_000);
  })());
  assert.ok(performance.now() - began < 5000);
  await assert.rejects(clock.run(new Promise(() => {})), /no clock shows/);
});

const at = "2026-12-01T09:00:00.000Z";
type Says = (turn: Parameters<Model["reply"]>[0], wait: (ms: number) => Promise<void>) => Promise<string>;
/** Says these messages, 4 s apart in one chat, to Relay's own memory, and then asks these questions. */
async function again(texts: string[], says: Says, asked: string[] = []): Promise<ManagerResult> {
  const messages = texts.map((text, index) => ({ id: `${index}`, role: "user" as const, text, createdAt: new Date(Date.parse(at) + index * 4000).toISOString() }));
  const inputs: ManagerInputs = {
    at, bots: [], effort: null, state: { projects: [{ id: "hand", name: "Hand", createdAt: at, page: { version: 0, text: "" } }], memories: [], forgotten: [], gaps: [] },
    chats: [{ id: "chat", botId: null, messages, runs: [] }], events: messages.map(({ id }, index) => ({ messageId: id, chatId: "chat", after: index * 4000, chosen: null, begins: 0 })),
    questions: [{ check: "last", text: texts.at(-1)!, projectId: null, messageId: messages.at(-1)!.id }, ...asked.map((text, index) => ({ check: `asked ${index}`, text, projectId: "hand", botId: null, after: 300_000 }))],
  };
  const clock = new SimulatedClock(Date.parse(at)), { memory: _, ...result } = await clock.run(sayAgain(inputs, { memoryTools, openMemory }, clock, { reply: async (turn) => ({ text: await says(turn, clock.after) }), complete: async () => ({ text: '{"memories":[]}' }) }));
  return result;
}
const save = (project: string, content: string, words: string) => ({ scope: "project", project, key: "housing", content, words });

test("a value counts as said by the message whose words it has, also when a later answer saves it", async () => {
  const { saves } = await again(["The housing is 20 mm.", "For the hand."], async ({ messageId, state, call }) => {
    state();
    if (messageId === "1") {
      call("project_use", { project: "Hand" });
      call("memory_save", save("Hand", "20 mm", "The housing is 20 mm."));
    }
    return "Noted.";
  });
  assert.deepEqual(saves, [{ value: { key: "housing", content: "20 mm", projectId: "hand", appliesTo: "" }, from: "0", after: 4000, until: null }]);
});

test("a value that a later message had forgotten was there only until then", async () => {
  const { saves, answers } = await again(["The hand's housing is 20 mm.", "Forget that.", "Which housing?"], async ({ messageId, state, call }, wait) => {
    const { workspace } = state() as { workspace: { memories: Array<{ id: string }> } };
    if (messageId === "0") {
      call("project_use", { project: "Hand" });
      call("memory_save", save("Hand", "20 mm", "housing is 20 mm"));
    }
    await wait(500);
    if (messageId === "1") call("memory_forget", { id: workspace.memories[0].id });
    return "Done.";
  });
  assert.deepEqual(saves.map(({ after, until }) => [after, until]), [[0, 4500]]);
  assert.deepEqual([answers[0].given, answers[0].readAt, answers[0].replyMs], [[], 8000, 500]);
});

test("what a question at the end saves is no part of the result and reaches no other question", async () => {
  const { saves, answers } = await again(["Hello."], async ({ messageId, text, state, call }) => {
    state();
    if (messageId.startsWith("question")) call("memory_save", save("Hand", "20 mm", text));
    state();
    return text;
  }, ["The housing is 20 mm.", "And the housing?"]);
  assert.deepEqual([saves, answers.map(({ given, text }) => [given.length, text])], [[], [[0, "Hello."], [1, "The housing is 20 mm."], [1, "And the housing?"]]]);
  assert.deepEqual(answers[2].given.map((value) => "content" in value && value.content), ["20 mm"]);
});

test("an answer that ran out of words fails alone, and what a replay has no tool for is told", async () => {
  const { answers, lacked } = await again(["Hello.", "Again."], async ({ messageId, state, call }) => {
    state();
    assert.deepEqual(call("app_discover", {}), { error: "This tool is not available now." });
    if (messageId === "1") throw new NoReply();
    return "Yes.";
  });
  assert.deepEqual([answers[0].text, lacked], ["", ["tools"]]);
});
