import test from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { render, checkOrder } from './qa02.mjs';
import { claim, verify, publish, validateFiles, PublishFailure, publishDiagnostic } from './qa03.mjs';

const repo = 'joern211/quiz-platform';
const base = 'a'.repeat(40);
const next = 'b'.repeat(40);
const path = 'docs/example.md';
const files = [{ path, content: 'Beispiel' }];
const owner = { id: 330038437, type: 'User' };
const time = '2026-12-01T10:00:00Z';
const branch = 'qa03/issue-12';
function setup() {
  const issue = { ...render({ paket: 'QA03-CHECK', titel: 'Test', ziel: 'Abnahme', umfang: 'Doku',
    grenzen: 'Keine Produktänderung', abnahme: 'Ein Entwurf', tests: 'Offline' }),
  html_url: 'https://github.com/' + repo + '/issues/12', id: 700, number: 12, state: 'open', updated_at: time };
  const db = { issue, comments: [], prs: [], main: base, writes: [] };
  const request = (route, payload, method = 'POST') => {
    if (payload) db.writes.push(route);
    if (route === 'issues/12') return { ...issue };
    if (route.startsWith('issues/12/comments?')) return [...db.comments];
    if (route.startsWith('issues/12/events?')) return [];
    if (route === 'git/ref/heads/main') return { object: { sha: db.main } };
    if (route === 'git/ref/heads/' + branch) return { object: { sha: db.head } };
    if (route.startsWith('pulls?')) return db.prs;
    if (route === 'git/refs') {
      if (db.head) throw Error('existing ref');
      assert.deepEqual(payload, { ref: 'refs/heads/' + branch, sha: base });
      db.head = base;
      return { ref: payload.ref, object: { sha: base } };
    }
    if (route === 'git/commits/' + base) return { tree: { sha: 'c'.repeat(40) } };
    if (route === 'git/trees') return { sha: 'd'.repeat(40) };
    if (route === 'git/commits') {
      assert.deepEqual(payload.parents, [base]);
      return { sha: next };
    }
    if (route === 'git/refs/heads/' + branch) {
      assert.equal(method, 'PATCH');
      assert.deepEqual(payload, { sha: next, force: false });
      db.head = next;
      return { object: { sha: db.head } };
    }
    if (route === 'pulls') {
      assert.equal(payload.head, branch);
      assert.equal(payload.base, 'main');
      assert.equal(payload.draft, true);
      assert.match(payload.body, /Refs #12/);
      db.prs.push(payload);
      return { number: 13, draft: true, head: { sha: next } };
    }
    throw Error('unexpected route ' + route);
  };
  const comment = { id: 42, user: { ...owner }, created_at: time, updated_at: time,
    body: checkOrder(12, request).command };
  db.comments.push(comment);
  const event = { action: 'created', sender: owner, repository: { full_name: repo },
    issue: { ...issue }, comment: { ...comment, user: { ...owner } } };
  const env = { QA03_MODE: 'subscription-only', GITHUB_RUN_ATTEMPT: '1', GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'issue_comment', GITHUB_SHA: base, GITHUB_REPOSITORY: repo,
    GITHUB_ACTOR_ID: String(owner.id), GITHUB_TRIGGERING_ACTOR: 'joern211' };
  const check = () => verify(env, event, request);
  const ctx = check();
  const data = { ...ctx, files };
  return { db, request, event, env, check, ctx, data };
}

for (const [name, change] of Object.entries({
  disabled: x => { x.env.QA03_MODE = ''; },
  rerun: x => { x.env.GITHUB_RUN_ATTEMPT = '2'; },
  fork: x => { x.env.GITHUB_REPOSITORY = 'another/repo'; },
  topic: x => { x.env.GITHUB_REF = 'refs/heads/topic'; },
  bot: x => { x.event.comment.user.type = 'Bot'; },
  foreign: x => { x.event.comment.user.id = 1; },
  edited: x => { x.event.action = 'edited'; },
  pr: x => { x.event.issue.pull_request = {}; },
  closed: x => { x.db.issue.state = 'closed'; },
  changed: x => { x.db.issue.title += ' geändert'; },
  wrongId: x => { x.event.issue.number = 999; },
  wrongDigest: x => { x.event.comment.body += 'a'; },
  newerApproval: x => { x.db.comments.push({ ...x.event.comment, id: 43 }); },
  paused: x => { x.db.comments.push({ ...x.event.comment, id: 43, body: '/qa02 pause' }); },
  mainMoved: x => { x.db.main = next; }
})) {
  test('refuse ' + name + ' before a write', () => {
    const x = setup();
    change(x);
    assert.throws(x.check);
    assert.deepEqual(x.db.writes, []);
  });
}

test('one claim, one fast-forward, one linked draft even after duplicate delivery', () => {
  const { ctx, check, request, db, data } = setup();
  claim(ctx, request);
  assert.throws(() => claim(ctx, request), /existing ref/);
  assert.equal(publish(ctx, data, check, request), 13);
  assert.throws(() => claim(ctx, request));
  assert.throws(() => publish(ctx, data, check, request));
  assert.equal(db.prs.length, 1);
});
test('lost reservation response leaves a lock for manual recovery', () => {
  const { ctx, request, db } = setup();
  assert.throws(() => claim(ctx, (...args) => {
    const result = request(...args);
    if (args[1]) throw Error('timeout');
    return result;
  }), /timeout/);
  assert.equal(db.head, base);
  assert.throws(() => claim(ctx, request));
});
for (const stage of [1, 2, 3]) {
  test('revocation at check ' + stage + ' prevents all later publication', () => {
    const { ctx, request, db, data, check, event } = setup();
    claim(ctx, request);
    let count = 0;
    assert.throws(() => publish(ctx, data, () => {
      if (++count === stage) db.comments.push({ ...event.comment, id: 43, body: '/qa02 pause' });
      return check();
    }, request), /Freigabe/);
    assert.equal(db.head, stage === 3 ? next : base);
    assert.equal(db.prs.length, 0);
  });
}
test('mismatched result or changed branch never reaches the publisher', () => {
  const { ctx, request, db, data, check } = setup();
  claim(ctx, request);
  for (const change of [{ digest: 'bad' }, { approval: 999 }, { base: next }]) {
    assert.throws(() => publish(ctx, { ...data, ...change }, check, request));
  }
  db.head = next;
  assert.throws(() => publish(ctx, data, check, request));
  assert.deepEqual(db.writes, ['git/refs']);
});
test('reject executable infrastructure, traversal, secrets, duplicates and oversized data', () => {
  for (const file of ['.github/workflows/write.yml', 'scripts/qa03.mjs', '../docs/file.md', 'docs/../a.md',
    'apps/server/src/.env', 'docs/a.md\n', 'packages/abc/src/foo.sh']) {
    assert.throws(() => validateFiles([{ path: file, content: 'x' }]));
  }
  for (const content of ['a\0b', 'x'.repeat(530000), 'sk-ant-' + 'example']) {
    assert.throws(() => validateFiles([{ path, content }]));
  }
  assert.throws(() => validateFiles([]));
  assert.throws(() => validateFiles([...files, ...files]));
});

test('collect only completed local changes and never run generated code', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'qa03-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  try {
    const { event, ctx } = setup();
    git('init', '-q');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'base');
    mkdirSync(resolve(dir, 'docs'));
    writeFileSync(resolve(dir, path), 'Beispiel');
    writeFileSync(resolve(dir, '.git/event'), JSON.stringify(event));
    const collect = result => spawnSync(process.execPath, [resolve('scripts/qa03.mjs'), 'collect'], {
      cwd: dir, env: { PATH: process.env.PATH, GITHUB_SHA: git('rev-parse', 'HEAD').trim(),
        CLAUDE_RESULT: result, RUNNER_TEMP: dir, GITHUB_EVENT_PATH: resolve(dir, '.git/event') }
    });
    for (const result of ['failure', 'cancelled', 'limit', '']) assert.equal(collect(result).status, 1);
    assert.equal(collect('success').status, 0);
    const data = JSON.parse(readFileSync(resolve(dir, 'qa03.json'), 'utf8'));
    assert.equal(data.digest, ctx.digest);
    assert.deepEqual(data.files, files);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('a missing subscription or API key stops the job without printing credentials', () => {
  for (const token of ['', ' ', 'sk-ant-api03-example']) {
    const run = spawnSync(process.execPath, ['scripts/qa03.mjs', 'subscription'], {
      env: { SUBSCRIPTION: token }, encoding: 'utf8'
    });
    assert.equal(run.status, 1);
    assert.doesNotMatch(run.stderr + run.stdout, /sk-ant-api/);
  }
});

test('PR permission failure identifies the confirmed commit without leaking raw API data', () => {
  const { ctx, check, request, db, data } = setup();
  claim(ctx, request);
  let prAttempts = 0;
  assert.throws(() => publish(ctx, data, check, (route, payload, method) => {
    if (route === 'pulls' && payload) {
      prAttempts++;
      throw Object.assign(Error('private payload ABC123'), {
        stderr: 'gh: GitHub Actions is not permitted to create or approve pull requests (HTTP 403) private token ABC123'
      });
    }
    return request(route, payload, method);
  }), error => {
    assert.ok(error instanceof PublishFailure);
    assert.equal(error.saved, next);
    const diagnostic = publishDiagnostic(error);
    assert.match(diagnostic, /Draft-PR erstellen.*nicht erlaubt/);
    assert.ok(diagnostic.includes('qa03/issue-12') && diagnostic.includes(next));
    assert.match(diagnostic, /vorhandene PRs prüfen/);
    assert.doesNotMatch(diagnostic, /ABC123|private payload|private token/);
    return true;
  });
  assert.equal(db.head, next);
  assert.equal(prAttempts, 1);
  assert.equal(db.prs.length, 0);
});

test('lost branch update response does not claim that a revision was confirmed', () => {
  const { ctx, check, request, db, data } = setup();
  claim(ctx, request);
  assert.throws(() => publish(ctx, data, check, (route, payload, method) => {
    const row = request(route, payload, method);
    if (route === 'git/refs/heads/' + branch && payload)
      throw Object.assign(Error('private detail'), { code: 'ETIMEDOUT' });
    return row;
  }), error => {
    const diagnostic = publishDiagnostic(error);
    assert.match(diagnostic, /Branch aktualisieren.*Zeitüberschreitung/);
    assert.match(diagnostic, /Keine bestätigte neue Branch-Revision/);
    assert.ok(!diagnostic.includes(next));
    assert.doesNotMatch(diagnostic, /private detail/);
    return true;
  });
  assert.equal(db.head, next);
  assert.equal(db.prs.length, 0);
});

test('lost or invalid PR response stops without issuing another creation', () => {
  for (const invalid of [false, true]) {
    const { ctx, check, request, db, data } = setup();
    claim(ctx, request);
    assert.throws(() => publish(ctx, data, check, (route, payload, method) => {
      const row = request(route, payload, method);
      if (route === 'pulls' && payload) {
        if (invalid) return { ...row, draft: false };
        throw Object.assign(Error('private trace'), { stderr: 'gh: server error (HTTP 503)' });
      }
      return row;
    }), error => {
      const diagnostic = publishDiagnostic(error);
      assert.match(diagnostic, invalid ? /Draft-PR bestätigen/ : /Draft-PR erstellen.*HTTP 503/);
      assert.ok(diagnostic.includes(next));
      assert.doesNotMatch(diagnostic, /private trace/);
      return true;
    });
    assert.equal(db.prs.length, 1);
    assert.equal(db.writes.filter(path => path === 'pulls').length, 1);
  }
});

test('approval revoked after storage identifies the saved commit but offers no automatic continuation', () => {
  const { ctx, request, db, data, check, event } = setup();
  claim(ctx, request);
  let count = 0;
  assert.throws(() => publish(ctx, data, () => {
    if (++count === 3) db.comments.push({ ...event.comment, id: 43, body: '/qa02 pause' });
    return check();
  }, request), error => {
    const diagnostic = publishDiagnostic(error);
    assert.match(diagnostic, /Freigabe vor PR prüfen/);
    assert.ok(diagnostic.includes(next));
    assert.match(diagnostic, /Kein automatischer Neustart/);
    return true;
  });
  assert.equal(db.prs.length, 0);
});
