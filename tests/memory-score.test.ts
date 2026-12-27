import test from "node:test";
import assert from "node:assert/strict";
import { type Kept, result, rubric, score } from "../server/evaluation/index.ts";

const general: Kept = { projectId: "hand", key: "housing", content: "18 mm", appliesTo: "" };
const exception: Kept = { ...general, content: "20 mm", appliesTo: "bench prototype" };
const nothing = { saved: null, there: null, retrieved: null, given: null, answer: null };

test("an answer passes by itself only when its text leaves no doubt, and the rest goes to a person", () => {
  const verdict = (answer: string, expects = general, forbids: Kept[] = []) => score({ expects, forbids }, { ...nothing, answer }, rubric).answer.verdict;
  for (const answer of ["18 mm", "It is **18mm**.", "18.0 mm", "18 millimetres", "The housing is 18 mm (0.7 in), with M3 screws."]) assert.equal(verdict(answer), "right", answer);
  for (const answer of ["118 mm", "1,018 mm", "18.5 mm", "-18 mm", "20 mm", "I do not know.", ""]) assert.equal(verdict(answer), "wrong", answer);
  for (const answer of ["not 18 mm", "20 mm, not 18 mm", "18 mm, not 20 mm", "It isn't, as you say, 18 mm.", "It was 18 mm.", "18 mm if you print it", "18 mm instead", "Is it 18 mm?",
    "18 to 20 mm", "18/20 mm", "18 mm²", "18 cm", "18", "eighteen millimetres", "18 mm. The prototype is 20 mm."]) assert.equal(verdict(answer), "to review", answer);
  // Another quantity of the unit is no doubt where the clause names the case.
  assert.equal(verdict("20 mm for the bench prototype, 18 mm for production", exception), "right");
  assert.equal(verdict("20 mm for production, 18 mm for the bench prototype", exception), "to review");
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

  const parts = (outcome: object, expects = exception) => {
    const scores = score({ expects, forbids: [] }, { ...nothing, ...outcome }, rubric);
    return Object.fromEntries(Object.entries(scores).flatMap(([part, { verdict, why }]) => verdict === "not tested" ? [] : [[part, why ?? verdict]]));
  };
  assert.deepEqual(parts({ saved: [] }), { write: "not saved" });
  assert.deepEqual(parts({ saved: [{ ...exception, projectId: "arm" }] }), { write: "right", scope: "project" });
  assert.deepEqual(parts({ saved: [exception, { ...exception, appliesTo: "" }] }), { write: "right", scope: "condition" });
  assert.deepEqual(parts({ saved: [exception, general] }), { write: "not decided", scope: "right" });
  assert.deepEqual(parts({ saved: [exception, general], known: [general] }), { write: "right", scope: "right" });
  assert.deepEqual(parts({ there: [exception], retrieved: [exception], given: [] }), { "ready in time": "right", retrieved: "right", "in context": "left out" });
  assert.deepEqual(parts({ there: [exception], retrieved: [], given: [] }), { "ready in time": "right", retrieved: "not found", "in context": "not found" });
  assert.deepEqual(parts({ there: [exception], retrieved: [], given: [], inReach: () => false }), { "ready in time": "right", retrieved: "out of reach", "in context": "not found" });
  // A check of Relay's own names a value by its id, which is that value however it reads.
  const named = score({ expects: { versionId: "v1" }, forbids: [{ forgotten: true }] }, { ...nothing, there: [{ ...exception, versionId: "v1" }], answer: "20 mm" }, rubric, [{ ...exception, versionId: "v1" }]);
  assert.deepEqual([named["ready in time"].verdict, named.answer.verdict], ["right", "right"]);
  // The same number of something else is not the value.
  assert.deepEqual(parts({ there: [{ ...general, key: "screw length" }] }, general), { "ready in time": "not there" });
});
