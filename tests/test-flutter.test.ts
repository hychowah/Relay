import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('a Flutter run takes all its test slots or leaves every free one to other runs', t => {
  const folder = mkdtempSync(join(tmpdir(), 'relay-slots-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const script = `
import pathlib, runpy, sys
take = runpy.run_path("tools/test-flutter")["take_slots"]
folder = pathlib.Path(sys.argv[1])
other = take(folder, 4)
refused = take(folder, 5)
rest = take(folder, 4)
print(len(other), len(refused), len(rest))
for slot in rest + other[:1]:
    slot.close()
print(len(take(folder, 5)))
`;
  const output = execFileSync('python3', ['-c', script, folder], {encoding: 'utf8'});
  assert.equal(output, '4 0 4\n5\n');
});
