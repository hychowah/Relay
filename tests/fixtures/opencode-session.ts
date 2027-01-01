// The upgrade workflow runs this on one synthetic store, first with the
// pinned CLI, then the candidate, then the pinned CLI again.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { agentPrompt, Harness } from "../../server/harness.ts";

const stage = process.argv[2];
const saved = "/session/expected.json";
const previous = stage === "create" ? undefined : JSON.parse(readFileSync(saved, "utf8"));
const harness = await Harness.start({
  dataDir: "/session", mode: "fixture", model: "relay-fixture",
  contextHandler: () => ({ guidance: "Keep the source.", memories: [] }),
  toolHandler: async () => assert.fail("Unexpected tool during the session check"),
});
try {
  const session = previous?.session ?? await harness.createSession("Upgrade check");
  const history = previous?.messages ?? [];
  assert.deepEqual((await harness.inspect(session)).messages, history);
  const start = performance.now();
  const text = `Hello from the ${stage} step.`;
  await harness.prompt(session, text);
  let state = await harness.inspect(session);
  while (state.status === "running" && performance.now() - start < 15_000) {
    await delay(50);
    state = await harness.inspect(session);
  }
  assert.equal(state.status, "idle", state.error);
  assert.deepEqual(state.messages.slice(0, history.length), history);
  assert.equal(state.messages.length, history.length + 2);
  assert.equal(state.messages.at(-2)?.text, text);
  assert.match(state.messages.at(-1)!.text, /conversation is saved/);
  const requests = harness["fixture"]!.requests;
  assert.equal(requests.length, 1);
  const [{ tools, messages }] = requests;
  // OpenCode may insert environment updates between turns.
  let offset = 0;
  for (const turn of state.messages.slice(0, -1)) {
    const index = messages.findIndex((m, i) => i >= offset && m.role === turn.role && m.content === turn.text);
    assert.ok(index >= 0, "The provider must see the earlier turns and this question in order");
    offset = index + 1;
  }
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n");
  assert.ok(system.includes(agentPrompt) && system.includes("Keep the source."), "Missing Relay instructions");
  if (previous) {
    assert.deepEqual(tools.toSorted(), previous.tools, "The tools changed");
    if (system !== previous.system) console.log("OpenCode changed the surrounding system text. Review upstream instructions.");
  }
  writeFileSync(saved, JSON.stringify({ session, messages: state.messages, tools: tools.toSorted(), system }));
  console.log(stage, Math.round(performance.now() - start), "ms, scripted token counts", state.usage);
} finally {
  await harness.close();
}
