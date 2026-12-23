import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOrder } from './qa02.mjs';
import { dispatch, evidence } from './qa04.mjs';
import { fixture, head, base, other, owner, codex, formal, note, repo } from './qa04.fixture.mjs';

test('approved draft with empty GitHub mapping sends one comment and stays open', () => {
  const d = fixture();
  assert.equal(d.go().state, 'OFFEN_ANGEFRAGT');
  assert.equal(d.go().state, 'OFFEN_ANGEFRAGT');
  assert.deepEqual(d.writes, ['issues/31/comments']);
  assert.ok(d.pr.draft);
});
test('default operation requires an explicit manual request and does not write', () => {
  const d = fixture();
  delete d.env.QA04_MODE;
  assert.equal(d.go().state, 'MANUELL');
  assert.equal(d.writes.length, 0);
});
test('ordinary owner PR without QA02 binding works', () => {
  const d = fixture();
  d.pr.user = owner;
  d.pr.head.ref = d.run.head_branch = 'feature/example';
  d.pr.body = 'Test';
  d.run.pull_requests = [{ number: 31, head: { sha: head }, base: { sha: base } }];
  assert.equal(d.go().state, 'OFFEN_ANGEFRAGT');
});
for (const [label, change] of Object.entries({
  cancelled: d => { d.run.conclusion = 'cancelled'; },
  missing: d => { d.jobs.pop(); },
  skipped: d => { d.jobs[1].conclusion = 'skipped'; },
  failed: d => { d.jobs[0].conclusion = 'failure'; },
  incomplete: d => { d.jobs[2].steps = []; },
  otherWorkflow: d => { d.run.workflow_id++; },
  changedWorkflow: d => { d.changed = true; },
  otherTrigger: d => { d.run.event = 'push'; },
  fork: d => { d.pr.head.repo = { full_name: 'other/repo' }; },
  author: d => { d.pr.user = { id: 1, type: 'User' }; },
  changedBase: d => { d.pr.base.sha = other; },
  changedHead: d => { d.pr.head.sha = other; },
  staleSource: d => { d.event.workflow_run.head_sha = other; },
  wrongPR: d => { d.run.pull_requests = [{ number: 11 }]; },
  closed: d => { d.pr.state = 'closed'; },
  delayed: d => { d.runs.push({ ...d.run, id: 32, status: 'queued' }); },
  oldAttempt: d => { d.run.run_attempt++; },
  reexecution: d => { d.env.GITHUB_RUN_ATTEMPT = '2'; },
  missingOrder: d => { d.pr.body = ''; },
  alteredOrder: d => { d.issue.title += ' edited'; },
  revoked: d => { d.approvals.push({ user: owner, body: '/qa02 pause' }); },
  wrongIssue: d => { d.pr.body = d.pr.body.replace('#12\nQA02', '#11\nQA02'); },
  wrongDigest: d => { d.pr.body = d.pr.body.slice(0, -64) + '0'.repeat(64); }
})) {
  test('no request on ' + label, () => {
    const d = fixture();
    change(d);
    assert.throws(d.go);
    assert.equal(d.writes.length, 0);
  });
}
test('earlier competing workflow owns the request even if its POST response was lost', () => {
  const d = fixture();
  d.lost = true;
  assert.throws(d.go, /lost/);
  d.env.GITHUB_RUN_ID = '100';
  d.history.push({ ...d.history[0], id: 100 });
  assert.equal(d.go().state, 'OFFEN_VORLAUF');
  assert.equal(d.writes.length, 1);
});
test('approval revoked between checks aborts the POST', () => {
  const d = fixture();
  assert.throws(() => dispatch(d.env, d.event, (path, payload) => {
    if (path.startsWith('actions/workflows/qa04')) d.approvals.length = 0;
    return d.request(path, payload);
  }), /QA02/);
  assert.equal(d.writes.length, 0);
});
test('matching review links and findings suppress further requests', () => {
  const d = fixture();
  d.reviews.push(formal);
  d.inline.push(note);
  assert.deepEqual(d.go(), { number: 31, head, base, order: checkOrder(12, d.request),
    state: 'REVIEW_BELEGT', links: ['https://github.com/' + repo + '/pull/31#pullrequestreview-71'] });
  assert.equal(d.writes.length, 0);
});
test('late response on an older commit and spoofed authors cannot verify this revision', () => {
  const spoof = { ...codex, id: 1 };
  const result = evidence(31, head, base, [{ ...formal, commit_id: other }, { ...formal, user: spoof }],
    [{ ...note, original_commit_id: other }, { ...note, user: spoof }], []);
  assert.equal(result.state, 'OFFEN');
});
test('quota, manual request, and unbound comment all remain open', () => {
  for (const comment of [{ user: codex, body: 'usage limit' }, { user: owner, body: '@codex review' },
    { user: codex, body: 'no findings' }]) {
    const d = fixture();
    d.comments.push(comment);
    assert.equal(d.go().state, 'OFFEN_UNKLAR');
    assert.equal(d.writes.length, 0);
  }
  assert.equal(evidence(31, head, base, [formal], [], []).state, 'OFFEN_UNKLAR');
});
test('a previous signed-in bot request marker does not bind a new head', () => {
  const d = fixture();
  d.go();
  assert.equal(evidence(31, other, base, [], [], d.comments).state, 'OFFEN');
});
test('a configured pilot limits automatic comments to one PR', () => {
  const d = fixture();
  d.env.QA04_PR = '32';
  assert.equal(d.go().state, 'OFFEN');
  assert.equal(d.writes.length, 0);
});
test('a dismissed review is neither proof nor a reason to submit again', () => {
  const d = fixture();
  d.reviews.push({ ...formal, state: 'DISMISSED' });
  assert.equal(d.go().state, 'OFFEN_UNKLAR');
  assert.equal(d.writes.length, 0);
});
test('changed PR text before the last check cannot redirect the order', () => {
  const d = fixture();
  let reads = 0;
  assert.throws(() => dispatch(d.env, d.event, (path, body) => {
    if (path === 'pulls/31' && ++reads === 3) d.pr.body = 'changed';
    return d.request(path, body);
  }), /QA02/);
  assert.equal(d.writes.length, 0);
});
