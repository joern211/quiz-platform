import { Buffer } from 'node:buffer';
import { claim, inspect, publish } from './qa05.mjs';
import assert from 'node:assert/strict';
import { fixture, head, base, other, codex, formal, note } from './qa04.fixture.mjs';
import { evidence } from './qa05-evidence.mjs';

const path = 'apps/web/src/app.ts';
const log = '##[group]Run pnpm --filter @quiz/web test\n##[endgroup]\n FAIL  src/app.test.ts > rejects invalid input\nAssertionError: expected 1 to be 0\n Tests  1 failed | 10 passed';
function setup(review = false) {
  const d = fixture();
  d.jobs.forEach((j, i) => Object.assign(j, { id: 21 + i, run_id: 30, run_attempt: 1 }));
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

export { pilot, setup, path, log };
