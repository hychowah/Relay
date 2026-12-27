import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.ts";

test("a transaction inside another fails alone, and goes with the whole", () => {
  const store = new Store(":memory:");
  const chat = (title: string) => store.createConversation(title, title);
  const fail = () => { throw new Error("no"); };
  try {
    store.transaction(() => {
      chat("kept");
      assert.throws(() => store.transaction(() => { chat("dropped"); fail(); }), /no/);
    });
    assert.deepEqual(store.conversations().map(({ title }) => title), ["kept"]);
    assert.throws(() => store.transaction(() => { store.transaction(() => chat("inner")); fail(); }), /no/);
    assert.deepEqual(store.conversations().map(({ title }) => title), ["kept"]);
  } finally {
    store.close();
  }
});
