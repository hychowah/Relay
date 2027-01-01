import assert from "node:assert/strict";
import test from "node:test";
import { upgrade } from "../tools/opencode-upgrade.ts";

const pinned = {
  dependencies: { "@opencode/cli": "2.9.0", "@opencode/plugin": "2.9.0", effect: "4.1.0", other: "1.0.0" },
  allowScripts: { "@opencode/cli@2.9.0": true, other: false },
};

test("an OpenCode upgrade moves both pins, its script permission and the plugin's exact Effect dependency together", () => {
  const result = upgrade(pinned, "2.10.0", "2.10.0", () => "4.2.0");
  assert.deepEqual(result, {
    dependencies: { "@opencode/cli": "2.10.0", "@opencode/plugin": "2.10.0", effect: "4.2.0", other: "1.0.0" },
    allowScripts: { "@opencode/cli@2.10.0": true, other: false },
  });
});

test("a repeat or downgrade does nothing and a partial or unpinned release cannot become a candidate", () => {
  const unused = () => assert.fail("No Effect lookup needed");
  for (const version of ["2.9.0", "2.8.0"]) assert.equal(upgrade(pinned, version, version, unused), undefined);
  assert.throws(() => upgrade(pinned, "2.10.0", "2.9.0", unused), /tags disagree/);
  assert.throws(() => upgrade(pinned, "3.0.0-rc.1", "3.0.0-rc.1", unused), /exact stable/);
  assert.throws(() => upgrade(pinned, "3.0.0", "3.0.0", () => "^4.1.0"), /exact stable/);
});
