import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, head, other, codex, formal, note } from './qa04.fixture.mjs';
import { assertion, evidence } from './qa05-evidence.mjs';

const path = 'apps/web/src/app.ts';
const log = '##[group]Run pnpm --filter @quiz/web test\n##[endgroup]\n FAIL  src/app.test.ts > rejects invalid input\nAssertionError: expected 1 to be 0\n Tests  1 failed | 10 passed';
function setup(review = false) {
  const d = fixture();
  d.jobs.forEach((j, i) => Object.assign(j, { id: 21 + i, run_id: 30 }));
  d.jobs[0].steps.unshift({ name: 'Server tests', conclusion: 'success' });
  d.jobs[2].steps.push({ name: 'Run actions/upload-artifact@v4', conclusion: 'success' });
  d.thread = { isResolved: false, isOutdated: false, comments: { nodes: [{ databaseId: 72 }] } };
  d.signal = { ...d.run, actor: codex, id: 45, workflow_id: 51, event: 'pull_request_review',
    path: '.github/workflows/qa05-review.yml', display_title: 'QA05 review 31 ' + head + ' 71' };
  const get = p => {
    if (p === 'actions/runs/45') return d.signal;
    if (p === 'actions/workflows/qa05-review.yml') return { id: 51 };
    return d.request(p);
  };
  if (review) {
    d.event.workflow_run = { ...d.signal };
    d.reviews.push({ ...formal });
    d.inline.push({ ...note, commit_id: head, path, side: 'RIGHT', line: 4, body: 'Missing validation for empty input' });
  } else {
    d.run.conclusion = d.event.workflow_run.conclusion = 'failure';
    d.jobs[1].conclusion = 'skipped';
    d.jobs[1].steps = [];
    d.jobs[0].conclusion = d.jobs[0].steps[1].conclusion = 'failure';
    d.jobs[2].conclusion = d.jobs[2].steps[0].conclusion = 'failure';
  }
  d.io = { get, logs: () => log, graph: () => ({ repository: { pullRequest: { headRefOid: d.pr.head.sha,
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [d.thread] } } } }) };
  d.read = () => evidence(d.event.workflow_run, d.pr, d.io);
  return d;
}

test('only test identity leaves the log parser', () => {
  assert.deepEqual(setup().read(), { ci: 30, test: { step: 'Web tests', file: 'src/app.test.ts', title: 'rejects invalid input' } });
  assert.equal(assertion('Server tests', log.replace('/web', '/server')).file, 'src/app.test.ts');
  assert.equal(assertion('Run Chromium E2E suite',
    '##[group]Run pnpm exec playwright test \\\n1) [chromium] › apps/web/e2e/login.spec.ts:1:2 › login\nError: expect(received)\n1 failed\n').title, 'login');
});
test('formal Codex root comment with live unresolved thread, including early delivery', () => {
  const d = setup(true);
  assert.equal(d.read().notes[0].id, 72);
  d.event.workflow_run = d.run;
  assert.equal(d.read().notes[0].id, 72);
  d.thread.isResolved = true;
  assert.equal(d.read(), null);
});
for (const [label, change] of Object.entries({
  resolved: d => { d.thread.isResolved = true; },
  outdated: d => { d.thread.isOutdated = true; },
  dismissed: d => { d.reviews[0].state = 'DISMISSED'; },
  old: d => { d.inline[0].original_commit_id = other; },
  spoof: d => { d.inline[0].user = { ...codex, id: 2 }; },
  quota: d => { d.inline[0].body = 'usage limit exceeded'; },
  wrongDelivery: d => { d.signal.id++; },
  pending: d => { d.run.status = 'waiting'; },
  missing: d => { d.jobs.pop(); },
})) test('review blocked - ' + label, () => {
  const d = setup(true);
  change(d);
  assert.throws(d.read);
});
for (const [label, change] of Object.entries({
  timeout: d => { d.io.logs = () => log + '\nTimeout 1000ms'; },
  infrastructure: d => { d.io.logs = () => log + '\nECONNRESET'; },
  mixed: d => { d.io.logs = () => log.replace('1 failed', '2 failed'); },
  build: d => { d.jobs[0].steps[1].name = 'Build'; },
  cancelled: d => { d.jobs[1].conclusion = 'cancelled'; },
  missingReport: d => { d.jobs[2].steps.pop(); },
  retry: d => { d.event.workflow_run.run_attempt = d.run.run_attempt = 2; },
  newer: d => { d.runs.push({ ...d.run, id: 31 }); },
  changedWorkflow: d => { d.changed = true; },
  stale: d => { d.pr.base.sha = other; },
})) test('CI blocked - ' + label, () => {
  const d = setup();
  change(d);
  assert.throws(d.read);
});
