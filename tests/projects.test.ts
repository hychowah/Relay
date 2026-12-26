import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createWorkspace, type AgentHarness } from "../server/app.ts";
import type { Inspection } from "../server/harness.ts";
import { addMemories, agentMemories } from "../server/memories.ts";
import { addProjects } from "../server/projects.ts";
import { Store } from "../server/store.ts";
import type { Bot, Conversation, Project, SavedMemory, Snapshot } from "../shared/types.ts";

function setup(t: TestContext) {
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  addMemories(workspace.app, store);
  addProjects(workspace.app, store);
  let sessions = 0;
  const states = new Map<string, Inspection>();
  workspace.setHarness({
    async createSession() { states.set(`session-${++sessions}`, { messages: [], status: "running" }); return `session-${sessions}`; },
    async deleteSession() {},
    async prompt() {},
    async inspect(sessionId) { return states.get(sessionId)!; },
    async interrupt() {},
    async complete() { return ""; },
  } satisfies AgentHarness);
  t.after(async () => { await workspace.close(); store.close(); });
  const call = (path: string, method = "GET", body?: unknown) => workspace.app.request(path, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = async <T>(path: string, method?: string, body?: unknown) => await (await call(path, method, body)).json() as T;
  return {
    store, workspace, call, json,
    project: (name: string) => json<Project>("/api/projects", "POST", { name }),
    chat: (projectId?: string, botId?: string) => json<Conversation>("/api/conversations", "POST", { projectId, botId }),
    /** Sends a message whose reply stays running, and gives what the agent then sees and can call. */
    async say(id: string, text: string) {
      assert.equal((await call(`/api/conversations/${id}/messages`, "POST", { text, deviceId: "desktop", tabId: "chat" })).status, 202);
      const session = store.sessionId(id)!, run = store.activeRun(id)!;
      return {
        run, context: () => workspace.agentContext(session)!,
        tool: (name: string, input: object) => workspace.toolHandler(session, name, input) as Promise<SavedMemory & { error?: string; suggestionId?: string; waitingId?: string; waitingText?: string }>,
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
  assert.deepEqual([turn.context().project, turn.context().projects], [null, ["Arm", "Hand"]], "The agent may suggest one by name");
  assert.match((await turn.tool("memory_save", { scope: "project", key: "housing", content: "40 mm", words: "Use 40 mm" })).error!, /own bot or project/);
  assert.equal((await call(`/api/conversations/${general.id}/project`, "PUT", { projectId: a.id })).status, 409, "A reply is running");
  turn.end();
  assert.deepEqual((await json<SavedMemory[]>(`/api/memories?projectId=${a.id}`)).map((memory) => memory.content), ["Use 18 mm for the housing"]);
  assert.deepEqual([store.memory.list(), store.memory.list(bot.id)], [[], []]);
});

test("a decision is saved in the project it was said in, though the conversation moves before the check ends", async (t) => {
  const { call, chat, json, project, say, store } = setup(t);
  const [a, b] = [await project("Arm"), await project("Hand")];
  const { id } = await chat(a.id), text = "Use 18 mm for the housing";
  const { run, end } = await say(id, text);
  end();
  await agentMemories(store).afterReply(run, { id: "message", text }, async (prompt) => {
    assert.match(prompt, /Project: Arm\n/);
    assert.equal((await json<Conversation>(`/api/conversations/${id}/project`, "PUT", { projectId: b.id })).projectName, "Hand");
    return JSON.stringify({ memories: [{ scope: "project", key: "housing", content: "18 mm", words: text }] });
  }, new AbortController().signal);
  const [saved] = store.memory.list(a.id);
  assert.deepEqual([saved.content, store.memory.list(b.id)], ["18 mm", []]);
  const { tools, memoryIds, memoryVersions } = await json<Snapshot>(`/api/conversations/${id}`);
  assert.equal((tools[0].output as { projectName: string }).projectName, "Arm");
  assert.deepEqual([memoryIds, memoryVersions], [[saved.id], { [saved.versionId]: "stands" }], "The chat still offers Undo");
  assert.equal((await call(`/api/conversations/${id}/project`, "PUT", { projectId: null })).status, 200);
  assert.deepEqual((await say(id, "And the housing?")).context().memories, []);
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
  assert.deepEqual(turn.context().project, { name: "Light arm", page: { version: 1, text: "Goal: a light arm" } });
  assert.partialDeepStrictEqual(store.memory.given(turn.run.id), [{ pageVersion: 1 }]);
  assert.match((await suggest(0, "Housing: 18 mm")).error!, /has changed/);

  const first = await suggest(1, "Goal: a light arm\nHousing: 18 mm");
  assert.deepEqual(turn.context().project, { name: "Light arm", page: { version: 1, text: "Goal: a light arm" } }, "A draft is no decision");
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
  assert.equal(store.projects.pageAt(projectId, 1), undefined, "An earlier version may hold it too");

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
  assert.deepEqual([(await now()).page, store.projects.pageAt(projectId, 3)], [{ version: 4, text: "Goal: a light arm\nWeight: open" }, undefined]);
  await call(`/api/memories/versions/${(await add("weight", "Open")).versionId}`, "DELETE");
  assert.equal((await now()).suggestion, null, "Undoing a save says nothing against the page");
  assert.doesNotMatch(JSON.stringify((await json<Snapshot>(`/api/conversations/${id}`)).tools), /18 mm/);
  assert.deepEqual(turn.context().forgottenKeys, ["housing", "motor", "supplier", "weight"]);

  const said = await turn.tool("memory_save", { scope: "project", key: "housing", content: "18 mm, wall 3 mm", words: "Use 18 mm" });
  await save(4, "Housing: 20 mm, wall 3 mm");
  store.memory.save({ projectId, key: "housing" }, { content: "20 mm, wall 3 mm", origin: "stated", statedAt: "2999-01-01T00:00:00.000Z" });
  await turn.tool("memory_forget", { id: said.id });
  assert.equal((await now()).suggestion, null, "The line says what still stands");
  await call(`/api/memories/${(await add("housing", "20 mm")).id}`, "DELETE");
  await decide((await now()).suggestion!.id, "DELETE");
  assert.equal((await now()).suggestion, null, "Dismissing Relay's own is Keep");
});
