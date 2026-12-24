import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, head, base, other, bot, codex, formal, owner } from './qa04.fixture.mjs';
import { appIdentity, appBot, appScope, authorizePublication, requireMainRules } from './qa08-auth.mjs';
import { inspect, transition } from './qa08.mjs';
import { qa03Author, ownBot, evidence, inspect as inspectReview } from './qa04.mjs';
import { pilot, path } from './qa05.fixture.mjs';
import { publish as publishCorrection } from './qa05.mjs';

const user = { id: 700001, login: 'quiz-platform-automation[bot]', type: 'Bot' };
const app = { QA08_MODE: 'app-pilot', QA08_ISSUE: '12', QA08_APP_SLUG: 'quiz-platform-automation',
  QA08_APP_BOT_ID: '700001', QA08_APP_CLIENT_ID: 'Iv1.test', QA08_ACTUAL_SLUG: 'quiz-platform-automation',
  GH_TOKEN: 'fixture-only', QA08_READY_MODE: 'native', QA03_MODE: 'subscription-only', QA04_MODE: 'manual' };
const validRules = () => [
  ...['pull_request', 'non_fast_forward', 'deletion'].map(type => ({ type, ruleset_id: 44 })),
  { type: 'required_status_checks', ruleset_id: 44, parameters: { strict_required_status_checks_policy: true,
    required_status_checks: ['CI', 'E2E', 'QA01'].map(context => ({ context, integration_id: 15368 })) } }
];
const lookup = () => user;
function setup() {
  const d = fixture();
  Object.assign(d.env, app);
  Object.assign(d.pr, { user, node_id: 'PR_test' });
  d.jobs.forEach(j => Object.assign(j, { run_id: d.run.id, run_attempt: 1 }));
  d.jobs[0].steps.push({ name: 'Server tests', conclusion: 'success' });
  d.artifacts = [{ name: 'qa01-1', expired: false, id: 84, workflow_run: { id: 30, head_sha: head } }];
  d.rules = validRules();
  d.refs = [];
  d.mutations = [];
  d.commits = { [head]: { sha: head, parents: [{ sha: base }], message: d.pr.body } };
  d.qa05 = [];
  d.get = (request, payload, method) => {
    if (request === 'git/ref/heads/main') return { object: { sha: d.main ?? base } };
    if (request === 'git/ref/heads/qa03/issue-12') return { object: { sha: d.branch ?? d.pr.head.sha } };
    if (request === 'rules/branches/main') return d.rules;
    if (request.startsWith('git/matching-refs/tags/qa05/')) return d.qa05.map(x => x.ref);
    if (request.startsWith('git/tags/')) return d.qa05.find(x => x.ref.object.sha === request.slice(9)).tag;
    if (request.startsWith('git/matching-refs/tags/qa08/')) return d.refs;
    if (request.startsWith('git/commits/')) return d.commits[request.slice(12)];
    if (request.startsWith('actions/runs/30/artifacts')) return { artifacts: d.artifacts, total_count: d.artifacts.length };
    if (request === 'git/refs') {
      if (d.refs.length) throw Error('duplicate');
      const ref = { ref: payload.ref, object: { sha: payload.sha } };
      d.refs.push(ref);
      if (d.afterClaim) d.afterClaim();
      return ref;
    }
    return d.request(request, payload, method);
  };
  d.io = { get: d.get, graph(query, variables) {
    assert.match(query, /markPullRequestReadyForReview/);
    assert.deepEqual(variables, { input: { pullRequestId: 'PR_test' } });
    d.mutations.push(variables);
    if (d.lost) throw Error('lost');
    d.pr.draft = false;
    return { markPullRequestReadyForReview: { pullRequest: { number: 31, isDraft: false,
      headRefOid: d.pr.head.sha, baseRefOid: base } } };
  } };
  d.go = () => transition(d.env, d.event, d.io, lookup);
  return d;
}

test('specific app identity is separate from the trusted Actions comment author', () => {
  const d = setup();
  assert.equal(ownBot({ user }), false);
  assert.equal(appBot(d.pr, d.env), true);
  assert.equal(qa03Author(d.pr, d.env), true);
  assert.equal(qa03Author({ ...d.pr, head: { ref: 'feature/example' } }, d.env), false);
  assert.equal(qa03Author({ ...d.pr, user: { ...user, id: 1 } }, d.env), false);
  assert.equal(qa03Author({ ...d.pr, user: { ...user, login: bot.login } }, d.env), false);
  assert.equal(appIdentity({ ...d.env, QA08_APP_BOT_ID: '41898282' }), null);
  assert.equal(inspectReview(d.env, d.event, d.get).state, 'OFFEN');
});

test('app publication requires exact pilot, protected main and actual app token; legacy is unchanged', () => {
  const d = setup();
  assert.equal(authorizePublication(d.env, 12, lookup, validRules).login, user.login);
  assert.throws(() => authorizePublication(d.env, 13, lookup, validRules), /Auftrag/);
  assert.throws(() => authorizePublication({ ...d.env, QA08_ACTUAL_SLUG: '' }, 12, lookup, validRules), /Token/);
  assert.throws(() => authorizePublication({ ...d.env, GH_TOKEN: '' }, 12, lookup, validRules), /Token/);
  assert.throws(() => authorizePublication(d.env, 12, () => bot, validRules), /Identität/);
  assert.throws(() => authorizePublication(d.env, 12, lookup, () => []), /main-Schutz/);
  assert.throws(() => authorizePublication({ ...d.env, QA08_MODE: '' }, 12, lookup, validRules), /Unerwarteter/);
  assert.equal(authorizePublication({}, 12), null);
  assert.throws(() => appScope({ ...d.env, QA08_MODE: 'app' }, 12));
  assert.equal(appScope({ ...d.env, QA08_MODE: 'app', QA08_ISSUE: '' }, 12).id, user.id);
});
test('main rules fail closed on missing rules, check, source or strict policy', () => {
  requireMainRules(validRules());
  for (const change of [
    rules => rules.splice(0, 1),
    rules => rules.at(-1).parameters.required_status_checks.pop(),
    rules => { rules.at(-1).parameters.strict_required_status_checks_policy = false; },
    rules => { rules.at(-1).parameters.required_status_checks[0].integration_id = 1; },
    rules => { rules[0].ruleset_id++; }
  ]) {
    const rules = validRules();
    change(rules);
    assert.throws(() => requireMainRules(rules));
  }
});

test('one approved App draft, current CI and no review: one Ready transition only', () => {
  const d = setup();
  assert.equal(d.go().head, head);
  assert.equal(d.pr.draft, false);
  assert.equal(d.refs.length, 1);
  assert.equal(d.mutations.length, 1);
  assert.equal(d.go(), null);
  assert.equal(d.mutations.length, 1);
  d.pr.draft = true;
  assert.throws(d.go, /bereits reserviert/);
  assert.equal(d.mutations.length, 1);
});

for (const [label, change] of Object.entries({
  disabled: d => { d.env.QA08_MODE = ''; },
  otherMode: d => { d.env.QA08_MODE = 'unknown'; },
  otherIssue: d => { d.env.QA08_ISSUE = '42'; },
  wrongBot: d => { d.pr.user = { ...user, id: 3 }; },
  legacyBot: d => { d.pr.user = bot; },
  tokenMissing: d => { d.env.QA08_ACTUAL_SLUG = ''; },
  missingRule: d => { d.rules = []; },
  otherTrigger: d => { d.env.QA04_MODE = 'github-comment'; },
  noReady: d => { d.env.QA08_READY_MODE = ''; },
  existingReview: d => { d.reviews.push(formal); },
  existingRequest: d => { d.comments.push({ user: owner, body: '@codex review' }); },
  ambiguousReview: d => { d.comments.push({ user: codex, body: 'usage limit' }); },
  changedCommit: d => { d.commits[head].message += ' manual'; },
  orphanParent: d => { d.commits[head].parents[0].sha = other; },
  revoked: d => { d.approvals.length = 0; },
  mainMoved: d => { d.main = other; },
  branchMoved: d => { d.branch = other; },
  staleCI: d => { d.run.run_attempt++; },
  mixedCI: d => { d.jobs[0].run_attempt++; },
  failedCI: d => { d.jobs[1].conclusion = 'failure'; },
  missingServer: d => { d.jobs[0].steps.pop(); },
  changedCI: d => { d.changed = true; },
  missingArtifact: d => { d.artifacts.length = 0; },
  staleArtifact: d => { d.artifacts[0].workflow_run.head_sha = other; },
  expiredArtifact: d => { d.artifacts[0].expired = true; }
})) test('Ready blocked before reservation - ' + label, () => {
  const d = setup();
  change(d);
  assert.throws(d.go);
  assert.equal(d.refs.length, 0);
  assert.equal(d.mutations.length, 0);
});

test('draft after a verified QA05 correction can become Ready on the new green head only', () => {
  const d = setup();
  const mark = { number: 31, branch: d.pr.head.ref, base, head, slot: 1, run: '81',
    approval: 1, digest: d.pr.body.split('QA02 ').at(-1), ci: 30, ciAttempt: 1,
    cause: 'Server tests example.test.ts', keys: ['key'] };
  const id = 'd'.repeat(40);
  d.qa05.push({ ref: { ref: 'refs/tags/qa05/pr-31/1', object: { type: 'tag', sha: id } },
    tag: { tag: 'qa05/pr-31/1', sha: id, object: { type: 'commit', sha: head }, message: JSON.stringify(mark) } });
  assert.throws(d.go, /Korrektur/); // reservation without correction
  d.pr.head.sha = other;
  d.run.head_sha = other;
  d.run.display_title = 'CI PR 31 ' + other + ' ' + base;
  d.event.workflow_run = { ...d.run };
  d.jobs.forEach(j => { j.head_sha = other; });
  d.artifacts[0].workflow_run.head_sha = other;
  d.commits[other] = { sha: other, parents: [{ sha: head }], message:
    'QA05 #31 · 1/2 · ' + mark.cause + '\n\nQA05 run 81\nQuelle ' + head };
  assert.equal(d.go().head, other);
  assert.equal(d.mutations.length, 1);
});
test('revocation after reservation prevents Ready and spends the attempt', () => {
  const d = setup();
  d.afterClaim = () => { d.approvals.length = 0; };
  assert.throws(d.go);
  assert.equal(d.refs.length, 1);
  assert.equal(d.mutations.length, 0);
});
test('lost mutation response is not replayed', () => {
  const d = setup();
  d.lost = true;
  assert.throws(d.go, /lost/);
  d.lost = false;
  assert.throws(d.go, /bereits reserviert/);
  assert.equal(d.mutations.length, 1);
});
test('QA05 App correction uses the same approval, scope, reservation and expected head', () => {
  const d = pilot(true);
  Object.assign(d.env, app);
  d.pr.user = user;
  const get = d.io.get;
  d.io.get = (p, b) => p === 'rules/branches/main' ? validRules() : get(p, b);
  assert.equal(d.claim().slot, 1);
  assert.equal(publishCorrection(d.env, d.event, d.io, { head, files: [{ path, content: 'fixed' }] }, undefined, lookup), other);
  assert.equal(d.writes.length, 1);
});
test('an App-authored correction cannot fall back to Actions credentials after deactivation', () => {
  const d = pilot(true);
  Object.assign(d.env, app);
  d.pr.user = user;
  const get = d.io.get;
  d.io.get = (p, b) => p === 'rules/branches/main' ? validRules() : get(p, b);
  d.claim();
  d.env.QA08_MODE = '';
  assert.throws(() => publishCorrection(d.env, d.event, d.io, { head, files: [{ path, content: 'fixed' }] }, undefined, lookup));
  assert.equal(d.writes.length, 0);
});
test('manual review receipt is not a standalone proof', () => {
  const receipt = { id: 7, user: codex, body: '<!-- codex-review-receipt:v1 -->\n\nCodex Review: No major issues.\n\n**Reviewed commit:** `' + head.slice(0, 10) + '`' };
  const summary = { id: 5, user: codex, body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ' +
    JSON.stringify({ code_review: { commit_sha: head, status: 'completed', has_any_findings: false, has_unresolved_findings: false } }) + ' -->' };
  assert.equal(evidence(31, head, base, [], [], [receipt]).state, 'OFFEN_UNKLAR');
  assert.equal(evidence(31, head, base, [], [], [summary, receipt]).state, 'REVIEW_OHNE_BEFUND');
  assert.equal(evidence(31, head, base, [], [], [summary, { ...receipt, body: receipt.body.replace('Reviewed commit:', 'Other:') }]).state, 'OFFEN_UNKLAR');
  assert.equal(evidence(31, head, base, [], [], [summary, receipt, { id: 8, user: codex, body: 'usage limit' }]).state, 'OFFEN_UNKLAR');
});
