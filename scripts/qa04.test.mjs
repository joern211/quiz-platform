import test from 'node:test';
import assert from 'node:assert/strict';
import { render, checkOrder } from './qa02.mjs';
import { dispatch, evidence } from './qa04.mjs';

const repo = 'joern211/quiz-platform';
const origin = { full_name: repo };
const head = 'a'.repeat(40), base = 'b'.repeat(40), other = 'c'.repeat(40);
const owner = { id: 330038437, type: 'User' };
const bot = { id: 41898282, type: 'Bot', login: 'github-actions[bot]' };
const codex = { id: 199175422, type: 'Bot', login: 'chatgpt-codex-connector[bot]' };
const time = '2026-12-01T10:00:00Z';
const formal = { id: 71, user: codex, state: 'COMMENTED', submitted_at: time, commit_id: head };
const note = { id: 72, user: codex, original_commit_id: head, pull_request_review_id: 71 };
function fixture() {
  const branch = 'qa03/issue-12';
  const env = { GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_run',
    GITHUB_SHA: base, GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '99', QA04_MODE: 'github-comment' };
  const issue = { ...render({ paket: 'M1', titel: 'Test', umfang: 'UI', grenzen: 'Kein Merge',
    ziel: 'Ziel', abnahme: 'Korrekt', tests: 'Offline' }), state: 'open', number: 12, id: 20,
  html_url: 'https://github.com/' + repo + '/issues/12', updated_at: time };
  const pr = { number: 31, state: 'open', merged: false, draft: true, user: bot, title: 'M1 · Auftrag #12',
    head: { ref: branch, sha: head, repo: origin }, base: { ref: 'main', sha: base, repo: origin } };
  const run = { id: 30, run_attempt: 1, workflow_id: 50, event: 'pull_request', path: '.github/workflows/ci.yml',
    repository: origin, head_repository: origin, status: 'completed', conclusion: 'success', head_sha: head,
    head_branch: branch, display_title: 'CI PR 31 ' + head + ' ' + base, pull_requests: [] };
  const event = { action: 'completed', workflow_run: { ...run } };
  const jobs = ['CI', 'E2E', 'QA01'].map((name, i) => ({ name, head_sha: head, status: 'completed',
    conclusion: 'success', steps: [{ name: ['Web tests', 'Run Chromium E2E suite', 'Record actual outcomes'][i],
      conclusion: 'success' }] }));
  const db = { env, event, pr, issue, run, jobs, runs: [run], approvals: [], comments: [], reviews: [],
    inline: [], writes: [], history: [{ id: 99, display_title: 'QA04 auto success ' + run.display_title }] };
  const runs = rows => ({ workflow_runs: rows, total_count: rows.length });
  const request = (path, payload) => {
    if (payload) {
      db.writes.push(path);
      assert.equal(path, 'issues/31/comments');
      assert.match(payload.body, /^@codex review\n\n<!-- qa04:v1 31 /);
      if (db.lost) throw Error('lost');
      const sent = { user: bot, body: payload.body };
      db.comments.push(sent);
      return sent;
    }
    const route = path.split('?')[0];
    switch (route) {
      case 'actions/workflows/ci.yml': return { id: 50 };
      case 'actions/runs/30': return run;
      case 'actions/workflows/ci.yml/runs': return runs(db.runs);
      case 'actions/runs/30/jobs': return { jobs, total_count: jobs.length };
      case 'actions/workflows/qa04.yml/runs': return runs(db.history);
      case 'contents/.github/workflows/ci.yml':
      case 'contents/scripts/qa01.mjs': return { type: 'file', sha: db.changed && path.endsWith(head) ? other : base };
      case 'pulls/31': return pr;
      case 'pulls/31/reviews': return db.reviews;
      case 'pulls/31/comments': return db.inline;
      case 'issues/31/comments': return db.comments;
      case 'issues/12': return issue;
      case 'issues/12/comments': return db.approvals;
      case 'issues/12/events': return [];
      default: throw Error('unexpected ' + route);
    }
  };
  const approval = checkOrder(12, request);
  db.approvals.push({ id: 1, user: owner, body: approval.command, created_at: time, updated_at: time });
  pr.body = 'M1 · Auftrag #12\n\nRefs #12\nQA02 ' + approval.digest;
  db.request = request;
  db.go = () => dispatch(env, event, request);
  return db;
}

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
