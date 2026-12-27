import test from "node:test";
import assert from "node:assert/strict";
import { mentioning, mentions } from "../server/evaluation/broad-match.ts";

test("a text mentions a value by one of its quantities, its words in a row or a line that says it, and 118 mm is not 18 mm", () => {
  const says = (text: string, content = "18 mm, for the first prototype") => mentions(text, { key: "housing", content });
  assert.deepEqual([says("Then\nit needs 18mm."), says("It needs 118 mm"), says("It needs 18 screws"), says("The first prototype")], [true, false, false, false]);
  assert.deepEqual([says("We print in **PLA**", "PLA"), says("A plate", "PLA"), says("第一版用十八毫米", "十八毫米")], [true, false, true]);
  assert.deepEqual([says("It's Zinnober, not blue", "The housing is Zinnober"), says("The housing is blue", "The housing is Zinnober"), says("It is late", "IT"), says("That is IT, not HR", "IT")], [true, false, false, true]);
  assert.deepEqual([says("The blue one goes on it", "on"), says("The housing is on", "on")], [false, true]);
  for (const [content, text, said] of [
    ["18 mm", "Ø18 mm", true], ["18 mm", "an 18-mm housing", true], ["18 mm", "Ø118 mm", false], ["18 mm", "The size is 18", true],
    ["1200 mm", "1,200 mm", true], ["1,200 mm", "1200 mm", true], ["0.05 mm", ".05 mm", true], ["$1,250", "it costs 1250 dollars", true], ["$1,250", "It was $1,250 but you forgot tax", true],
    ["M4", "M40", false], ["M4", "4xM4", true], ["M4x10", "M4 x 10", true], ["M4 x 10", "M4x10", true],
    ["7075-T6", "7075-T6", true], ["7075-T6", "7075 T6", true], ["7075-T6", "It is 6061-T6", true], // It takes too much rather than too little.
    ["The bracket is AB-1234.", "AB-1234 was the old one", true], ["The filament is PA-12.", "PA12 was the old one", true], ["The motor is a NEMA 17.", "NEMA 17 was it", true],
    ["20 mm", "It was 18-20 mm", true], ["24 V", "12/24 V", true], ["5 A", "It draws 5A", true], ["50 %", "50% or less", true], ["90°", "90 deg now", true], ["25 °C", "Keep it at 25 C", true],
    ["2", "Give 2 options", false], ["2", "The size is 2", true], ["外壳直径18毫米", "外壳是18毫米", true],
  ] as const) assert.deepEqual([mentions(text, { key: "size", content }), mentioning([{ key: "size", content }])(text)], [said, said], `${content} | ${text}`);
  const colour = mentioning([{ key: "colour", content: "Zinnober", words: "I like Zinnober" }]);
  assert.deepEqual([colour("I like Assam, as I said"), colour("I like Zinnober")], [false, true]);
  const agreed = mentioning([{ key: "cover", content: "Zinnober", words: "Yes, go with that." }]);
  assert.equal(agreed("I never said yes, go with that"), false, "It names nothing of the value");
});
