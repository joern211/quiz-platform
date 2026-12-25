import test from 'node:test';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { checkOrder } from './qa02.mjs';
import { binding, dispatch, evidence, handoff, describe, diagnosticRequest, safeFailure } from './qa04.mjs';
import { fixture, head, base, other, owner, codex, formal, note, repo } from './qa04.fixture.mjs';

test('QA04 restricts write permission to the trusted optional PR comment job', () => {
  const workflow = readFileSync(new URL('../.github/workflows/qa04.yml', import.meta.url), 'utf8');
  const inherited = /^permissions:\n((?: {2}[\w-]+: \w+\n)+)/m.exec(workflow)?.[1];
  assert.equal(inherited, '  contents: read\n  actions: read\n  issues: read\n  pull-requests: read\n');
  const inspectJob = /^ {2}inspect:\n([\s\S]*?)(?=^ {2}request:\n)/m.exec(workflow)?.[1];
  const requestJob = /^ {2}request:\n([\s\S]*)/m.exec(workflow)?.[1];
  assert.ok(inspectJob && requestJob);
  assert.doesNotMatch(inspectJob, /^ {4}permissions:/m);
  const scoped = /^ {4}permissions:\n((?: {6}[\w-]+: \w+\n)+)/m.exec(requestJob)?.[1];
  assert.equal(scoped, '      contents: read\n      actions: read\n      issues: read\n      pull-requests: write\n');
  for (const job of [inspectJob, requestJob]) {
    assert.match(job, /ref: \$\{\{ github\.sha \}\}/);
    assert.match(job, /persist-credentials: false/);
  }
});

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
test('known and unknown failures expose only fixed safe diagnostic labels', () => {
  assert.equal(safeFailure(Error('Eigener Lauf nicht nachweisbar')), 'Eigener Lauf nicht nachweisbar');
  assert.equal(safeFailure(Error('Unvollständige Liste')), 'Unvollständige Liste');
  assert.equal(safeFailure(Error('secret/example\n::warning::malicious')), 'Unbekannter interner Prüffehler');
});
test('GitHub API read failure identifies fixed stage and HTTP status only', () => {
  const input = Error('external secret');
  input.stderr = Buffer.from('gh: confidential output (HTTP 403)\n::error::hidden');
  const get = diagnosticRequest(() => { throw input; });
  try {
    get('actions/workflows/qa04.yml/runs?event=workflow_run&secret=private');
    assert.fail('API call unexpectedly succeeded');
  } catch (error) {
    assert.equal(safeFailure(error), 'QA04-Laufhistorie lesen fehlgeschlagen (HTTP 403)');
  }
});
test('failed comment publication reports safe stage without another write', () => {
  const d = fixture();
  d.lost = true;
  try {
    handoff(d.env, d.event, diagnosticRequest(d.request));
    assert.fail('comment unexpectedly published');
  } catch (error) {
    assert.equal(safeFailure(error), 'Review-Kommentar schreiben fehlgeschlagen (kein HTTP-Status verfügbar)');
    assert.deepEqual(d.writes, ['issues/31/comments']);
  }
  d.env.GITHUB_RUN_ID = '100';
  d.history.push({ ...d.history[0], id: 100 });
  assert.equal(handoff(d.env, d.event, diagnosticRequest(d.request)).state, 'OFFEN_VORLAUF');
  assert.deepEqual(d.writes, ['issues/31/comments']);
});

test('ordinary owner PR without QA02 binding works', () => {
  const d = fixture();
  d.pr.user = owner;
  d.pr.head.ref = d.run.head_branch = 'feature/example';
  d.pr.title = 'Feature example';
  d.pr.body = 'Test';
  d.run.pull_requests = [{ number: 31, head: { sha: head }, base: { sha: base } }];
  assert.equal(d.go().state, 'OFFEN_ANGEFRAGT');
});
// The three maintenance PRs that exercised the old overbroad detection.
function maintenance(branch = 'feature/example', body = 'Test') {
  const d = fixture();
  d.pr.user = owner;
  d.pr.title = 'Wartung';
  d.pr.head.ref = d.run.head_branch = branch;
  d.pr.body = body;
  d.env.QA04_MODE = 'manual';
  return d;
}
for (const branch of ['qa03/publish-diagnostics', 'qa05/ready-and-ci-retry', 'qa08/automation-events', 'qa04/explicit-order-binding']) {
  test('ordinary maintenance PR can mention QA02: ' + branch, () => {
    const d = maintenance(branch, 'Expliziter App-Pilot mit genau einem QA02-Issue. QA02-Freigabe unverändert.');
    const report = handoff(d.env, d.event, d.request);
    assert.equal(report.state, 'MANUELL');
    assert.equal(report.order, null);
    assert.equal(d.writes.length, 0);
    d.changed = true;
    assert.equal(handoff(d.env, d.event, d.request).state, 'MANUELLE_SPERRE');
    assert.equal(d.writes.length, 0);
  });
}
test('owner PR with explicit valid order remains bound to its approval', () => {
  const d = maintenance();
  const order = checkOrder(12, d.request);
  d.pr.body = 'Refs #12\nQA02 ' + order.digest;
  assert.deepEqual(handoff(d.env, d.event, d.request).order, order);
  d.approvals.length = 0;
  assert.throws(() => handoff(d.env, d.event, d.request), /QA02/);
  assert.equal(d.writes.length, 0);
});
for (const [label, change] of Object.entries({
  refOnly: d => { d.pr.body = 'Refs #12'; },
  digestOnly: d => { d.pr.body = 'QA02 ' + checkOrder(12, d.request).digest; },
  malformedRef: d => { d.pr.body = 'Refs #12 (text)'; },
  malformedChecksum: d => { d.pr.body = 'QA02-Prüfsumme: falsch'; },
  bulletRef: d => { d.pr.body = '- Refs #12'; },
  orderTitle: d => { d.pr.title = 'M1 · Auftrag #12'; },
  orderBranch: d => { d.pr.head.ref = d.run.head_branch = 'qa03/issue-12'; },
  malformedOrderBranch: d => {
    d.pr.head.ref = d.run.head_branch = 'qa03/issue-invalid';
    d.pr.body = 'Refs #12\nQA02 ' + checkOrder(12, d.request).digest;
  },
  wrongBotBranch: d => { d.pr.user = fixture().pr.user; }
})) {
  test('incomplete or malformed binding still rejected: ' + label, () => {
    const d = maintenance();
    change(d);
    assert.throws(() => binding(d.pr, d.request, undefined, d.env), /QA02/);
    assert.equal(d.writes.length, 0);
  });
}
// PR 71 finding: malformed explicit checksums may not downgrade a work
// order to an ordinary owner PR, including in the writing comment path.
for (const body of [
  'QA02-Prüfsumme=ungueltig',
  'QA02 `ungueltig`',
  'QA02 ungültig',
  'QA02-Prüfsumme.Unklar',
  '- QA02 `falsch`',
  'Refs: #12',
  'QA02 `' + 'a'.repeat(64),
  'QA02 ' + 'a'.repeat(64) + '`'
]) {
  test('malformed explicit marker cannot dispatch: ' + body, () => {
    const d = maintenance('feature/example', body);
    d.env.QA04_MODE = 'github-comment';
    d.approvals.length = 0;
    assert.throws(d.go, /QA02-Verknüpfung/);
    assert.equal(d.writes.length, 0);
  });
}
for (const extra of ['QA02-Prüfsumme=ungueltig', 'QA02 `falsch`', '- Refs #12', 'Refs: #12']) {
  test('additional malformed marker makes valid binding ambiguous: ' + extra, () => {
    const d = fixture();
    d.pr.body += '\n' + extra;
    assert.throws(d.go, /QA02-Verknüpfung/);
    assert.equal(d.writes.length, 0);
  });
}
test('canonical quoted checksum with CRLF is still a valid binding', () => {
  const d = maintenance();
  const order = checkOrder(12, d.request);
  d.pr.body = 'Refs #12\r\nQA02-Prüfsumme `' + order.digest + '`';
  assert.deepEqual(handoff(d.env, d.event, d.request).order, order);
});
test('multiword prose starting with QA02 remains an ordinary PR', () => {
  const d = maintenance('feature/example', 'QA02 verwendet die vorhandenen Regeln.\nQA02-Freigabe unverändert.');
  assert.equal(handoff(d.env, d.event, d.request).order, null);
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

test('PR 49: manual handoff only at reporting boundary', () => {
  const d = fixture();
  d.changed = true;
  const report = handoff(d.env, d.event, d.request);
  assert.equal(report.state, 'MANUELLE_SPERRE');
  for (const word of ['#31', base, head, 'ci.yml', 'scripts/qa01.mjs', 'manuell']) assert.ok(describe(report).includes(word));
  assert.throws(d.go);
  assert.equal(d.writes.length, 0);
  d.approvals.length = 0;
  assert.throws(() => handoff(d.env, d.event, d.request), /QA02/);
});
test('technical errors are not manual handoffs', () => {
  const d = fixture();
  d.changed = true;
  assert.throws(() => handoff(d.env, d.event, p => p.startsWith('contents/') ? {} : d.request(p)));
  d.jobs.pop();
  assert.throws(() => handoff(d.env, d.event, d.request), /Unvollständige/);
});

function summary(status = 'completed', any = false, open = false, commit = head) {
  const data = { code_review: { status, commit_sha: commit, has_any_findings: any, has_unresolved_findings: open },
    security_review: { status: 'completed', commit_sha: head } };
  return { id: 501, user: codex, body: '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ' +
    JSON.stringify(data) + ' -->\n\nDetails' };
}
for (const [state, comment] of [
  ['REVIEW_LAEUFT', summary('running', null, null)],
  ['REVIEW_OHNE_BEFUND', summary()],
  ['REVIEW_OFFENE_BEFUNDE', summary('completed', true, true)],
  ['REVIEW_BEFUNDE_ERLEDIGT', summary('completed', true, false)]
]) test('PR 47/49 summary ' + state, () => {
  const d = fixture();
  d.comments.push(comment);
  const result = d.go();
  assert.equal(result.state, state);
  assert.match(describe(result), /#issuecomment-501/);
  assert.equal(d.writes.length, 0);
});
test('ambiguous summaries cannot prove completion or trigger retries', () => {
  for (const rows of [[summary('failed')], [summary(null, null, null, null)], [summary('completed', false, false, other)],
    [summary('completed', false, true)], [summary(), summary()], [summary(), { user: codex, body: 'usage limit' }],
    [{ ...summary(), body: summary().body.replace('{"code', '{bad"code') }]]) {
    const d = fixture();
    d.comments.push(...rows);
    assert.equal(d.go().state, 'OFFEN_UNKLAR');
    assert.equal(d.writes.length, 0);
  }
  assert.equal(evidence(31, head, base, [], [], [{ ...summary(), user: owner }]).state, 'OFFEN');
  assert.equal(evidence(31, head, base, [formal], [note], [summary()]).state, 'OFFEN_UNKLAR');
});

test('a later approval clears the same Codex review request in a no-findings summary', () => {
  const rejected = { ...formal, state: 'CHANGES_REQUESTED' };
  const approved = { ...formal, id: 73, state: 'APPROVED', submitted_at: '2026-12-01T10:01:00Z' };
  assert.equal(evidence(31, head, base, [approved, rejected], [], [summary()]).state, 'REVIEW_OHNE_BEFUND');
  assert.equal(evidence(31, head, base, [rejected], [], [summary()]).state, 'OFFEN_UNKLAR');
  assert.equal(evidence(31, head, base, [rejected, approved], [note], [summary()]).state, 'OFFEN_UNKLAR');
});
