import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, repo, head, base, other, bot, owner, formal, codex, note } from './qa04.fixture.mjs';
import { inspect, claim, publish } from './qa07.mjs';
import { target } from './qa07-run.mjs';

function setup() {
  const d = fixture();
  Object.assign(d.pr, { mergeable: true, mergeable_state: 'draft', changed_files: 1, additions: 3, deletions: 1 });
  d.jobs.forEach(j => { j.run_id = d.run.id; });
  d.jobs[0].steps.push({ name: 'Server tests', conclusion: 'success' });
  d.artifacts = [{ name: 'qa01-1', id: 401, expired: false, workflow_run: { id: 30, head_sha: head } }];
  d.reviews.push({ ...formal, state: 'APPROVED' });
  d.live = { headRefOid: head, baseRefOid: base, reviewDecision: null,
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } };
  d.tags = [];
  d.active = [];
  d.files = [{ filename: 'apps/web/src/app.ts' }];
  const get = (p, body, method) => {
    if (p === 'git/ref/heads/main') return { object: { sha: d.main ?? base } };
    if (p.startsWith('git/matching-refs/tags/')) {
      const prefix = p.replace('git/matching-refs/', 'refs/');
      return d.tags.filter(t => t.ref.startsWith(prefix));
    }
    if (p === 'git/refs') {
      if (d.tags.some(t => t.ref === body.ref)) throw Error('duplicate');
      const tag = { ref: body.ref, object: { sha: body.sha } };
      d.tags.push(tag);
      return tag;
    }
    if (p.startsWith('actions/runs?status=')) return { workflow_runs: d.active, total_count: d.active.length };
    if (p.startsWith('actions/runs/30/artifacts')) return { artifacts: d.artifacts, total_count: d.artifacts.length };
    if (p.startsWith('pulls/31/files?')) return d.files;
    if (p === 'issues/31/comments' && body) {
      const comment = { user: bot, id: 100 + d.comments.length, body: body.body,
        issue_url: 'https://api.github.com/repos/' + repo + '/issues/31' };
      d.comments.push(comment);
      d.writes.push('POST');
      if (d.after) d.after(comment);
      return comment;
    }
    if (p.startsWith('issues/comments/')) {
      const row = d.comments.find(c => c.id === Number(p.split('/').at(-1)));
      if (body) {
        assert.equal(method, 'PATCH');
        assert.equal(row.user, bot);
        d.writes.push('PATCH');
        row.body = body.body;
      }
      return { ...row };
    }
    return d.request(p, body);
  };
  d.io = { get, graph: () => ({ repository: { pullRequest: d.live } }) };
  d.read = () => inspect(31, d.io);
  d.plan = () => claim(d.read(), d.io.get);
  d.send = (ticket = d.plan()) => publish(31, d.io, ticket);
  return d;
}

test('complete QA01–06 evidence produces one report and one linked notice', () => {
  const d = setup();
  const r = d.send();
  assert.ok(r.ready);
  for (const word of [head, base, 'Auftrag #12', 'app.ts', 'Chromium', 'QA01-Bericht', 'pullrequestreview-71',
    'QA05', 'QA06']) assert.ok(r.body.includes(word), word);
  assert.match(d.comments[1].body, /@joern211.*#issuecomment-100/);
  d.send();
  assert.deepEqual(d.writes, ['POST', 'POST']);
});
test('late response, unresolved and resolved thread, subsequent withdrawal', () => {
  const d = setup();
  d.reviews = [];
  assert.equal(d.send().ready, false);
  d.reviews.push(formal);
  d.inline.push(note);
  const thread = { isResolved: false, comments: { nodes: [{ fullDatabaseId: '72' }] } };
  d.live.reviewThreads.nodes.push(thread);
  assert.match(d.send().body, /discussion_r72/);
  thread.isResolved = true;
  assert.equal(d.send().ready, true);
  d.approvals.push({ user: owner, body: '/qa02 pause' });
  assert.equal(d.send().ready, false);
  assert.match(d.comments[0].body, /frühere Empfehlung gilt nicht/);
  assert.equal(d.comments.length, 2);
});
test('reapproval does not remove a pause, explicit release never resends', () => {
  const d = setup();
  d.send();
  d.approvals.push({ user: owner, id: 78, body: '/qa06 pause QA05 31 limit -' }, { ...d.approvals[0], id: 79 });
  assert.match(d.send().body, /Pause 78/);
  d.approvals.push({ ...d.approvals[0], id: 80, body: '/qa06 ende 78' });
  assert.equal(d.send().ready, true);
  assert.equal(d.comments.length, 2);
});
test('a new head needs new checks, review and notification key', () => {
  const d = setup();
  d.send();
  d.pr.head.sha = other;
  d.live.headRefOid = other;
  assert.equal(d.send().ready, false);
  d.run.head_sha = other;
  d.run.display_title = d.run.display_title.replace(head, other);
  d.jobs.forEach(j => { j.head_sha = other; });
  d.artifacts[0].workflow_run.head_sha = other;
  assert.equal(d.send().ready, false);
  d.reviews[0].commit_id = other;
  assert.equal(d.send().ready, true);
  assert.equal(d.comments.length, 3);
});
test('QA01 retry requires artifact for the latest attempt', () => {
  const d = setup();
  d.run.run_attempt++;
  assert.equal(d.read().ready, false);
  d.artifacts[0].name = 'qa01-2';
  assert.equal(d.read().ready, true);
});
for (const [label, change] of Object.entries({
  cancelled: d => { d.run.conclusion = 'cancelled'; },
  missing: d => { d.jobs.pop(); },
  server: d => { d.jobs[0].steps.pop(); },
  incomplete: d => { d.jobs[1].status = 'in_progress'; },
  previous: d => { d.main = other; },
  delayed: d => { d.runs.push({ ...d.run, id: 32, status: 'queued' }); },
  expired: d => { d.artifacts[0].expired = true; },
  staleArtifact: d => { d.artifacts[0].workflow_run.head_sha = other; },
  wrongBot: d => { d.reviews[0].user = { ...codex, id: 1 }; },
  stale: d => { d.reviews[0].commit_id = other; },
  unresolved: d => { d.live.reviewThreads.nodes = [{ isResolved: false, comments: { nodes: [{ fullDatabaseId: 91 }] } }]; },
  requested: d => { d.reviews[0].state = 'CHANGES_REQUESTED'; },
  decision: d => { d.live.reviewDecision = 'CHANGES_REQUESTED'; },
  conflict: d => { d.pr.mergeable = false; },
  unknown: d => { d.pr.mergeable = null; },
  active: d => { d.active.push({ path: '.github/workflows/qa05.yml' }); },
  truncated: d => { d.live.reviewThreads.pageInfo.hasNextPage = true; },
  unavailable: d => { d.io.graph = () => { throw Error('offline'); }; },
  hold: d => { d.approvals.push({ id: 88, user: owner, body: '/qa06 pause QA05 31 limit -' }); },
  manual: d => { d.changed = true; },
  quota: d => { d.reviews = []; d.comments.push({ user: codex, body: 'usage limit' }); }
})) test('no positive notice on ' + label, () => {
  const d = setup();
  change(d);
  assert.equal(d.send().ready, false);
  assert.equal(d.writes.length, 1);
  if (label === 'manual') assert.match(d.comments[0].body, /ci.yml/);
  assert.ok(!d.comments.some(c => c.body.includes('@joern211')));
});
test('lost response, including missing comment, never duplicates a POST', () => {
  for (const lose of [1, 2]) {
    const d = setup();
    d.after = () => { if (d.comments.length === lose) throw Error('lost'); };
    assert.throws(d.send, /lost/);
    delete d.after;
    d.comments.pop();
    if (lose === 1) assert.throws(d.send, /reserviert/);
    else d.send();
    assert.equal(d.writes.length, lose);
  }
});
test('concurrent first claims only allow one writer', () => {
  const d = setup();
  const snapshot = d.read();
  const ticket = claim(snapshot, d.io.get);
  assert.throws(() => claim(snapshot, d.io.get), /reserviert/);
  d.send(ticket);
  assert.throws(() => d.send(ticket));
  assert.equal(d.comments.length, 2);
});
test('new pause between report and notice retracts report', () => {
  const d = setup();
  d.after = () => d.approvals.push({ id: 91, user: owner, body: '/qa06 pause QA05 31 limit -' });
  assert.equal(d.send().ready, false);
  assert.deepEqual(d.writes, ['POST', 'PATCH']);
  assert.match(d.comments[0].body, /Pause 91/);
});
test('foreign PRs and lookalike comments are never edited', () => {
  const d = setup();
  const forged = { user: owner, body: '<!-- qa07:report:v1 31 -->\nfake' };
  d.comments.push(forged);
  d.files[0].filename = 'file\n@someone <script>';
  assert.doesNotMatch(d.send().body, /@someone|<script>/);
  assert.match(forged.body, /fake/);
  d.pr.head.repo = { full_name: 'other/fork' };
  assert.throws(d.send);
  assert.equal(d.writes.length, 2);
});
test('manual preview, opt-in and repository boundaries', () => {
  const env = { GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ATTEMPT: '1', GITHUB_ACTOR_ID: '330038437', GITHUB_TRIGGERING_ACTOR: 'joern211', INPUT_PR: '31' };
  assert.equal(target(env, 'preview'), 31);
  assert.throws(() => target(env, 'claim'));
  Object.assign(env, { QA07_PR: '31', QA07_MODE: 'github-report', INPUT_PUBLISH: 'true' });
  assert.equal(target(env, 'publish'), 31);
  for (const change of [{ QA07_PR: '32' }, { GITHUB_REF: 'refs/heads/other' }, { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_ACTOR_ID: '1' }, { INPUT_PUBLISH: 'false' }]) assert.throws(() => target({ ...env, ...change }, 'publish'));
});
test('a later Codex summary supersedes an earlier formal approval', () => {
  const d = setup();
  const summary = (status, any, open) => '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ' +
    JSON.stringify({ code_review: { commit_sha: head, status, has_any_findings: any, has_unresolved_findings: open } }) + ' -->';
  d.comments.push({ id: 700, user: codex, body: summary('running', null, null) });
  assert.equal(d.send().ready, false);
  d.comments[0].body = summary('completed', false, false);
  assert.equal(d.send().ready, true);
  d.comments[0].body = summary('completed', true, true);
  assert.equal(d.send().ready, false);
});
test('a missing Codex thread or uncertain quota blocks a formal approval', () => {
  const d = setup();
  d.inline.push(note);
  assert.equal(d.read().ready, false);
  d.inline = [];
  d.comments.push({ user: codex, body: 'usage limit' });
  assert.equal(d.read().ready, false);
});
test('QA05 reservation requires the matching correction in the PR history', () => {
  const d = setup();
  const name = 'qa05/pr-31/1';
  d.tags.push({ ref: 'refs/tags/' + name, object: { type: 'tag', sha: other } });
  const digest = d.pr.body.slice(-64);
  const get = d.io.get;
  const commits = [];
  d.io.get = (p, ...args) => {
    if (p === 'git/tags/' + other) return { tag: name, sha: other, object: { type: 'commit', sha: base },
      message: JSON.stringify({ head: base, slot: 1, number: 31, run: '70', keys: ['a'], branch: d.pr.head.ref, digest }) };
    if (p.startsWith('pulls/31/commits?')) return commits;
    return get(p, ...args);
  };
  assert.equal(d.read().ready, false);
  commits.push({ sha: head, parents: [{ sha: base }], commit: { message: 'QA05\n\nQA05 run 70\n' } });
  assert.equal(d.read().ready, true);
  assert.match(d.read().body, /Korrektur aaaaaaaa/);
});

test('the same reviewer can approve a previously rejected unchanged head', () => {
  const d = setup();
  const rejected = { ...formal, state: 'CHANGES_REQUESTED' };
  const approved = { ...formal, id: 73, state: 'APPROVED', submitted_at: '2026-12-01T10:01:00Z' };
  d.reviews = [rejected];
  assert.equal(d.send().ready, false);
  // REST pagination/order must not affect the effective decision.
  d.reviews = [approved, rejected];
  d.live.reviewDecision = 'APPROVED';
  assert.equal(d.send().ready, true);
  assert.equal(d.comments.filter(c => c.body.includes('@joern211')).length, 1);
  d.send();
  assert.equal(d.comments.filter(c => c.body.includes('@joern211')).length, 1);
});

test('only a later decisive approval by the same reviewer on the current head clears a request', () => {
  const rejected = { ...formal, id: 75, state: 'CHANGES_REQUESTED', submitted_at: '2026-12-01T10:01:00Z' };
  const approved = { ...formal, id: 76, state: 'APPROVED', submitted_at: '2026-12-01T10:02:00Z' };
  for (const [label, rows] of [
    ['other reviewer', [rejected, { ...approved, user: owner }]],
    ['different head', [rejected, { ...approved, commit_id: other }]],
    ['older approval', [rejected, { ...approved, submitted_at: formal.submitted_at }]],
    ['later comment', [rejected, { ...approved, state: 'COMMENTED' }]],
    ['pending', [rejected, approved, { ...approved, id: 77, state: 'PENDING', submitted_at: null }]],
    ['new request', [rejected, approved, { ...rejected, id: 77, submitted_at: '2026-12-01T10:03:00Z' }]],
    ['invalid timestamp', [rejected, { ...approved, submitted_at: null }]],
    ['unknown reviewer', [rejected, { ...approved, user: { ...codex, id: null } }]],
    ['another request', [rejected, approved, { ...rejected, id: 78, user: owner }]]
  ]) {
    const d = setup();
    d.reviews = rows;
    d.live.reviewDecision = 'APPROVED';
    assert.equal(d.read().ready, false, label);
  }
  const d = setup();
  d.reviews = [rejected, approved];
  d.live.reviewDecision = 'APPROVED';
  d.live.reviewThreads.nodes.push({ isResolved: false, comments: { nodes: [{ fullDatabaseId: 99 }] } });
  assert.equal(d.read().ready, false, 'unresolved thread');
});

test('a later neutral review leaves a prior approval intact', () => {
  const d = setup();
  d.reviews = [
    { ...formal, id: 70, state: 'CHANGES_REQUESTED' },
    { ...formal, id: 71, state: 'APPROVED', submitted_at: '2026-12-01T10:01:00Z' },
    { ...formal, id: 72, state: 'COMMENTED', submitted_at: '2026-12-01T10:02:00Z' }
  ];
  assert.equal(d.read().ready, true);
});

test('a human reviewer can clear their own request without replacing Codex evidence', () => {
  const d = setup();
  d.reviews.push(
    { ...formal, id: 80, user: owner, state: 'CHANGES_REQUESTED' },
    { ...formal, id: 81, user: owner, state: 'APPROVED' }
  );
  d.live.reviewDecision = 'APPROVED';
  assert.equal(d.read().ready, true);
  d.live.reviewDecision = 'CHANGES_REQUESTED';
  assert.equal(d.read().ready, false);
});
