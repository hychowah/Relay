import test from "node:test";
import assert from "node:assert/strict";
import { lineSays, mentioning, mentions, namesOne, quoting, searchTerms, searchWords } from "../server/word-search.ts";
import { Store } from "../server/store.ts";

const search = (query: string, texts: string[]) => searchWords(query, texts, (text) => text).map(({ item }) => item);

test("a query's words keep part numbers and units whole, and unspaced text becomes pairs of characters", () => {
  assert.deepEqual(searchTerms("Is the AB-1234/C 18 mm, or 1.5 mm?"), ["is", "the", "ab-1234/c", "18", "mm", "or", "1.5"]);
  assert.deepEqual(searchTerms("D4外壳直径"), ["d4", "外壳", "壳直", "直径"]);
  assert.deepEqual(searchTerms("外壳，歯"), ["外壳", "歯"]);
  assert.deepEqual(searchTerms(" ?! "), []);
});

test("any word matches, the whole phrase comes first, and common words do not decide", () => {
  const texts = ["The motor is what we order next, and the rest is the same", "The actuator needs a housing", "Housing limit is 18 mm",
    "What is the plan for the week?", "The housing actuator is late"];
  assert.deepEqual(search("housing actuator", texts).slice(0, 2), ["The housing actuator is late", "The actuator needs a housing"]);
  assert.equal(search("18 mm housing", texts)[0], "Housing limit is 18 mm");
  assert.equal(search("what is the housing limit", texts)[0], "Housing limit is 18 mm");
  assert.deepEqual(search("gearbox", texts), []);
  assert.deepEqual(search("外壳直径", ["外壳 直径 18", "直径", "电机"]), ["外壳 直径 18", "直径"]);
});

test("a page's line says a forgotten value when it has its number and subject, or most of its words", () => {
  const says = (line: string) => lineSays(line, "housing limit", "Use 18 mm for the first prototype's housing");
  assert.deepEqual(["- **Housing:** 18mm", "Decided: the housing is 18 mm, the motor 24 V"].map(says), [true, true]);
  assert.deepEqual(["Housing: 20 mm", "Housing", "## First prototype", "Phase 18", "Motor shaft: 18 mm", "Housing: 180 mm", ""].filter(says), []);
  const supplier = (line: string) => lineSays(line, "supplier", "Order the bearings from Acme");
  assert.deepEqual(["Supplier: Acme", "Supplier: open", "## Bearings", "Bearings from Acme by May"].map(supplier), [true, false, false, true]);
  assert.ok(lineSays("1. Filament: PLA", "filament", "PLA, 1.75 mm"), "A number beside the value need not be there");
  assert.ok(lineSays("2) Housing screws: M3", "screws", "Use M3 screws for the housing"));
  for (const [line, name, value] of [
    ["## 2. Housing", "housing thickness", "2 mm"], ["Phase 2: housing", "housing thickness", "2 mm"],
    ["1. Housing: PETG", "housing", "1 mm"], ["3. Arm length: 500 mm", "arm count", "3 arms"],
    ["- 18 screws hold the housing", "housing", "18 mm"], ["Housing review: 18 January", "housing", "18 mm"],
    ["Motor: 24 poles", "motor", "24 V"], ["Cable: 3 m to the wall", "screws", "Use M3 screws for the housing"],
  ]) assert.equal(lineSays(line, name, value), false, `${line} | ${value}`);
});

test("a message names a project by its name or a word that only that project has, not by a number or a common word", () => {
  for (const [text, name, other, named] of [
    ["Compare it with the arm", "Robot arm", "Robot hand", true], ["The other robot", "Robot arm", "Robot hand", false],
    ["Give me 2 options", "Gearbox 2", "Gearbox", false], ["And gearbox 2?", "Gearbox 2", "Gearbox", true],
    ["Compare with IT.", "IT", "Arm", true], ["Is it done?", "IT", "Arm", false],
    ["Compare with To-Do.", "To-Do", "Arm", true], ["Housing: 30 mm", "Arm 30 mm", "Hand", false],
  ] as const) assert.equal(namesOne(text, name, [other]), named, `${text} | ${name}`);
});

test("a quote means the text that it is, then those that hold it, and marks count unless nothing fits", () => {
  const meant = (words: string, ...texts: string[]) => quoting(words, texts, (text) => text);
  assert.deepEqual(meant("The gap is 2*5 mm", "The gap is 2*5 mm", "The gap is 25 mm"), ["The gap is 2*5 mm"]);
  assert.deepEqual(meant("use 18 mm", "Use 18 mm for the hand", "Use  18 mm"), ["Use  18 mm"]);
  assert.deepEqual(meant("is 20 mm in", "It is **20 mm** in production."), ["It is **20 mm** in production."]);
  assert.equal(meant("is 20 mm", "It is **20 mm** here.", "It is `20 mm` there."), undefined);
  assert.deepEqual([meant("30 mm", "20 mm"), meant("**", "20 mm")], [[], []]);
});

test("conversation search finds words in any order and shows the message around them", () => {
  const store = new Store(":memory:");
  try {
    const chat = store.createConversation("Gearbox", "session");
    const say = (id: string, text: string) => store.message(chat.id, { id, role: "user", text, createdAt: "2026-12-25T09:00:00Z" });
    say("limit", `${"Background. ".repeat(40)}The housing\nlimit is 18 mm because of the actuator.`);
    say("other", "Order the actuator");
    for (const query of ["housing limit", "housing actuator", "18 mm housing"]) {
      const [best] = store.searchHistory({ conversationId: chat.id }, query);
      assert.equal(best.message.id, "limit", query);
      assert.match(best.snippet, /18 mm/);
    }
    assert.deepEqual(store.searchHistory({ conversationId: chat.id }, "actuator").map((match) => match.message.id), ["other", "limit"]);
    assert.deepEqual(store.searchHistory({ conversationId: chat.id }, " "), []);
  } finally {
    store.close();
  }
});

test("a text mentions a value by one of its quantities, its words in a row or a line that says it, and 118 mm is not 18 mm", () => {
  const says = (text: string, content = "18 mm, for the first prototype") => mentions(text, { key: "housing", content });
  assert.deepEqual([says("Then\nit needs 18mm."), says("It needs 118 mm"), says("It needs 18 screws"), says("The first prototype")], [true, false, false, false]);
  assert.deepEqual([says("We print in **PLA**", "PLA"), says("A plate", "PLA"), says("第一版用十八毫米", "十八毫米")], [true, false, true]);
  assert.deepEqual([says("It's Zinnober, not blue", "The housing is Zinnober"), says("The housing is blue", "The housing is Zinnober"), says("It is late", "IT"), says("That is IT, not HR", "IT")], [true, false, false, true]);
  assert.deepEqual([says("The blue one goes on it", "on"), says("The housing is on", "on")], [false, true]);
  for (const [content, text, said] of [
    ["18 mm", "Ø18 mm", true], ["18 mm", "an 18-mm housing", true], ["Ø18 mm", "18 mm", true], ["18 mm", "Ø118 mm", false], ["18 mm", "a 118-mm housing", false],
    ["1200 mm", "1,200 mm", true], ["1,200 mm", "1200 mm", true], ["200 mm", "1,200 mm", false], ["0.05 mm", ".05 mm", true], ["5 mm", ".05 mm", false],
    ["$1,250", "it costs 1250 dollars", true], ["M4", "M40", false], ["7075-T6", "7075-T6", true], ["7075-T6", "7075 T6", true],
    ["7075-T6", "The size is 6061-T6", false], ["$1,250", "It was $1,250 but you forgot tax", true], ["The bracket is AB-1234.", "AB-1234 was the old one", true],
    ["AB-1234", "I said AB-1234-C", true], ["$1,250", "a $1,250-ish price", true], ["M3", "M3,100 pcs", true], ["Malmø", "It moved from Malmø 2", true],
    ["20 mm", "It was 18-20 mm", true], ["M4", "4xM4 was it", true], ["18 mm", "20x18 mm", true], ["20x18 mm", "It is 20 x 18", true], ["M4x10", "M4 x 10", true], ["M4x10", "M4 x 12", false],
    ["5 A", "It draws 5A", true], ["50 %", "50% or less", true], ["90°", "90 deg now", true], ["50 %", "Give 50 options", false], ["2", "Give 2 options", false], ["2", "1. Glue\n2. Check the size", false], ["2", "The size is 2 but not 3", true],
    ["Use an 18mm-thick plate.", "I said 18 mm", true], ["The housing is IP67-rated.", "It needs IP67", true], ["The cover uses 4x M4 screws.", "I said M4", true],
    ["18 mm-20 mm", "20 mm", true], ["外壳直径18毫米", "外壳是18毫米", true], ["The budget is $1,250.", "It was $1,250.", true], ["The deadline is 2026-12-28.", "It was 2026-12-28, not the 30th", true],
    ["Ship it in May 2026", "It was 2026", false], ["The arm has 3 joints and weighs 5 kg.", "The arm has 3 joints", true], ["5 A", "1. Glue\n5. Clean the bench", false], ["5 A", "It weighs 5 kg", false],
    ["1.5", "The gap is 1.5 mm", false], ["2 in", "The gap is 1/2 in", false], ["5 mm", "It is 2,5 mm", false], ["50%", "50%off", true], ["AB-1234", "4xAB-1234", true],
    ["The budget is $2,000.", "It was $2,000.", true], ["The firmware is 2.1.3.", "2.1.3.", true], ["Use 1.4301 steel.", "It was 1.4301", true],
    ["1/2", "The size is 1/2.", true], ["2,5", "The size is 2,5.", true], ["Use 1/2 in pipe.", "It was 1/2 in", true], ["The printer is an X1.", "I said 2 X1 printers", true],
    ["The housing is 3D-printed in PLA.", "Send the 3D file", false], ["Use PLA for the 2nd prototype.", "This is the 2nd time I ask", false],
    ["The meeting is at 10:30 am.", "The dentist is at 9:30 am", false], ["The meeting is at 10:30 am.", "10:30 then", true], ["1:2", "Steps 1 and 2 are done", false], ["1:2", "Mix it 1:2", true],
  ] as const) assert.deepEqual([mentions(text, { key: "size", content }), mentioning([{ key: "size", content }])(text)], [said, said], `${content} | ${text}`);
  const colour = mentioning([{ key: "colour", content: "Zinnober", words: "I like Zinnober" }]);
  assert.deepEqual([colour("I like Assam, as I said"), colour("I like Zinnober")], [false, true]);
  const agreed = mentioning([{ key: "cover", content: "Zinnober", words: "Yes, go with that." }]);
  assert.equal(agreed("I never said yes, go with that"), false, "It names nothing of the value");
});
