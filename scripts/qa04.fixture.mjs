import assert from 'node:assert/strict';
import { render, checkOrder } from './qa02.mjs';
import { dispatch } from './qa04.mjs';

export const repo = 'joern211/quiz-platform';
export const origin = { full_name: repo };
export const head = 'a'.repeat(40), base = 'b'.repeat(40), other = 'c'.repeat(40);
export const owner = { id: 330038437, type: 'User' };
export const bot = { id: 41898282, type: 'Bot', login: 'github-actions[bot]' };
export const codex = { id: 199175422, type: 'Bot', login: 'chatgpt-codex-connector[bot]' };
export const time = '2026-12-01T10:00:00Z';
export const formal = { id: 71, user: codex, state: 'COMMENTED', submitted_at: time, commit_id: head };
export const note = { id: 72, user: codex, original_commit_id: head, pull_request_review_id: 71 };
export function fixture() {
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

