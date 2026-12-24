import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOrder } from './qa02.mjs';
import { publish as publishDraft } from './qa03.mjs';
import { base, head, other, owner, origin } from './qa04.fixture.mjs';
import { pilot, path } from './qa05.fixture.mjs';
import { publish } from './qa05.mjs';
import { inspect, record, reserve, parsePause } from './qa06.mjs';

const reset = '2026-12-01T11:00:00Z';
const after = '2026-12-01T11:01:00Z';
const comment = (id, body, date) => ({ id, body, user: owner, created_at: date, updated_at: date });
function setup(step = 'QA03', reason = 'limit', review = false) {
  const d = pilot(step === 'QA04' || review);
  const { get } = d.io;
  const tags = {}, refs = {};
  d.source = step === 'QA03' ? base : head;
  d.io.get = (p, body) => {
    if (p === 'git/tags' && body.tag.startsWith('qa06/')) {
      const sha = (10 + Object.keys(tags).length).toString(16).repeat(40);
      return tags[sha] = { ...body, sha, object: { sha: body.object, type: 'commit' } };
    }
    if (p === 'git/refs' && body.ref.startsWith('refs/tags/qa06/')) {
      if (refs[body.ref]) throw Error('duplicate');
      const ref = refs[body.ref] = { ref: body.ref, object: { sha: body.sha, type: 'tag' } };
      if (d.lost) throw Error('lost');
      return ref;
    }
    if (p.startsWith('git/ref/tags/qa06/')) return refs[p.replace('git/ref/', 'refs/')];
    if (p.startsWith('git/matching-refs/tags/qa06/')) return Object.values(refs)
      .filter(r => r.ref.startsWith(p.replace('git/matching-refs/', 'refs/')));
    if (p.startsWith('git/tags/') && tags[p.slice(9)]) return tags[p.slice(9)];
    if (p.startsWith('pulls?')) return d.pulls ?? [];
    if (p === 'git/ref/heads/qa03/issue-12') return { object: { sha: d.source } };
    if (p.startsWith('actions/runs?status=')) return { workflow_runs: d.active ?? [], total_count: d.active?.length ?? 0 };
    return get(p, body);
  };
  Object.assign(d.env, { GITHUB_ACTOR_ID: String(owner.id), GITHUB_TRIGGERING_ACTOR: 'joern211',
    GITHUB_EVENT_NAME: 'issue_comment', QA06_ISSUE: '12', QA06_MODE: 'subscription-only', QA06_PILOT: '101' });
  const pause = comment(101, '/qa06 pause ' + step + (step === 'QA03' ? ' 0 ' : ' 31 ') + reason +
    ' ' + (reason === 'limit' ? reset : '-'), '2026-12-01T10:01:00Z');
  d.approvals.push(pause);
  d.resume = { issue: d.issue, repository: origin, sender: owner, action: 'created', comment: pause };
  d.pause = () => record(d.env, d.resume, d.io.get);
  d.ready = (date = after) => {
    d.resume.comment = comment(102, '/qa06 bereit 101', date);
    d.approvals.push(d.resume.comment);
  };
  d.now = Date.parse(after);
  d.reserve = () => reserve(d.env, d.resume, d.io, d.now);
  d.check = expected => inspect(d.env, d.resume, d.io, true, d.now, expected);
  return d;
}

test('QA03 after verified reset resumes reserved branch once and publishes one draft', () => {
  const d = setup();
  assert.equal(d.pause().saved, 'Branch reserviert');
  d.ready();
  d.reserve();
  assert.throws(d.reserve);
  const { p } = d.check();
  const data = { ...p, files: [{ path: 'docs/example.md', content: 'Test' }] };
  const id = publishDraft(p, data, expected => d.check(expected).p, (route, payload) => {
    if (route === 'git/commits/' + base) return { tree: { sha: base } };
    if (route === 'git/trees') return { sha: head };
    if (route === 'git/commits') return { sha: other };
    if (route === 'git/refs/heads/' + p.branch) {
      assert.equal(payload.force, false);
      d.source = other;
      return { object: { sha: other } };
    }
    if (route === 'pulls') {
      d.pulls = [{ number: 31, draft: payload.draft, head: { sha: d.source } }];
      return d.pulls[0];
    }
    return d.io.get(route);
  });
  assert.equal(id, 31);
  assert.throws(d.check);
  assert.equal(d.pulls.length, 1);
});
test('QA04 reads existing review without posting, holds normal automation until explicit release', () => {
  const d = setup('QA04');
  d.pause();
  d.ready();
  assert.throws(d.go);
  assert.equal(d.reserve().review.state, 'REVIEW_BELEGT');
  assert.equal(d.writes.length, 0);
  assert.equal(checkOrder(12, d.io.get).hold, 101);
  d.approvals.push(comment(103, '/qa06 ende 101', after));
  assert.equal(checkOrder(12, d.io.get).hold, undefined);
  assert.throws(d.check);
});
for (const review of [true, false]) test('QA05 reuses evidence and original budget - ' + review, () => {
  const d = setup('QA05', 'limit', review);
  d.pause();
  d.ready();
  d.reserve();
  const { p, fix } = d.check();
  assert.equal(fix.mark.slot, 1);
  assert.equal(d.refs.length, 1);
  assert.equal(publish(d.env, d.resume, d.io, { head, files: [{ path, content: 'fixed' }] }, p), other);
  assert.throws(d.reserve);
  assert.equal(d.writes.length, 1);
});
test('QA06 binds the actual CI attempt and refuses a rerun while paused or reserved', () => {
  for (const step of ['QA04', 'QA05']) {
    const d = setup(step);
    assert.equal(d.pause().ciAttempt, 1);
    d.ready();
    d.run.run_attempt = 2;
    d.jobs.forEach(j => { j.run_attempt = 2; });
    assert.throws(d.reserve, /CI oder Budget geändert/);
    const e = setup(step);
    e.pause();
    e.ready();
    e.reserve();
    e.run.run_attempt = 2;
    e.jobs.forEach(j => { j.run_attempt = 2; });
    assert.throws(e.check, /CI oder Budget geändert/);
  }
});
test('QA06 permits an unchanged fully checked second CI attempt', () => {
  const d = setup('QA05');
  d.run.run_attempt = 2;
  d.jobs.forEach(j => { j.run_attempt = 2; });
  assert.equal(d.pause().ciAttempt, 2);
  d.ready();
  d.reserve();
  assert.equal(d.check().fix.mark.ciAttempt, 2);
});
test('QA05 consumed before pause cannot run again', () => {
  const d = setup('QA05');
  const hold = d.approvals.pop();
  d.env.GITHUB_EVENT_NAME = 'workflow_run';
  d.claim();
  d.env.GITHUB_EVENT_NAME = 'issue_comment';
  d.approvals.push(hold);
  d.pause();
  d.ready();
  assert.throws(d.reserve, /verbraucht/);
  assert.equal(d.refs.length, 1);
});
test('resolved review cannot trigger another correction', () => {
  const d = setup('QA05', 'limit', true);
  d.pause();
  d.ready();
  d.thread.isResolved = true;
  assert.throws(d.reserve);
  assert.equal(d.refs.length, 0);
});
test('QA04 does not replay a missing response', () => {
  const d = setup('QA04');
  d.pause();
  d.ready();
  d.reviews = []; d.inline = [];
  d.comments.push({ user: owner, body: '@codex review' });
  assert.equal(d.reserve().review.state, 'OFFEN_UNKLAR');
  assert.equal(d.writes.length, 0);
});
for (const reason of ['login', 'infra', 'unklar']) test('manual - ' + reason, () => {
  const d = setup('QA03', reason);
  assert.equal(d.pause().reason, reason);
  d.ready();
  assert.throws(d.reserve);
});
test('reset must be reliable and unambiguous', () => {
  for (const date of ['2026-02-31T12:00:00Z', 'tomorrow', '2026-12-01T09:00:00Z']) {
    assert.throws(() => parsePause(comment(2, '/qa06 pause QA03 0 limit ' + date, after)));
  }
  const d = setup();
  d.resume.comment.body = '/qa06 pause QA03 0 limit -';
  d.pause(); d.ready();
  assert.throws(d.reserve);
});
test('confirmation before reset never becomes valid by waiting', () => {
  const d = setup();
  d.pause(); d.ready('2026-12-01T10:59:00Z');
  assert.throws(d.reserve);
});
test('lost response and cancellation do not permit retry', () => {
  const d = setup();
  d.pause(); d.ready(); d.lost = true;
  assert.throws(d.reserve, /lost/);
  d.lost = false; d.env.GITHUB_RUN_ID = '1024';
  assert.throws(d.reserve, /verbraucht/);
  assert.throws(d.check);
});
test('competing reservations serialize at create-only ref', () => {
  const d = setup();
  d.pause(); d.ready();
  const get = d.io.get;
  let competing = true;
  d.io.get = (p, body) => {
    if (p === 'git/refs' && competing) { competing = false; d.reserve(); }
    return get(p, body);
  };
  assert.throws(d.reserve, /duplicate/);
});
for (const [label, change] of Object.entries({
  disabled: d => { delete d.env.QA06_MODE; },
  otherIssue: d => { d.env.QA06_ISSUE = '42'; },
  otherPilot: d => { d.env.QA06_PILOT = '102'; },
  rerun: d => { d.env.GITHUB_RUN_ATTEMPT = '2'; },
  edited: d => { d.resume.comment.updated_at = reset; },
  stale: d => { d.now += 3600000; },
  early: d => { d.now = Date.parse(reset) - 1; },
  forged: d => { d.resume.comment.user = { ...owner, id: 2 }; },
  revoked: d => { d.approvals.push(comment(103, '/qa02 pause', after)); },
  changed: d => { d.source = other; },
  moved: d => { d.main = other; },
  manual: d => { d.approvals.push(comment(103, '/qa06 manuell 101', after)); },
  anotherLimit: d => { d.approvals.push(comment(103, '/qa06 pause QA03 0 limit -', after)); },
  existingPR: d => { d.pulls = [{ number: 31 }]; },
  competing: d => { d.active = [{ id: 77, path: '.github/workflows/qa03.yml' }]; }
})) test('pause before reserve, start or publish - ' + label, () => {
  const d = setup(); d.pause(); d.ready(); change(d);
  assert.throws(d.reserve);
  const live = setup(); live.pause(); live.ready(); live.reserve(); change(live);
  assert.throws(live.check);
  assert.equal(live.writes.length, 0);
});

test('PR 54: renewed QA02 approval cannot release a QA06 pause or restart QA05', () => {
  const d = setup('QA05');
  d.approvals.push(comment(103, d.approvals[0].body, after));
  d.env.QA05_PILOT = head + '/103';
  d.env.GITHUB_EVENT_NAME = 'workflow_run';
  const order = checkOrder(12, d.io.get);
  assert.equal(order.approvalId, 103);
  assert.equal(order.hold, 101);
  assert.throws(d.claim, /QA02/);
  assert.equal(d.refs.length, 0);
  d.approvals.push(comment(104, '/qa06 ende 100', after));
  assert.equal(checkOrder(12, d.io.get).hold, 101);
  d.approvals.push(comment(105, '/qa06 ende 101', after));
  assert.equal(checkOrder(12, d.io.get).hold, undefined);
});
