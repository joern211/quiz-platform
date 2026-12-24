import { collect, stage } from './qa05-run.mjs';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { pilot, setup, path, log } from './qa05.fixture.mjs';
import { head, other, codex } from './qa04.fixture.mjs';
import { assertion } from './qa05-evidence.mjs';
test('only test identity leaves the log parser', () => {
  assert.deepEqual(setup().read(), { ci: 30, attempt: 1, test: { step: 'Web tests', file: 'src/app.test.ts', title: 'rejects invalid input' } });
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
  mixedAttempt: d => { d.event.workflow_run.run_attempt = d.run.run_attempt = 2; },
  staleEvent: d => { d.run.run_attempt = 2; d.jobs.forEach(j => { j.run_attempt = 2; }); },
  invalidAttempt: d => { d.event.workflow_run.run_attempt = d.run.run_attempt = 0; },
  newer: d => { d.runs.push({ ...d.run, id: 31 }); },
  changedWorkflow: d => { d.changed = true; },
  stale: d => { d.pr.base.sha = other; },
})) test('CI blocked - ' + label, () => {
  const d = setup();
  change(d);
  assert.throws(d.read);
});

for (const review of [true, false]) test('same draft, one claim, one atomic correction, wait for new CI - ' + review, () => {
  const d = pilot(review);
  assert.equal(d.claim().slot, 1);
  assert.throws(d.claim);
  assert.deepEqual(d.start().allowed, [path]);
  assert.equal(d.publish(), other);
  assert.throws(d.publish);
  assert.throws(d.claim);
  assert.equal(d.writes.length, 1);
});
test('approved Ready PR with a fully verified second CI attempt can correct an actual Codex finding', () => {
  const d = pilot(true);
  d.pr.draft = false;
  d.run.run_attempt = 2;
  d.jobs.forEach(j => { j.run_attempt = 2; });
  assert.equal(d.claim().ciAttempt, 2);
  assert.equal(d.publish(), other);
});
test('second complete CI attempt may correct an assertion; stale attempts cannot publish', () => {
  const d = pilot();
  d.event.workflow_run.run_attempt = d.run.run_attempt = 2;
  d.jobs.forEach(j => { j.run_attempt = 2; });
  assert.equal(d.claim().ciAttempt, 2);
  d.event.workflow_run.run_attempt = d.run.run_attempt = 3;
  d.jobs.forEach(j => { j.run_attempt = 3; });
  assert.throws(d.publish);
  assert.equal(d.writes.length, 0);
});
test('re-run review signal remains prohibited', () => {
  const d = setup(true);
  d.event.workflow_run.run_attempt = d.signal.run_attempt = 2;
  assert.throws(d.read);
});
function approvedQueue(d) {
  d.env.QA05_SCOPE = 'approved-qa02';
  delete d.env.QA05_PR;
  delete d.env.QA05_PILOT;
  return d;
}
for (const review of [true, false]) test('explicit approved-order mode binds current PR to its existing authorization - ' + review, () => {
  const d = approvedQueue(pilot(review));
  d.pr.draft = false;
  assert.equal(d.claim().number, d.pr.number);
  assert.equal(d.publish(), other);
});
for (const [label, change] of Object.entries({
  ambiguous: d => { d.env.QA05_PR = '31'; },
  unknownScope: d => { d.env.QA05_SCOPE = 'all'; },
  noApproval: d => { d.approvals.length = 0; },
  reapproval: d => { d.approvals[0].id++; },
  invalidTitle: d => { d.event.workflow_run.display_title = 'CI'; },
  foreignAuthor: d => { d.pr.user = { id: 1, type: 'User' }; },
  differentParent: d => { d.commit.parents[0].sha = other; },
})) test('approved-order mode fails closed - ' + label, () => {
  const d = approvedQueue(pilot());
  if (label === 'reapproval') {
    d.claim();
    change(d);
    assert.throws(d.publish);
    assert.equal(d.writes.length, 0);
  } else {
    change(d);
    assert.throws(d.claim);
    assert.equal(d.refs.length, 0);
  }
});
test('simultaneous deliveries cannot both reserve a slot', () => {
  const d = pilot();
  const get = d.io.get;
  let competing = true;
  d.io.get = (p, body) => {
    if (p === 'git/refs' && competing) {
      competing = false;
      d.claim();
    }
    return get(p, body);
  };
  assert.throws(d.claim, /duplicate/);
  assert.equal(d.refs.length, 1);
});
test('lost response and aborted model run still spend the attempt', () => {
  const d = pilot();
  d.lost = true;
  assert.throws(d.claim, /lost/);
  d.env.GITHUB_RUN_ID = '100';
  assert.throws(d.claim);
  assert.throws(d.start);
  assert.equal(d.refs.length, 1);
});
test('same failure pauses, distinct failure on fresh CI can use slot two, no third', () => {
  const d = pilot();
  d.claim();
  d.publish();
  d.next();
  assert.throws(d.claim, /Identischer/);
  d.io.logs = () => log.replace('invalid input', 'empty strings');
  assert.equal(d.claim().slot, 2);
  d.publish();
  d.next();
  assert.throws(d.claim, /verbraucht/);
  assert.equal(d.refs.length, 2);
});
for (const [label, change] of Object.entries({
  disabled: d => { delete d.env.QA05_MODE; },
  otherPilot: d => { d.env.QA05_PILOT = other + '/1'; },
  rerun: d => { d.env.GITHUB_RUN_ATTEMPT = '2'; },
  withdrawn: d => { d.approvals.length = 0; },
  reapproved: d => { d.approvals[0].id++; },
  branch: d => { d.branch = other; },
  main: d => { d.main = other; },
  unexpectedCommit: d => { d.commit.parents[0].sha = other; },
  foreign: d => { d.pr.head.repo = { full_name: 'other/repo' }; },
  invalidDraft: d => { delete d.pr.draft; },
  symlink: d => { d.mode = '120000'; },
  testFile: d => { d.file = 'apps/web/src/app.test.ts'; },
  workflow: d => { d.file = '.github/workflows/ci.yml'; },
})) test('gate before claim, start and publication - ' + label, () => {
  const a = pilot();
  change(a);
  assert.throws(a.claim);
  assert.equal(a.refs.length, 0);
  const b = pilot();
  b.claim();
  change(b);
  assert.throws(b.start);
  assert.throws(b.publish);
  assert.equal(b.writes.length, 0);
});
test('no change, outside scope or race during mutation', () => {
  const d = pilot();
  d.claim();
  assert.throws(() => d.publish('abc\n'));
  assert.throws(() => d.publish('fixed', 'apps/web/src/other.ts'));
  d.race = other;
  assert.throws(d.publish, /CAS/);
  assert.equal(d.writes.length, 0);
});
test('review changed or resolved during correction', () => {
  const d = pilot(true);
  d.claim();
  d.inline[0].body += '!';
  assert.throws(d.publish);
  d.thread.isResolved = true;
  assert.throws(d.publish);
  assert.equal(d.writes.length, 0);
});

test('staging returns only successful changed text, never symlinks or extra files', t => {
  const temp = mkdtempSync(tmpdir() + '/qa05-');
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const work = temp + '/stage', manifest = temp + '/manifest';
  const d = pilot();
  d.claim();
  stage(d.start(), work, manifest);
  assert.throws(() => collect('success', work, manifest));
  writeFileSync(work + '/other', 'ignore');
  const target = work + '/' + path;
  writeFileSync(target, 'fixed');
  assert.throws(() => collect('failure', work, manifest));
  assert.deepEqual(collect('success', work, manifest), { head, files: [{ path, content: 'fixed' }] });
  rmSync(target);
  symlinkSync(manifest, target);
  assert.throws(() => collect('success', work, manifest));
});
