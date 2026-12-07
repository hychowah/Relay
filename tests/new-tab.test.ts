import assert from "node:assert/strict";
import test from "node:test";
import { opensInPage } from "../web/NewTab.tsx";

test("the web page offers only apps it can open in a tab", () => {
  assert.equal(opensInPage({ id: "room-layout", hasView: true }), true);
  // An older service sends no hasView.
  assert.equal(opensInPage({ id: "room-layout" }), true);
  // Files has no view, and only the Relay app shows the Browser's pages.
  assert.equal(opensInPage({ id: "files", hasView: false }), false);
  assert.equal(opensInPage({ id: "browser", hasView: true }), false);
});
