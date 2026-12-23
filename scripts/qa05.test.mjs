import { collect, stage } from './qa05-run.mjs';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Buffer } from 'node:buffer';
import { claim, inspect, publish } from './qa05.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, head, base, other, codex, formal, note } from './qa04.fixture.mjs';
import { assertion, evidence } from './qa05-evidence.mjs';

const path = 'apps/web/src/app.ts';
const log = '##[group]Run pnpm --filter @quiz/web test\n##[endgroup]\n FAIL  src/app.test.ts > rejects invalid input\nAssertionError: expected 1 to be 0\n Tests  1 failed | 10 passed';
function setup(review = false) {
  const d = fixture();
  d.jobs.forEach((j, i) => Object.assign(j, { id: 21 + i, run_id: 30 }));
  d.jobs[0].steps.unshift({ name: 'Server tests', conclusion: 'success' });
  d.jobs[2].steps.push({ name: 'Run actions/upload-artifact@v4', conclusion: 'success' });
  d.thread = { isResolved: false, isOutdated: false, comments: { nodes: [{ fullDatabaseId: '72' }] } };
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

function pilot(review = false) {
  const d = setup(review);
  Object.assign(d.env, { QA05_PR: '31', QA03_MODE: 'subscription-only', QA05_MODE: 'subscription-only', QA05_PILOT: head + '/1' });
  d.pr.changed_files = 1;
  d.file = path;
  d.commit = { sha: head, message: d.pr.body, parents: [{ sha: base }] };
  d.refs = [];
  d.tags = {};
  const { get, graph } = d.io;
  d.io.get = (p, body) => {
    if (p === 'git/matching-refs/tags/qa05/pr-31/') return [...d.refs];
    if (p === 'git/tags') {
      const sha = String(Object.keys(d.tags).length + 1).repeat(40);
      return d.tags[sha] = { ...body, sha, object: { sha: body.object, type: 'commit' } };
    }
    if (p === 'git/refs') {
      if (d.refs.some(t => t.ref === body.ref)) throw Error('duplicate');
      const ref = { ref: body.ref, object: { sha: body.sha, type: 'tag' } };
      d.refs.push(ref);
      if (d.lost) throw Error('lost');
      return ref;
    }
    if (p.startsWith('git/tags/')) return d.tags[p.slice(9)];
    if (p.startsWith('pulls/31/files?')) return [{ filename: d.file, status: 'added', sha: other }];
    if (p.startsWith('git/trees/')) return { truncated: false, tree: [
      { path: d.file, type: 'blob', mode: d.mode ?? '100644', size: 3, sha: other }] };
    if (p === 'git/blobs/' + other) return { encoding: 'base64', content: 'YWJj', sha: other };
    if (p === 'git/commits/' + d.pr.head.sha) return d.commit;
    if (p === 'git/ref/heads/main') return { object: { sha: d.main ?? base } };
    if (p === 'git/ref/heads/qa03/issue-12') return { object: { sha: d.branch ?? d.pr.head.sha } };
    return get(p);
  };
  d.io.graph = (q, vars) => {
    if (!vars.input) return graph(q, vars);
    const input = vars.input;
    assert.equal(input.branch.branchName, 'qa03/issue-12');
    if (input.expectedHeadOid !== (d.race ?? d.pr.head.sha)) throw Error('CAS');
    assert.equal(Buffer.from(input.fileChanges.additions[0].contents, 'base64').toString(), 'fixed');
    d.writes.push(input);
    const oid = d.writes.length === 1 ? other : 'e'.repeat(40);
    d.commit = { sha: oid, message: input.message.headline + '\n\n' + input.message.body, parents: [{ sha: d.pr.head.sha }] };
    d.pr.head.sha = oid;
    return { createCommitOnBranch: { commit: { oid } } };
  };
  d.claim = () => claim(d.env, d.event, d.io);
  d.start = () => inspect(d.env, d.event, d.io, true);
  d.publish = (content = 'fixed', filename = path) => publish(d.env, d.event, d.io,
    { head: d.pr.head.sha, files: [{ path: filename, content }] });
  d.next = () => {
    d.env.GITHUB_RUN_ID = String(Number(d.env.GITHUB_RUN_ID) + 1);
    d.run.head_sha = d.pr.head.sha;
    d.run.display_title = 'CI PR 31 ' + d.run.head_sha + ' ' + base;
    d.event.workflow_run = { ...d.run };
    d.jobs.forEach(j => { j.head_sha = d.run.head_sha; });
  };
  return d;
}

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
  ready: d => { d.pr.draft = false; },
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
