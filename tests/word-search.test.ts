import test from "node:test";
import assert from "node:assert/strict";
import { searchTerms, searchWords } from "../server/word-search.ts";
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

test("conversation search finds words in any order and shows the message around them", () => {
  const store = new Store(":memory:");
  try {
    const chat = store.createConversation("Gearbox", "session");
    const say = (id: string, text: string) => store.message(chat.id, { id, role: "user", text, createdAt: "2026-12-25T09:00:00Z" });
    say("limit", `${"Background. ".repeat(40)}The housing\nlimit is 18 mm because of the actuator.`);
    say("other", "Order the actuator");
    for (const query of ["housing limit", "housing actuator", "18 mm housing"]) {
      const [best] = store.searchHistory(chat.id, query);
      assert.equal(best.message.id, "limit", query);
      assert.match(best.snippet, /18 mm/);
    }
    assert.deepEqual(store.searchHistory(chat.id, "actuator").map((match) => match.message.id), ["other", "limit"]);
    assert.deepEqual(store.searchHistory(chat.id, " "), []);
  } finally {
    store.close();
  }
});
