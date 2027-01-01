import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createWorkspace, type AgentHarness } from "../../server/app.ts";
import type { Inspection } from "../../server/harness.ts";
import { Store } from "../../server/store.ts";
import { addWrongAnswers } from "../../server/wrong-answers.ts";
import type { Bot, Conversation, Project, Run, SavedMemory, Snapshot } from "../../shared/types.ts";
import { inside } from "../fixtures/memory-inside.ts";

function setup(t: TestContext) {
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  workspace.app.route("/", store.memory.routes());
  addWrongAnswers(workspace.app, store);
  let sessions = 0;
  const checks: string[] = [];
  const states = new Map<string, Inspection>(), reply = { text: "" };
  workspace.setHarness({
    async createSession() { states.set(`session-${++sessions}`, { messages: [], status: "running" }); return `session-${sessions}`; },
    async deleteSession() {},
    async prompt() {},
    async inspect(sessionId) { return states.get(sessionId)!; },
    async interrupt() {},
    async complete(prompt) { checks.push(prompt); return checks.length === 1 ? reply.text : ""; },
  } satisfies AgentHarness);
  t.after(async () => { await workspace.close(); store.close(); });
  const call = (path: string, method = "GET", body?: unknown) => workspace.app.request(path, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = async <T>(path: string, method?: string, body?: unknown) => await (await call(path, method, body)).json() as T;
  return {
    store, workspace, call, json, checks, reply,
    project: (name: string) => json<Project>("/api/projects", "POST", { name }),
    chat: (projectId?: string, botId?: string) => json<Conversation>("/api/conversations", "POST", { projectId, botId }),
    /** Sends a message whose reply stays running, and gives what the agent then sees and can call. */
    async say(id: string, text: string) {
      assert.equal((await call(`/api/conversations/${id}/messages`, "POST", { text, deviceId: "desktop", tabId: "chat" })).status, 202);
      const session = store.sessionId(id)!, run = store.activeRun(id)!;
      return {
        run, context: () => workspace.agentContext(session)!,
        tool: (name: string, input: object) => workspace.toolHandler(session, name, input) as Promise<SavedMemory & { error?: string; suggestionId?: string; waitingId?: string; waitingText?: string; page?: string; memories?: Array<{ content: string }> }>,
        end: () => store.finishRun(run.id, "completed"),
      };
    },
  };
}

test("two projects hold different values for one decision, and each conversation sees only its own", async (t) => {
  const { chat, call, json, project, say, store } = setup(t);
  const [a, b] = [await project("Arm"), await project("Hand")];
  const bot = await json<Bot>("/api/bots", "POST", { name: "Reader", objective: "Read", appIds: [] });
  const decide = async (projectId: string, text: string, botId?: string) => {
    const { id } = await chat(projectId, botId), turn = await say(id, text);
    const saved = await turn.tool("memory_save", { scope: "project", key: "housing", content: text, words: text });
    turn.end();
    return { id, saved };
  };
  const arm = await decide(a.id, "Use 18 mm for the housing");
  const hand = await decide(b.id, "Use 30 mm for the housing");
  const general = await chat();
  (await say(general.id, "The housing catalogue came")).end();

  const look = async (id: string) => {
    const turn = await say(id, "What about the housing?");
    const found = await turn.tool("history_search", { query: "housing" }) as unknown as Array<{ conversationId: string }>;
    const result = {
      given: turn.context().memories.map((memory) => [memory.scope, memory.content]),
      searched: (await turn.tool("memory_search", { query: "housing" }) as unknown as SavedMemory[]).map((memory) => memory.content),
      chats: [...new Set(found.map((match) => match.conversationId))].sort(),
      read: await turn.tool("history_read", { conversationId: arm.id }).then((page) => page.error ?? "allowed"),
      forget: await turn.tool("memory_forget", { id: hand.saved.id }).then((result) => result.error ?? "allowed"),
    };
    turn.end();
    return result;
  };
  const refused = "Memory is outside this conversation's scope.", unread = "Conversation is outside this scope";
  const sibling = await chat(a.id);
  assert.deepEqual(await look(sibling.id), { given: [["project", "Use 18 mm for the housing"]], searched: ["Use 18 mm for the housing"],
    chats: [arm.id, general.id, sibling.id].sort(), read: "allowed", forget: refused });
  assert.deepEqual(await look(general.id), { given: [], searched: [], chats: [general.id], read: unread, forget: refused });
  const withBot = await chat(a.id, bot.id);
  assert.deepEqual((await look(withBot.id)).given, [["project", "Use 18 mm for the housing"]], "A project spans bots");
  const handSibling = await chat(b.id), other = await look(handSibling.id);
  assert.deepEqual([other.given, other.read, other.forget], [[["project", "Use 30 mm for the housing"]], unread, "allowed"]);

  const turn = await say(general.id, "Use 40 mm for the housing");
  assert.deepEqual([turn.context().project, turn.context().otherProjects.map((other) => other.name)], [null, ["Arm", "Hand"]], "The agent may pick one by name");
  assert.match((await turn.tool("memory_save", { scope: "project", key: "housing", content: "40 mm", words: "Use 40 mm" })).error!, /own bot or this message's project/);
  assert.equal((await call(`/api/conversations/${general.id}/project`, "PUT", { projectId: a.id })).status, 409, "A reply is running");
  turn.end();
  assert.deepEqual((await json<SavedMemory[]>(`/api/memories?projectId=${a.id}`)).map((memory) => memory.content), ["Use 18 mm for the housing"]);
  assert.deepEqual([inside(store).memory.list(), inside(store).memory.list(bot.id)], [[], []]);
});

test("a decision is saved in the project it was said in, though the conversation moves before the check ends", async (t) => {
  const { call, chat, json, project, say, store } = setup(t);
  const [a, b] = [await project("Arm"), await project("Hand")];
  const { id } = await chat(a.id), text = "Use 18 mm for the housing";
  const { run, end } = await say(id, text);
  end();
  await inside(store).agent.afterReply(run.id, async (prompt) => {
    assert.match(prompt, /Project: Arm\. .*\nThe user's other projects: Hand\./);
    assert.equal((await json<Conversation>(`/api/conversations/${id}/project`, "PUT", { projectId: b.id })).projectName, "Hand");
    return JSON.stringify({ memories: [{ scope: "project", key: "housing", content: "18 mm", words: text }] });
  }, new AbortController().signal);
  const [saved] = inside(store).memory.list(a.id);
  assert.deepEqual([saved.content, inside(store).memory.list(b.id)], ["18 mm", []]);
  const { tools, memoryIds, memoryVersions } = await json<Snapshot>(`/api/conversations/${id}`);
  assert.equal((tools[0].output as { projectName: string }).projectName, "Arm");
  assert.deepEqual([memoryIds, memoryVersions], [[saved.id], { [saved.versionId]: "stands" }], "The chat still offers Undo");
  assert.equal((await call(`/api/conversations/${id}/project`, "PUT", { projectId: null })).status, 200);
  assert.deepEqual((await say(id, "And the housing?")).context().memories.map((memory) => memory.id), [saved.id], "Left to Relay, the chat goes on in its last message's project");
});

test("a forward stays in its project and hands nothing to another", async (t) => {
  const { chat, call, json, project, say } = setup(t);
  const [a, b] = [await project("Arm"), await project("Hand")];
  const bot = await json<Bot>("/api/bots", "POST", { name: "Reader", objective: "Read", appIds: [] });
  const source = await chat(a.id);
  (await say(source.id, "The housing is 18 mm")).end();
  const target = await json<Conversation>(`/api/conversations/${source.id}/forward`, "POST", { botId: bot.id });
  assert.equal(target.projectId, a.id);
  const read = async () => {
    const turn = await say(target.id, "Continue"), page = await turn.tool("history_read", { conversationId: source.id });
    turn.end();
    return [turn.run && page.error, (await json<Snapshot>(`/api/conversations/${target.id}`)).forwards.length];
  };
  assert.deepEqual(await read(), [undefined, 1]);
  await call(`/api/conversations/${target.id}/project`, "PUT", { projectId: b.id });
  assert.deepEqual(await read(), ["Conversation is outside this scope", 0]);

  // Where Relay chose, each message is handed over in its own project.
  const mixed = await chat(), handover = async (id: string) => (await say(id, "Go on")).context().forwardedConversations.map((item) => [item.title, item.handoff, item.excerpts.map((excerpt) => excerpt.text)]);
  for (const [name, text] of [["Hand", "The palm is rubber"], ["Arm", "The motor is a 5010"]]) {
    const turn = await say(mixed.id, text);
    await turn.tool("project_use", { project: name });
    turn.end();
  }
  const next = await json<Conversation>(`/api/conversations/${mixed.id}/forward`, "POST", { botId: bot.id, note: "Check the motor" });
  const back = await say(mixed.id, "And the palm?");
  await back.tool("project_use", { project: "Hand" });
  back.end();
  assert.deepEqual(await handover(next.id), [[undefined, "Check the motor", ["The motor is a 5010"]]], "It starts in the last one's project, without the title, which is from the first");
});

test("the user owns the page: the agent suggests against the page as it stands, and forgetting leaves no copy in Relay's records", async (t) => {
  const { chat, call, json, project, say, store } = setup(t);
  const { id: projectId } = await project("Arm"), { id } = await chat(projectId);
  const save = (version: number, text: string) => call(`/api/projects/${projectId}/page`, "PUT", { version, text });
  const now = async () => (await json<Project[]>("/api/projects"))[0];
  const turn = await say(id, "Use 18 mm for the housing");
  const suggest = (version: number, text: string, replaces?: string) => turn.tool("project_page_suggest", { version, text, replaces });
  assert.match((await suggest(0, "Goal: a light arm")).error!, /user writes the first version/);
  assert.equal((await save(0, "x".repeat(4001))).status, 400);
  assert.equal((await json<Project>(`/api/projects/${projectId}`, "POST", { name: "Light arm" })).name, "Light arm");
  assert.equal((await save(0, "Goal: a light arm")).status, 200);
  assert.deepEqual(turn.context().project, { name: "Light arm", chosenBy: "user", page: { version: 1, text: "Goal: a light arm" } });
  assert.equal(store.memory.record(turn.run.id).reads.at(-1)!.page!.version, 1);
  assert.match((await suggest(0, "Housing: 18 mm")).error!, /has changed/);

  const first = await suggest(1, "Goal: a light arm\nHousing: 18 mm");
  assert.deepEqual(turn.context().project, { name: "Light arm", chosenBy: "user", page: { version: 1, text: "Goal: a light arm" } }, "A draft is no decision");
  const refused = await suggest(1, "Goal: a light arm\nMotor: open");
  assert.deepEqual([refused.suggestionId, refused.waitingId, refused.waitingText],
    [undefined, first.suggestionId, "Goal: a light arm\nHousing: 18 mm"], "A second one builds on the first");
  const second = await suggest(1, "Goal: a light arm\nHousing: 18 mm\nMotor: open", refused.waitingId);
  const decide = (id: string, method = "POST") => call(`/api/projects/${projectId}/suggestion/${id}`, method, method === "POST" ? {} : undefined);
  await decide(first.suggestionId!, "DELETE");
  const { page, suggestion } = await now();
  assert.deepEqual((await json<Snapshot>(`/api/conversations/${id}`)).openSuggestions, [second.suggestionId]);
  assert.deepEqual([page.version, suggestion!.id], [1, second.suggestionId], "Dismissing an old one leaves the new one");
  assert.deepEqual([(await decide(first.suggestionId!)).status, (await decide(second.suggestionId!)).status], [409, 200], "Only what the user saw");
  assert.equal((await save(1, "Written on another device")).status, 409);
  const page2 = { version: 2, text: suggestion!.text };
  assert.deepEqual([(await now()).page, (await now()).suggestion], [page2, null]);

  const saved = await turn.tool("memory_save", { scope: "project", key: "housing", content: "18 mm", words: "Use 18 mm" });
  const shared = await json<SavedMemory>("/api/memories", "POST", { key: "supplier", content: "Acme" });
  for (const [memory, left] of [[shared, undefined], [saved, "Goal: a light arm\nMotor: open"]] as const) {
    const { suggestionId } = await suggest(2, "Goal: a light arm\nHousing: 18 mm from Acme");
    await call(`/api/memories/${memory.id}`, "DELETE");
    assert.deepEqual([(await decide(suggestionId!)).status, (await now()).page], [409, page2], "The page is the user's");
    assert.equal((await now()).suggestion?.text, left, "Relay suggests it without the line that says the value");
  }
  assert.equal(inside(store).projects.pageAt(projectId, 1), undefined, "An earlier version may hold it too");

  // The line stays pointed out, and in no copy of the page, until the user takes it out or keeps it.
  const byAgent = async () => (await suggest(2, "Goal: a light arm", (await now()).suggestion!.id)).suggestionId!;
  await decide(await byAgent(), "DELETE");
  assert.equal((await now()).suggestion!.text, "Goal: a light arm\nMotor: open", "Dismissing the agent's own is not Keep");
  await byAgent();
  const add = (key: string, content: string) => json<SavedMemory>("/api/memories", "POST", { key, content });
  await call(`/api/memories/${(await add("motor", "Open")).id}`, "DELETE");
  assert.equal((await now()).suggestion!.text, "Goal: a light arm", "A second forget keeps what the first takes out");
  await save(2, `${page2.text}\nWeight: open`);
  assert.equal((await now()).suggestion!.text, "Goal: a light arm\nWeight: open");
  assert.equal((await decide((await now()).suggestion!.id)).status, 200);
  assert.deepEqual([(await now()).page, inside(store).projects.pageAt(projectId, 3)], [{ version: 4, text: "Goal: a light arm\nWeight: open" }, undefined]);
  await call(`/api/memories/versions/${(await add("weight", "Open")).versionId}`, "DELETE");
  assert.equal((await now()).suggestion, null, "Undoing a save says nothing against the page");
  assert.doesNotMatch(JSON.stringify((await json<Snapshot>(`/api/conversations/${id}`)).tools), /18 mm/);
  assert.deepEqual(turn.context().forgottenKeys, ["housing", "motor", "supplier", "weight"]);

  const said = await turn.tool("memory_save", { scope: "project", key: "housing", content: "18 mm, wall 3 mm", words: "Use 18 mm" });
  await save(4, "Housing: 20 mm, wall 3 mm");
  inside(store).memory.save({ projectId, key: "housing" }, { content: "20 mm, wall 3 mm", origin: "stated", statedAt: "2999-01-01T00:00:00.000Z" });
  await turn.tool("memory_forget", { id: said.id });
  assert.equal((await now()).suggestion, null, "The line says what still stands");
  await call(`/api/memories/${(await add("housing", "20 mm")).id}`, "DELETE");
  await decide((await now()).suggestion!.id, "DELETE");
  assert.equal((await now()).suggestion, null, "Dismissing Relay's own is Keep");
});

test("the agent puts each message in a project, and only that project's chats find it", async (t) => {
  const { chat, call, project, say, store } = setup(t);
  const [arm, hand] = [await project("Robot arm"), await project("Robot hand")];
  inside(store).projects.savePage(hand.id, 0, "# Goal\nA hand that lifts 2 kg\nHousing: 18 mm");
  const { id } = await chat();
  const first = await say(id, "Use 18 mm for the hand housing");
  assert.deepEqual([first.context().project, first.context().otherProjects],
    [null, [{ name: "Robot arm", about: "" }, { name: "Robot hand", about: "A hand that lifts 2 kg" }]]);
  assert.match((await first.tool("project_use", { project: "Leg" })).error!, /The projects: Robot arm, Robot hand/);
  assert.deepEqual(await first.tool("project_use", { project: "robot hand" }), { project: "Robot hand" });
  assert.deepEqual([first.context().project?.name, first.context().project?.chosenBy], ["Robot hand", "relay"]);
  const save = { scope: "project", key: "housing", content: "18 mm", words: "Use 18 mm" };
  assert.match((await first.tool("memory_save", save)).error!, /in the project Robot hand/, "A save says which project it is for");
  assert.match((await first.tool("memory_save", { ...save, project: "Robot arm" })).error!, /call project_use with that one/);
  assert.equal((await first.tool("memory_save", { ...save, project: "Robot hand" })).projectId, hand.id);
  assert.match((await first.tool("project_use", { project: "Robot arm" })).error!, /already settled/, "One project for a message");
  store.message(id, { id: "answer", role: "assistant", text: "Housing noted", createdAt: new Date().toISOString() });
  first.end();

  const second = await say(id, "And the arm housing?");
  assert.deepEqual([second.context().project?.name, second.run.projectBy], ["Robot hand", "carried"], "It starts where the last message was");
  await second.tool("project_use", { project: "Robot arm" });
  assert.deepEqual(second.context().memories, []);
  assert.match((await second.tool("project_use", { project: "Robot hand" })).error!, /already settled/, "Nor can it look into one after another");
  second.end();

  const finds = async (projectId?: string) => {
    const turn = await say((await chat(projectId)).id, "Look it up");
    const found = await turn.tool("history_search", { query: "housing" }) as unknown as Array<{ conversationTitle?: string }>;
    const page = await turn.tool("history_read", { conversationId: id }) as unknown as { conversation?: { title?: string }; messages?: Array<{ text: string }> };
    turn.end();
    assert.equal(found[0]?.conversationTitle, page.conversation?.title);
    return [found.length, page.messages?.map((message) => message.text), page.conversation?.title];
  };
  assert.deepEqual(await finds(hand.id), [2, ["Use 18 mm for the hand housing", "Housing noted"], "Use 18 mm for the hand housing"]);
  assert.deepEqual(await finds(arm.id), [1, ["And the arm housing?"], undefined], "Nor the title, which is the hand's message");
  assert.deepEqual(await finds(), [0, undefined, undefined], "A message in no project finds neither");

  await call(`/api/conversations/${id}/project`, "PUT", { projectId: arm.id });
  assert.equal((await finds(arm.id))[0], 3, "The user's choice for the chat covers all of it");
  const chosen = await say(id, "Now the hand");
  assert.match((await chosen.tool("project_use", { project: "Robot hand" })).error!, /The user chose Robot arm/);
});

test("another project is read only when the user names it, and nothing of it is kept with the chat", async (t) => {
  const { chat, project, say, store, json } = setup(t);
  const [hand, arm] = [await project("Robot hand"), await project("Robot arm")];
  inside(store).projects.savePage(arm.id, 0, "Housing: 30 mm");
  const value = inside(store).memory.save({ projectId: arm.id, key: "housing" }, { content: "30 mm", origin: "stated", statedAt: "2026-12-01T00:00:00.000Z" });
  inside(store).memory.save({ key: "answers" }, { content: "Short", origin: "stated", statedAt: "2026-12-01T00:00:00.000Z" });
  const { id } = await chat(hand.id);
  const vague = await say(id, "Compare it with the other robot project");
  assert.deepEqual(vague.context().otherProjects, [{ name: "Robot arm" }], "Nothing of its page, as there is nothing to choose");
  assert.match((await vague.tool("project_read", { project: "Robot arm" })).error!, /does not name Robot arm/);
  vague.end();
  const named = await say(id, "Compare it with the arm.");
  const read = await named.tool("project_read", { project: "Robot arm" });
  assert.deepEqual([read.page, read.memories!.map((memory) => memory.content)], ["Housing: 30 mm", ["30 mm"]]);
  assert.match((await named.tool("memory_save", { scope: "project", project: "Robot arm", key: "housing", content: "18 mm", words: "arm" })).error!, /in the project Robot hand/);
  named.end();
  const { tools } = await json<Snapshot>(`/api/conversations/${id}`);
  assert.deepEqual(tools.at(-2)!.output, { project: "Robot arm", memoriesLeftOut: 0 });
  const recorded = store.memory.record(named.run.id).reads.at(-1)!;
  assert.deepEqual([recorded.path, recorded.page!.project, recorded.memories.map((memory) => memory.versionId)], ["project_read", "Robot arm", [value.versionId]], "What it returned, without the shared one");
  inside(store).memory.forget(value.id);
  assert.doesNotMatch(JSON.stringify([(await json<Snapshot>(`/api/conversations/${id}`)).tools, store.memory.record(named.run.id).reads.map(({ memories }) => memories)]), /30 mm/);
});

test("once the user says which project they meant, the decision before it is saved there", async (t) => {
  const { chat, call, project, say, store, json } = setup(t);
  const [hand] = [await project("Robot hand"), await project("Robot arm")];
  const { id } = await chat(), text = "Use 18 mm for the housing";
  const asked = await say(id, text);
  asked.end();
  const answered = await say(id, "The hand");
  const save = { scope: "project", project: "Robot hand", key: "housing", content: "18 mm", words: text };
  assert.match((await answered.tool("memory_save", save)).error!, /this message's project/);
  await answered.tool("project_use", { project: "Robot hand" });
  assert.equal((await answered.tool("memory_save", save)).sourceMessageId, asked.run.messageId);
  answered.end();
  assert.deepEqual((await json<Snapshot>(`/api/conversations/${id}`)).runs.map((run) => run.projectName), ["Robot hand", "Robot hand"]);
  const later = await say(id, "Go on");
  assert.match((await later.tool("memory_save", { ...save, key: "again" })).error!, /words must be copied/, "Only from the message just before");
  assert.equal(inside(store).memory.list(hand.id).length, 1);
  later.end();

  // The chat is in the hand by now, and the agent asks all the same.
  for (const [project, text] of [["Robot arm", "Use 4 mm for the wall"], ["Robot arm", "Use 5 screws for the lid"]]) {
    const unsure = await say(id, text);
    store.message(id, { id: `asks ${text}`, role: "assistant", text: "For the hand, with its 5010 motor, or the arm?", createdAt: new Date().toISOString() });
    unsure.end();
    const answer = await say(id, "The arm");
    if (answer.context().project?.name !== project) await answer.tool("project_use", { project });
    assert.equal((await answer.tool("memory_save", { scope: "project", project, key: text, content: text, words: text })).sourceMessageId, unsure.run.messageId);
    assert.equal((await answer.tool("memory_save", { scope: "project", project, key: `${text} too`, content: text, words: text })).projectId, inside(store).projects.list()[1].id, "One message can hold two decisions");
    assert.match((await answer.tool("project_use", { project: "Robot hand" })).error!, /already settled/);
    answer.end();
    assert.deepEqual((await json<Snapshot>(`/api/conversations/${id}`)).runs.slice(-2).map((run) => [run.projectName, run.projectBy]), [[project, "agent"], [project, "agent"]]);
  }
  const other = await say((await chat(inside(store).projects.list()[1].id)).id, "Which motor?");
  assert.deepEqual((await other.tool("history_search", { query: "5010 wall lid" }) as unknown as Array<{ messageId: string; snippet: string }>).map((match) => match.snippet).filter((text) => /wall|5010/.test(text)),
    ["For the hand, with its 5010 motor, or the arm?", "Use 4 mm for the wall"], "Only the reply written in the arm came along");
  inside(store).projects.savePage(inside(store).projects.list()[1].id, 0, "Goal: an arm");
  const out = await say(id, "Use 6 mm for the base");
  await out.tool("project_page_suggest", { version: 1, text: "Goal: an arm\nBase: 6 mm" });
  assert.match((await out.tool("project_use", { project: "Robot hand" })).error!, /already settled/, "Nor after a page suggestion");
  out.end();
  while ((await call(`/api/runs/${out.run.id}/project`, "PUT", { projectId: null })).status === 409) await new Promise((resolve) => setTimeout(resolve, 20));
  const after = await say(id, "Compare the arm");
  await after.tool("project_use", { project: "Robot arm" });
  assert.match((await after.tool("memory_save", { ...save, project: "Robot arm", words: "Use 6 mm" })).error!, /words must be copied/, "Not from one that the user put in no project");
});

test("Wrong project takes along the decision that the answer was for, and brings back nothing forgotten", async (t) => {
  const { chat, call, project, say, store, json, checks, reply } = setup(t);
  const [hand, arm, leg] = [await project("Hand"), await project("Arm"), await project("Leg")];
  const decide = async (id: string, words: string) => {
    const asked = await say(id, words);
    asked.end();
    const answered = await say(id, "The hand");
    await answered.tool("project_use", { project: "Hand" });
    const saved = await answered.tool("memory_save", { scope: "project", project: "Hand", key: "housing", content: words, words });
    answered.end();
    return { asked: asked.run, answered: answered.run, saved };
  };
  const correct = async (run: Run, projectId: string | null) => {
    while ((await call(`/api/runs/${run.id}/project`, "PUT", { projectId })).status === 409) await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const { id } = await chat(), first = await decide(id, "Use 18 mm for the housing");
  const projects = async () => (await json<Snapshot>(`/api/conversations/${id}`)).runs.map((run) => run.projectName);
  for (const [to, name] of [[leg.id, "Leg"], [arm.id, "Arm"]]) {
    await correct(first.answered, to);
    assert.deepEqual([await projects(), inside(store).memory.list(hand.id).length, inside(store).memory.list(to).length], [[name, name], 0, 1]);
  }
  checks.length = 0;
  await correct(first.answered, null);
  await correct(first.answered, leg.id);
  assert.deepEqual([await projects(), inside(store).memory.list(arm.id).length], [["Leg", "Leg"], 0]);
  assert.ok(checks.some((prompt) => prompt.includes("<user_message>\nUse 18 mm")), "Taken back, it is checked again where it was said");

  const second = await decide((await chat()).id, "Use 20 mm for the housing");
  inside(store).memory.forget(second.saved.id);
  checks.length = 0;
  await correct(second.asked, arm.id);
  assert.deepEqual([checks.length, inside(store).memory.list(arm.id)], [0, []]);

  // Taken back and checked again, the value is saved from the asked message, and still goes where the answer goes.
  for (const { again, to, forget } of [{ again: hand, to: null }, { again: leg, to: arm }, { again: leg, to: arm, forget: true }]) {
    const { answered } = await decide((await chat()).id, "Use 22 mm for the housing");
    await correct(answered, null);
    reply.text = JSON.stringify({ memories: [{ scope: "project", project: again.name, key: "housing", content: "22 mm", words: "Use 22 mm" }] });
    checks.length = 0;
    await correct(answered, again.id);
    while (checks.length < 2 || !inside(store).memory.list(again.id).length) await new Promise((resolve) => setTimeout(resolve, 20));
    if (forget) inside(store).memory.forget(inside(store).memory.list(again.id)[0].id);
    await correct(answered, to && to.id);
    assert.deepEqual([checks.length, [hand, arm, leg].flatMap(({ id, name }) => inside(store).memory.list(id).map((memory) => `${name}: ${memory.content}`))],
      [2, to && !forget ? ["Arm: 22 mm"] : []]);
    for (const memory of inside(store).memory.list(arm.id)) inside(store).memory.forget(memory.id);
  }
});

test("saying that an earlier message was for another project moves it with what it saved", async (t) => {
  const { chat, project, say, store, call, json } = setup(t);
  const [hand, arm] = [await project("Robot hand"), await project("Robot arm"), await project("Bike stand")];
  inside(store).projects.savePage(arm.id, 0, "Goal: an arm");
  const { id } = await chat(), text = "The robot's cover gets M4 screws and its cable is 2 m";
  const save = (name: string, key: string, words: string) => ({ scope: "project", project: name, key, content: words, words });
  type Moved = { error?: string; moved?: boolean };
  const move = async (reply: Awaited<ReturnType<typeof say>>, name: string, earlier: string) =>
    await reply.tool("project_use", { project: name, earlier }) as unknown as Moved;
  const keys = () => [hand, arm].map(({ id }) => inside(store).memory.list(id).map((memory) => memory.key).sort());
  const wrong = await say(id, text);
  await wrong.tool("project_use", { project: "Robot arm" });
  await wrong.tool("memory_save", save("Robot arm", "cover", "M4 screws"));
  wrong.end();
  const vague = await say(id, "No, the M4 screws are for the other robot");
  assert.match((await move(vague, "Robot hand", "gets M4 screws")).error!, /does not name Robot hand/, "Only on the user's word");
  vague.end();

  const said = await say(id, "That was for the hand");
  assert.match((await move(said, "Robot hand", "M5 screws")).error!, /copied exactly/);
  assert.match((await move(said, "Robot hand", "M4 screws")).error!, /More than one message/, "Not the complaint in place of the decision");
  assert.match((await move(said, "", "gets M4 screws")).error!, /No project/);
  const moved = await move(said, "Robot hand", "cover gets M4 screws");
  assert.deepEqual([moved.moved, keys()], [true, [["cover"], []]]);
  assert.equal((await said.tool("memory_save", save("Robot hand", "cable", "its cable is 2 m"))).sourceMessageId, wrong.run.messageId, "What it had not saved can be saved now");
  assert.match((await move(said, "Robot hand", "cover gets M4 screws")).error!, /nothing was moved/);
  assert.deepEqual(said.context().movedByUser, [{ message: text, project: "Robot hand" }]);
  said.end();
  assert.deepEqual((await json<Snapshot>(`/api/conversations/${id}`)).runs.map((run) => [run.projectName, run.projectBy, run.projectFirst?.id]),
    [["Robot hand", "user", arm.id], ["Robot arm", "carried", undefined], ["Robot hand", "carried", undefined]]);

  const asked = await say(id, "Use 6 mm for the base");
  asked.end();
  const both = await say(id, "The arm gets 24 V, and the 6 mm was for the arm too");
  await both.tool("project_use", { project: "Robot arm" });
  await both.tool("memory_save", save("Robot arm", "base", "Use 6 mm"));
  await both.tool("project_page_suggest", { version: 1, text: "Goal: an arm\nBase: 6 mm" });
  both.end();
  const split = await say(id, "The arm gets 24 V, and the 6 mm was for the hand");
  await split.tool("memory_save", save("Robot arm", "supply", "24 V"));
  await move(split, "Robot hand", "Use 6 mm for the base");
  assert.deepEqual(keys(), [["base", "cable", "cover"], ["supply"]]);
  assert.ok(!inside(store).projects.get(arm.id)!.suggestion, "The page suggestion of the answer that saved it goes too");
  await split.tool("memory_save", save("Robot hand", "base size", "6 mm for the base"));
  assert.deepEqual(keys(), [["base", "base size", "cable", "cover"], ["supply"]], "Saved where the moved message is, though this one stays in the arm");
  assert.equal(store.run(split.run.id)!.projectId, arm.id);
  assert.match((await split.tool("project_use", { project: "Bike stand" })).error!, /already settled/, "Moving gives no second pick");
  split.end();

  const compared = await say(id, "Compare the base with the arm and that page");
  store.startTool(compared.run.id, "app_read", {});
  assert.match((await move(compared, "Robot arm", "6 mm for the base")).error!, /before any app call/, "What a page says moves nothing");
  compared.end();

  await call(`/api/memories/${inside(store).memory.list(hand.id).find((memory) => memory.key === "cable")!.id}`, "DELETE");
  const back = await say(id, "The cover was for the arm after all");
  await move(back, "Robot arm", text);
  assert.match((await back.tool("memory_save", save("Robot arm", "cable", "its cable is 2 m"))).error!, /forgotten/, "A forgotten value does not come back with the move");
  assert.deepEqual(keys(), [["base", "base size"], ["cover", "supply"]]);
  back.end();

  const twice = [await say(id, "The lid is 3 mm")];
  await twice[0]!.tool("memory_save", save("Robot arm", "lid", "3 mm"));
  twice[0]!.end();
  twice.push(await say(id, "The lid is 3 mm"));
  twice[1]!.end();
  await call(`/api/memories/${inside(store).memory.list(arm.id).find((memory) => memory.key === "lid")!.id}`, "DELETE");
  const last = await say(id, "The lid was for the hand");
  await move(last, "Robot hand", "The lid is 3 mm");
  assert.deepEqual(twice.map(({ run }) => store.run(run.id)!).map((run) => [run.projectId, run.projectBy]), [[hand.id, "user"], [hand.id, "user"]], "Sent twice, moved as one, though nobody had settled the second");
  assert.match((await last.tool("memory_save", save("Robot hand", "lid", "lid is 3 mm"))).error!, /forgotten/);
});

test("a check that ends after the next answer saved the decision elsewhere does not save it again", async (t) => {
  const { chat, project, say, store } = setup(t);
  const [hand, arm] = [await project("Hand"), await project("Arm")];
  const { id } = await chat(), words = "Use 4 mm for the wall";
  const start = await say(id, "How is the hand?");
  await start.tool("project_use", { project: "Hand" });
  start.end();
  const asked = await say(id, words);
  asked.end();
  await inside(store).agent.afterReply(asked.run.id, async () => {
    const answered = await say(id, "That was for the arm");
    await answered.tool("project_use", { project: "Arm" });
    await answered.tool("memory_save", { scope: "project", project: "Arm", key: "wall", content: words, words });
    return JSON.stringify({ memories: [{ scope: "project", project: "Hand", key: "wall", content: words, words }, { scope: "shared", key: "units", content: "Uses mm", words }] });
  }, new AbortController().signal);
  assert.deepEqual([inside(store).memory.list(hand.id).length, inside(store).memory.list(arm.id).length, store.run(asked.run.id)!.projectId], [0, 1, arm.id]);
  assert.deepEqual(inside(store).memory.list(null).map((memory) => memory.key), ["units"], "What belongs to no project is saved all the same");
  assert.partialDeepStrictEqual(store.run(asked.run.id)!.memoryChecks, [{ outcome: "saved", refused: ["The message was put in another project during the check."] }]);
});

test("Wrong project moves what the message saved, or checks it again, and the review shows both choices", async (t) => {
  const { chat, call, project, say, store, json, checks, reply } = setup(t);
  const [hand, arm] = [await project("Hand"), await project("Arm")];
  const before = inside(store).memory.save({ projectId: hand.id, key: "housing" }, { content: "18 mm", origin: "stated", statedAt: "2026-12-01T00:00:00.000Z" });
  const { id } = await chat(), text = "Use 30 mm for the housing";
  const correct = (run: Run, projectId: string | null) => call(`/api/runs/${run.id}/project`, "PUT", { projectId });
  inside(store).projects.savePage(hand.id, 0, "Goal: a hand");
  const turn = await say(id, text);
  await turn.tool("project_use", { project: "Hand" });
  const saved = await turn.tool("memory_save", { scope: "project", project: "Hand", key: "housing", content: "30 mm", words: text });
  await turn.tool("memory_search", { query: "housing" });
  await turn.tool("project_page_suggest", { version: 1, text: "Goal: a hand\nHousing: 30 mm" });
  assert.equal((await correct(turn.run, arm.id)).status, 409, "The reply is running");
  store.message(id, { id: "answer", role: "assistant", text: "Noted", createdAt: new Date().toISOString() });
  turn.end();
  while ((await correct(turn.run, arm.id)).status === 409) await new Promise((resolve) => setTimeout(resolve, 20));
  const values = (projectId: string) => inside(store).memory.list(projectId).map(({ content, earlier }) => [content, earlier.length]);
  assert.deepEqual([values(hand.id), values(arm.id)], [[["18 mm", 0]], [["30 mm", 0]]]);
  const [moved] = inside(store).memory.list(arm.id), chatNow = await json<Snapshot>(`/api/conversations/${id}`);
  assert.deepEqual([moved.words, moved.statedAt], [text, saved.statedAt]);
  assert.deepEqual([(chatNow.tools[1].output as SavedMemory & { projectName: string }).projectName, chatNow.memoryVersions], ["Arm", { [moved.versionId]: "stands" }]);
  assert.deepEqual([chatNow.runs[0].projectName, chatNow.runs[0].projectBy, checks.length], ["Arm", "user", 0]);
  const next = await say(id, "Next");
  assert.deepEqual([next.run.projectId, next.context().movedByUser], [arm.id, [{ message: text, project: "Arm" }]], "The next message starts there");
  const [review] = await json<Array<{ project: unknown; note: string; answer: string }>>("/api/wrong-answers");
  assert.deepEqual([review.project, review.note, review.answer],
    [{ name: "Arm", by: "user", first: { name: "Hand", by: "agent" } }, "Wrong project", "Noted"]);
  assert.deepEqual([inside(store).memory.get(before.id)!.content, inside(store).projects.get(hand.id)!.suggestion], ["18 mm", null]);
  inside(store).memory.forget(moved.id);
  assert.doesNotMatch(JSON.stringify((await json<Snapshot>(`/api/conversations/${id}`)).tools), /30 mm/, "Forgotten there, it is in no record from here");
  await correct(turn.run, hand.id);
  assert.deepEqual([values(arm.id), values(hand.id), checks.length], [[], [["18 mm", 0]], 0], "What was forgotten is not saved again");

  const other = await chat(), missed = await say(other.id, "Use 5 screws for the lid");
  store.message(other.id, { id: "asks", role: "assistant", text: "Which project is the lid for?", createdAt: new Date().toISOString() });
  missed.end();
  let seen = "";
  await inside(store).agent.afterReply(missed.run.id,
    async (prompt) => { seen = prompt; return ""; }, new AbortController().signal);
  assert.match(seen, /<assistant_reply>\nWhich project is the lid for\?/, "The check sees what the agent asked");
  reply.text = JSON.stringify({ memories: [{ scope: "project", project: "Hand", key: "lid screws", content: "5 screws", words: "Use 5 screws" }] });
  checks.length = 0;
  while ((await correct(missed.run, hand.id)).status === 409) await new Promise((resolve) => setTimeout(resolve, 20));
  while ((await correct(missed.run, null)).status === 409) await new Promise((resolve) => setTimeout(resolve, 20));
  const { tools } = await json<Snapshot>(`/api/conversations/${other.id}`);
  assert.deepEqual([checks.length, (tools[0].input as { key: string }).key, tools[0].output], [1, "lid screws", { takenBack: true, sourceMessageId: missed.run.messageId }], "It was checked again and saved in Hand, then taken back");
  assert.doesNotMatch(checks[0], /<assistant_reply>/, "The user has answered that by now");
  assert.deepEqual(store.run(missed.run.id)!.memoryChecks!.map((check) => check.outcome), ["failed", "saved"], "Each check has its own record");
  assert.deepEqual([values(hand.id), inside(store).memory.forgottenKeys({ botId: null, projectId: hand.id })], [[["18 mm", 0]], []]);
  await call(`/api/conversations/${other.id}/project`, "PUT", { projectId: arm.id });
  assert.equal((await correct(missed.run, hand.id)).status, 409, "The user chose the chat's project");
});
