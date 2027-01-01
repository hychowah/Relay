import test from "node:test";
import assert from "node:assert/strict";
import { mentioning, mentions } from "../../server/evaluation/broad-match.ts";

test("a text mentions a value by one of its quantities, its words in a row or a line that says it, and 118 mm is not 18 mm", () => {
  const prototype = "18 mm, for the first prototype", dark = "The housing is Zinnober";
  for (const [key, content, text, said] of [
    ["housing", prototype, "Then\nit needs 18mm.", true], ["housing", prototype, "It needs 118 mm", false], ["housing", prototype, "It needs 18 screws", false], ["housing", prototype, "The first prototype", false],
    ["housing", "PLA", "We print in **PLA**", true], ["housing", "PLA", "A plate", false], ["housing", dark, "It's Zinnober, not blue", true], ["housing", dark, "The housing is blue", false],
    ["size", "十八毫米", "第一版用十八毫米", true], ["size", "外壳直径18毫米", "外壳是18毫米", true],
    ["size", "18 mm", "Ø18 mm", true], ["size", "18 mm", "Ø118 mm", false], ["size", "18 mm", "an 18-mm housing", true], ["size", "18 mm", "The size is 18", true], ["size", "20 mm", "It was 18-20 mm", true],
    ["size", "2", "Give 2 options", false], ["size", "2", "The size is 2", true],
    // A decimal, and two numbers with a comma between them.
    ["size", "0.5 mm", "The wall is 0.50 mm", true], ["size", "18 mm", "18.0 mm", true], ["size", "18.0 mm", "You said 18.0", true], ["size", "2.0", "It was 2.0", true], ["size", "0.05 mm", ".05 mm", true], ["size", "100 mm", "10 mm", false],
    ["size", "2.5 mm", "2,5 mm", true], ["size", "0,125 mm", "0.125 mm", true], ["size", "2.5 mm", "The wall is 2,5, not 3", true], ["size", "20 mm", "Sizes are 18,20 mm", true], ["size", "14 mm", "10,12,14 mm", true], ["size", "10.12 mm", "10,12,14 mm", false],
    ["size", "1200 mm", "1,200 mm", true], ["size", "1250 mm", "1,250.00 mm", true], ["size", "$1,250", "it costs 1250 dollars", true],
    ["size", "28 December 2026", "It was Dec 24,2026", true], ["size", "28.10.2026", "On 28.10.2026.", true],
    // Units and part numbers. It takes too much rather than too little: 6061-T6 for 7075-T6.
    ["size", "24 V", "12/24 V", true], ["size", "5 A", "It draws 5A", true], ["size", "50 %", "50% or less", true], ["size", "90°", "90 deg now", true], ["size", "25 °C", "Keep it at 25 C", true],
    ["size", "M4", "M40", false], ["size", "M4", "4xM4", true], ["size", "M4x10", "M4 x 10", true], ["size", "7075-T6", "7075 T6", true], ["size", "7075-T6", "It is 6061-T6", true],
    ["size", "The filament is PA-12.", "PA12 was the old one", true], ["size", "The motor is a NEMA 17.", "NEMA 17 was it", true],
    // Common words say something only of the name, in any order. Those that everything has must stand as they are.
    ["supports", "no", "No supports, please", true], ["supports", "no", "No, the cover takes M3", false], ["supports", "yes", "Yes, really", false], ["cover", "none", "The cover has none", true], ["cover", "none", "None of that", false],
    ["fan", "always on", "The fan is on, always", true], ["fan", "always on", "The fan should always be on", true], ["fan", "always on", "Always clean the bed", false], ["supports", "never used", "Supports are never to be used", true],
    ["housing", "on", "The housing is on", true], ["housing", "on", "The blue one goes on it", false], ["housing", "IT", "That is IT, not HR", true], ["housing", "IT", "It is late", false],
    // The same when the value repeats the name.
    ["supports", "No supports", "There are no supports", true], ["supports", "No supports", "No, the cover takes M3", false], ["brim", "Yes, with brim", "The brim? Yes", true], ["brim", "Yes, with brim", "Yes, but it was the lid", false],
    ["fan", "The fan is always on", "A fan that always runs", true], ["fan", "The fan is always on", "Always clean the bed", false],
  ] as const) assert.deepEqual([mentions(text, { key, content }), mentioning([{ key, content }])(text)], [said, said], `${key}: ${content} | ${text}`);
  const colour = mentioning([{ key: "colour", content: "Zinnober", words: "I like Zinnober" }]);
  assert.deepEqual([colour("I like Assam, as I said"), colour("I like Zinnober")], [false, true]);
  const quoted = mentioning([{ key: "lid", content: "Zinnober", words: "The Zinnober lid is 2,50 thick" }]);
  assert.deepEqual([quoted("So the zinnober lid is 2,50 thick now"), quoted("So the zinnober lid is 2.5 thick now")], [true, true]);
  const agreed = mentioning([{ key: "cover", content: "Zinnober", words: "Yes, go with that." }]);
  assert.equal(agreed("I never said yes, go with that"), false, "It names nothing of the value");
});
