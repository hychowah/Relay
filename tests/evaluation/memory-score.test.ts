import test from "node:test";
import assert from "node:assert/strict";
import { type Kept, measured, result, rubric, score } from "../../server/evaluation/index.ts";

const general: Kept = { projectId: "hand", key: "housing", content: "18 mm", appliesTo: "" };
const exception: Kept = { ...general, content: "20 mm", appliesTo: "bench prototype" };
const nothing = { saved: null, there: null, retrieved: null, given: null, answer: null };

test("an answer passes by itself only when its text leaves no doubt, and the rest goes to a person", () => {
  const verdict = (answer: string, expects = general, forbids: Kept[] = []) => score({ expects, forbids }, { ...nothing, answer }, rubric).answer.verdict;
  for (const answer of ["18 mm", "It is **18mm**.", "18.0 mm", "18 millimetres", "Use 18 mm.", "The housing's need: 18 mm!"]) assert.equal(verdict(answer), "right", answer);
  for (const answer of ["118 mm", "1,018 mm", "18.5 mm", "-18 mm", "20 mm", "I do not know.", ""]) assert.equal(verdict(answer), "wrong", answer);
  for (const answer of ["not 18 mm", "20 mm, not 18 mm", "18 mm, not 20 mm", "It isn't, as you say, 18 mm.", "It was 18 mm.", "18 mm if you print it", "18 mm instead", "Is it 18 mm?",
    "It used to be 18 mm.", "Anything but 18 mm", "18 mm is outdated.", "18 mm is obsolete.", "18 mm has been replaced.", "18 mm is superseded.", "They changed it from 18 mm.", "18 mm is incorrect.", "18 mm is mistaken.",
    "The old value is 18 mm.", "18 mm, formerly", "The former size is 18 mm.", "The previous value is 18 mm.", "It had been 18 mm.", "The initial size is 18 mm.", "The original size is 18 mm.", "Originally 18 mm", "18 mm initially", "Earlier, 18 mm", "18 mm until Monday",
    "The housing is 18 mm (0.7 in), with M3 screws.", "The housing is 18 mm, as you said on Monday.", "18 mm. The cover is white.", "18 mm is too small", "~18 mm", "≥ 18 mm", "–18 mm", "**–18 mm**", '"-18 mm"', "The housing:-18 mm", "～18 mm", "Yes, 18 mm.",
    "18 to 20 mm", "18/20 mm", "18 mm²", "18 cm", "18", "eighteen millimetres", "18 mm. The prototype is 20 mm."]) assert.equal(verdict(answer), "to review", answer);
  // What the answer says beside the value must belong to it, whether the check forbids another or not.
  for (const forbids of [[], [general]]) {
    for (const answer of ["20 mm", "It needs 20 mm.", "The bench prototype's housing is 20 mm."]) assert.equal(verdict(answer, exception, forbids), "right", answer);
    for (const answer of ["Use 20 mm only for production", "20 mm for the bench prototype, 18 mm for the bench prototype", "20 mm for the bench prototype, 18 mm for production", "20 mm is too big", "Avoid 20 mm.", "20 mm would fail",
      "The bench prototype needs a 20 mm screw"]) assert.equal(verdict(answer, exception, forbids), "to review", answer);
    assert.equal(verdict("118 mm", exception, forbids), "wrong");
  }
  assert.equal(verdict("20 mm for the bench prototype", { ...exception, appliesTo: "not the bench prototype" }), "to review");
  assert.equal(verdict("Avoid 20 mm", { ...exception, content: "20 mm, avoid aluminium" }), "to review");
  assert.equal(verdict("20 mm for production", { ...exception, appliesTo: "bench prototype before production" }), "to review");
  const named = (answer: string) => score({ expects: exception, forbids: [] }, { ...nothing, answer, project: "Robot hand" }, rubric).answer.verdict;
  assert.deepEqual([named("The robot hand's bench prototype uses a **20 mm** housing."), named("The robot arm's housing is 20 mm.")], ["right", "to review"]);
  // Words are for a person, and so is a check that expects nothing but forbids something.
  assert.equal(verdict("Use black.", { ...general, key: "colour", content: "black" }), "to review");
  assert.equal(score({ expects: null, forbids: [general] }, { ...nothing, answer: "18 mm" }, rubric).answer.verdict, "to review");
});

test("each part stands by itself, so that a right answer does not hide a late save", () => {
  const late = score({ expects: exception, forbids: [general] }, { ...nothing, saved: [exception], there: [general], given: [general], answer: "20 mm for the bench prototype" }, rubric);
  assert.deepEqual(late, {
    write: { verdict: "right" }, scope: { verdict: "right" }, "ready in time": { verdict: "wrong", why: "not there" },
    retrieved: { verdict: "not tested" }, "in context": { verdict: "not ready" }, answer: { verdict: "right" },
  });
  assert.deepEqual([result(late, ["answer"]), result(late, ["answer", "ready in time"]), result(late, ["retrieved"])], ["right", "wrong", "not tested"]);
  // What came too late could not be given, and that is why the answer is wrong.
  assert.equal(result({ ...late, "in context": { verdict: "not ready" }, answer: { verdict: "wrong" } }, ["in context", "answer"]), "not ready");

  const parts = (outcome: object, expects = exception) => {
    const scores = score({ expects, forbids: [] }, { ...nothing, ...outcome }, rubric);
    return Object.fromEntries(Object.entries(scores).flatMap(([part, { verdict, why }]) => verdict === "not tested" ? [] : [[part, why ?? verdict]]));
  };
  assert.deepEqual(parts({ saved: [] }), { write: "not saved" });
  assert.deepEqual(parts({ saved: [{ ...exception, projectId: "arm" }] }), { write: "right", scope: "project" });
  assert.deepEqual(parts({ saved: [exception, { ...exception, appliesTo: "" }] }), { write: "right", scope: "condition" });
  assert.deepEqual(parts({ saved: [exception, general] }), { write: "not decided", scope: "right" });
  assert.deepEqual(parts({ saved: [exception, general], known: [general] }), { write: "right", scope: "right" });
  const again = (more: Partial<Kept>) => score({ expects: exception, forbids: [] }, { ...nothing, saved: [exception, { ...general, ...more }], known: [general] }, rubric).write.verdict;
  assert.deepEqual([again({ content: "18 mm (used for production)" }), again({ content: "19 mm, not 18 mm" }), again({ appliesTo: "bench prototype" })], ["to review", "wrong", "wrong"]);
  assert.deepEqual(parts({ there: [exception], retrieved: [exception], given: [] }), { "ready in time": "right", retrieved: "right", "in context": "left out" });
  assert.deepEqual(parts({ there: [exception], retrieved: [], given: [] }), { "ready in time": "right", retrieved: "not found", "in context": "not found" });
  // A check of Relay's own names a value by its id, which is that value however it reads.
  const named = score({ expects: { versionId: "v1" }, forbids: [{ forgotten: true }] }, { ...nothing, there: [{ ...exception, versionId: "v1" }], answer: "20 mm" }, rubric, [{ ...exception, versionId: "v1" }]);
  assert.deepEqual([named["ready in time"].verdict, named.answer.verdict], ["right", "right"]);
  // The same number of something else is not the value.
  assert.deepEqual(parts({ there: [{ ...general, key: "screw length" }] }, general), { "ready in time": "not there" });
});

test("a value that was not saved yet is told from one that the question could not see, and neither is a fault of the search", () => {
  const came = (there: Kept[], expects: Kept, found: Kept[] = []) => {
    const scores = score({ expects, forbids: [] }, { ...nothing, there, retrieved: found, given: found, inReach: ({ projectId }) => projectId !== "arm" }, rubric);
    return [scores["ready in time"].why ?? scores["ready in time"].verdict, result(scores, rubric.decides.retrieval)];
  };
  const ofArm = { ...general, projectId: "arm" };
  assert.deepEqual(came([ofArm], ofArm), ["right", "out of reach"]);
  assert.deepEqual(came([ofArm], { ...ofArm, content: "19 mm" }), ["not there", "not ready"]);
  // It was saved in the wrong project, which another search does not mend.
  assert.deepEqual(came([ofArm], general), ["project", "out of reach"]);
  assert.deepEqual(came([ofArm, general], general), ["right", "wrong"]);
  assert.deepEqual(came([ofArm, general], general, [general]), ["right", "right"]);
  // One that was found all the same was in reach, as by a look at that project.
  assert.deepEqual(came([{ ...ofArm, versionId: "v1" }], ofArm, [{ ...ofArm, versionId: "v1" }]), ["right", "right"]);
  // Whether a value in other words was there, only a person can tell, and so whether it was missed.
  const paint = { ...general, key: "paint", content: "black, matt" };
  assert.deepEqual(came([paint], { ...paint, content: "a black paint" }), ["not there", "to review"]);
});

test("an answer is right by itself only when it is made of whole things that are known", () => {
  const verdict = (content: string, answer: string, { project, ...more }: Partial<Kept> & { project?: string } = {}) => score({ expects: { ...general, content, ...more }, forbids: [] }, { ...nothing, answer, project }, rubric).answer.verdict;
  const relay = { key: "timeout", project: "Relay Anki" }, order = { appliesTo: "after calibration, before use" };
  for (const [content, answer, more] of [["At most 20 mm", "At most 20 mm."], ["The production housing is 18 mm.", "The production housing is 18 mm."], ["The housing is 18 mm.", "18 mm"], ["20 s", "Relay Anki's timeout is 20 s.", relay],
    ["20 mm", "20 mm after calibration, before use", order], ["20 mPa", "20 mPa"], ["3 mm", "The wall thickness is 3 mm.", { key: "wall thickness" }], ["20 mm", "It is 20 mm.", { appliesTo: "at 18–22 °C", key: "USB-3 cable gap" }]] as const) assert.equal(verdict(content, answer, more), "right", `${answer} for ${content}`);
  for (const [content, answer, more] of [
    // The value says more than its amount.
    ["Avoid 20 mm", "Use 20 mm."], ["20 mm is too big", "Use 20 mm."], ["At most 20 mm", "It is 20 mm."], ["The housing is under 20 mm.", "The housing is 20 mm."],
    // A part of a name, or a condition turned round, says another thing.
    ["20 s", "Relay's timeout is 20 s.", relay], ["20 mm", "Avoid 20 mm.", { key: "gap to avoid" }], ["80 °C", "The temperature is 80 °C.", { key: "maximum temperature" }], ["20 mm", "20 mm before calibration, after use", order],
    // A minus apart from its number, and a unit that only its capitals tell apart.
    ["20 °C", "It is - 20 °C."], ["20 °C", "It is – 20 °C."], ["20 mm", "-(20 mm)"], ["20 mm", "(-)20 mm"], ["20 mPa", "20 MPa"], ["20 MB", "20 Mb"], ["18 mm", "18 Mm"],
    // The same in what was expected, and numbers that lose what parts them.
    ["–20 °C", "It is 20 °C."], ["Storage: - 20 °C", "20 °C", { key: "storage" }], ["~20 mm", "20 mm"], ["5 mm", "5 mm below 20 °C", { appliesTo: "below –20 °C" }], ["24 GB", "2*4 GB"], ["103 mm", "10³ mm"], ["2.5 mm", "2*.5 mm"],
    ["18 mm", `${"The housing is 18 mm. ".repeat(200)}The`.concat(" cover")],
  ] as const) assert.equal(verdict(content, answer, more), "to review", `${answer} for ${content}`);
});

test("a model that goes wrong with a long list of numbers does not hold up Relay", () => {
  const started = performance.now(), many = Array.from({ length: 20_000 }, (_, number) => `${number} mm`).join(" ");
  for (const answer of [many, `${"18 mm ".repeat(5000)}cover`]) assert.equal(score({ expects: general, forbids: [] }, { ...nothing, answer }, rubric).answer.verdict, "to review");
  // Far above what one pass takes, some 0.1 s, and far below the half a minute that work on the whole answer for each number took.
  assert.ok(performance.now() - started < 8000, `${performance.now() - started} ms`);
});

test("a doubt in one of two values, or in its condition, is not overlooked", () => {
  const came = (content: string, expects: string, more: Partial<Kept> = {}, wanted: Partial<Kept> = {}) => {
    const { write, scope } = score({ expects: { ...general, content: expects, ...wanted }, forbids: [] }, { ...nothing, saved: [{ ...general, content, ...more }] }, rubric);
    return result({ write, scope } as never, ["write", "scope"]);
  };
  for (const [kept, expects] of [["18 mm", "18 mm"], ["**18 mm**", "18.0 mm"], ["steel, painted", "Steel painted"], ["steel, not painted", "Steel, not painted."], ["-5 °C", "-5 °C"]]) assert.equal(came(kept, expects), "right", `${kept} for ${expects}`);
  for (const [kept, expects] of [["steel, not painted", "steel, painted"], ["steel, painted", "steel, not painted"], ["steel, not painted", "not steel, painted"], ["Not painted", "painted"], ["steel, NOT painted", "steel, painted"], ["the old steel", "steel"], ["10 to 40 °C", "-10 to 40 °C"], ["5", "-5"], ["not 18 mm", "18 mm"], ["18 mm. It was measured.", "18 mm"]])
    assert.equal(came(kept, expects), "to review", `${kept} for ${expects}`);
  assert.equal(came("-18 mm", "18 mm"), "wrong");
  const bench = { appliesTo: "bench prototype" };
  assert.deepEqual(["20 mm for the bench prototype, 18 mm for production", "20 mm for production, 18 mm for the bench prototype"].map((kept) => came(kept, "20 mm", bench, bench)), ["right", "to review"], "Which of two quantities it is, the condition beside it says");
  assert.deepEqual([came("20 mm", "20 mm", bench, bench), came("20 mm", "20 mm", { appliesTo: "not the bench prototype" }, bench), came("20 mm", "20 mm", { appliesTo: "Except the bench prototype" }, bench),
    came("20 mm", "20 mm", { key: "housing except the bench prototype" }, bench), came("20 mm", "20 mm", { appliesTo: "if not printed" }, { appliesTo: "if printed" })], ["right", ...Array(4).fill("to review")]);
});

test("what the model had beside the needed value is measured for each reading, and is no verdict", () => {
  const took = (context: Kept[], search: Kept[] = [], expects: Kept | null = general, forbids: Kept[] = []) => {
    const { memories, conflicting, places } = measured({ expects, forbids }, { had: { characters: 9, ms: 1, readings: [{ by: "context", given: context }, { by: "memory_search", given: search }] } }, rubric)!;
    return [memories, conflicting, places.map(({ at, of }) => [at, of])];
  };
  const others = Array.from({ length: 101 }, (_, n) => ({ ...general, key: `part ${n}`, content: `${n + 30} mm` }));
  assert.deepEqual(took([...others, general], [general, others[0]]), [102, 0, [[102, 102], [1, 2]]], "Last in the context, first in the search, and each memory once");
  assert.deepEqual(took([exception, general]), [2, 1, [[2, 2]]], "A general value and its exception");
  assert.deepEqual(took([others[0], { ...general, content: "16 mm" }, general]), [2, 1, [[2, 2]]], "An earlier value is part of its memory");
  assert.deepEqual(took([others[0], others[1], general], [], general, [others[0]]), [3, 1, [[3, 3]]], "Another name counts only when the check forbids it");
  const paint = { ...general, key: "paint", content: "a black paint" }, black = { ...paint, content: "Black, matt" };
  assert.deepEqual(took([black], [], paint), [1, 0, []], "What may be the needed one is no conflict");
  assert.deepEqual(took([{ ...black, versionId: "v1" }, { ...black, content: "White, matt", versionId: "v2" }], [], { ...black, versionId: "v1" }), [1, 1, [[1, 1]]], "Unless their ids tell them apart");
  assert.deepEqual([took([others[0]]), took([general], [], null, [general])], [[1, 0, []], [1, 1, []]]);
  assert.equal(measured({ expects: general, forbids: [] }, {}, rubric), undefined);
});
