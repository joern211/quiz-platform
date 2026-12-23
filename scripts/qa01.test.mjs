import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, record } from './qa01.mjs';

const states = ['success', 'failure', 'skipped', 'cancelled', undefined, 'unknown'];
for (const ci of states) for (const e2e of states) {
  test('CI ' + ci + ' / E2E ' + e2e, () => {
    const verdict = evaluate(ci, e2e);
    assert.equal(verdict === 'PASS', ci === 'success' && e2e === 'success');
    assert.equal(verdict === 'FAIL', ci === 'failure' || e2e === 'failure');
  });
}
test('records PR and merge revisions separately without implying AI approval', () => {
  const r = record({ QA_HEAD: 'b'.repeat(40), GITHUB_SHA: 'a'.repeat(40),
    QA_CI: 'success', QA_E2E: 'success' });
  assert.equal(r.head, 'b'.repeat(40));
  assert.equal(r.tested, 'a'.repeat(40));
  assert.equal(r.aiReview, 'UNVERIFIED');
});
test('refuses missing revision', () => assert.throws(() => record({})));
