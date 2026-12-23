import { URLSearchParams } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { render, createOrder, checkOrder } from './qa02.mjs';

const order = { paket: 'QA02', titel: 'Übergabe prüfen', ziel: 'Freigaben prüfen',
  umfang: 'Issue vorbereiten', grenzen: 'Kein Start', abnahme: 'Kein Duplikat', tests: 'Offline' };
const time = '2026-10-10T12:00:00Z';
function fixture() {
  const issue = { ...render(order), number: 12, id: 58, state: 'open', updated_at: time,
    html_url: 'https://github.com/joern211/quiz-platform/issues/12' };
  const db = { issue, issues: [], comments: [], events: [], writes: 0 };
  db.request = (path, data) => {
    if (path === 'issues') {
      assert.deepEqual(data, render(order));
      db.writes++;
      db.issues.push(issue);
      return issue;
    }
    assert.equal(data, undefined);
    if (path === 'issues/12') return { ...issue };
    const [route, query] = path.split('?');
    const page = Number(new URLSearchParams(query).get('page'));
    return db[route.split('/').at(-1)].slice((page - 1) * 100, page * 100);
  };
  db.check = () => checkOrder(12, db.request);
  db.comment = (body = db.check().command) => db.comments.push({
    user: { id: 330038437, type: 'User' }, body, created_at: time, updated_at: time
  });
  return db;
}

for (const [field, value] of Object.entries({ paket: 'X/1', titel: '', ziel: 'Zeile\n## Fake',
  grenzen: ' ', tests: '@mention', umfang: 'x'.repeat(1501), abnahme: 'a\u202eb', extra: 'unexpected' })) {
  test('invalid ' + field, () => assert.throws(() => render({ ...order, [field]: value })));
}
test('duplicate run reuses open issue, even on page two', () => {
  const db = fixture();
  db.issues = Array(100).fill({ title: 'other' });
  assert.equal(createOrder(order, db.request).status, 'OFFEN');
  assert.equal(createOrder(order, db.request).number, 12);
  assert.equal(db.writes, 1);
});
test('existing closed, different or duplicate packages block creation', () => {
  const db = fixture();
  db.issues = [db.issue];
  assert.throws(() => createOrder({ ...order, ziel: 'anderes Ziel' }, db.request));
  db.issue.state = 'closed';
  assert.throws(() => createOrder(order, db.request));
  db.issues.push(db.issue);
  assert.throws(() => createOrder(order, db.request));
  assert.equal(db.writes, 0);
});
test('no repeat write after a lost response', () => {
  const db = fixture();
  assert.throws(() => createOrder(order, (...args) => {
    const result = db.request(...args);
    if (args[1]) throw Error('timeout');
    return result;
  }));
  assert.equal(createOrder(order, db.request).status, 'OFFEN');
  assert.equal(db.writes, 1);
});
test('owner can approve, pause and approve again across pages', () => {
  const db = fixture();
  db.comment();
  assert.equal(db.check().status, 'FREIGEGEBEN');
  db.comments.push(...Array(99).fill({ body: 'other' }));
  db.comment('/qa02 pause');
  assert.equal(db.check().status, 'PAUSIERT');
  db.comment();
  assert.equal(db.check().status, 'FREIGEGEBEN');
  assert.equal(db.writes, 0);
});
test('a foreign user or bot cannot approve', () => {
  const db = fixture();
  db.comment();
  db.comments[0].user.id = 1;
  db.comment();
  db.comments[1].user.type = 'Bot';
  assert.equal(db.check().status, 'OFFEN');
});
test('edited approvals and partial commands fail closed', () => {
  const db = fixture();
  db.comment();
  db.comments[0].updated_at = '2026-10-11T00:00:00Z';
  assert.equal(db.check().status, 'PAUSIERT');
  db.comment(db.check().command + ' more');
  assert.equal(db.check().status, 'PAUSIERT');
});
test('title or scope changes invalidate approval', () => {
  const db = fixture();
  db.comment();
  db.issue.title += ' geändert';
  assert.equal(db.check().status, 'PAUSIERT');
  Object.assign(db.issue, render({ ...order, umfang: 'mehr' }));
  assert.equal(db.check().status, 'PAUSIERT');
});
test('closed or reopened issues cannot inherit approval', () => {
  const db = fixture();
  db.comment();
  db.issue.state = 'closed';
  assert.equal(db.check().status, 'GESCHLOSSEN');
  db.issue.state = 'open';
  db.events.push({ event: 'reopened', created_at: time });
  assert.equal(db.check().status, 'PAUSIERT');
});
test('a PR, unrelated issue or wrong repository is rejected', () => {
  for (const change of [{ pull_request: {} }, { body: 'hello' }, { html_url: 'https://example.com' }]) {
    const db = fixture();
    Object.assign(db.issue, change);
    assert.throws(db.check);
  }
});
test('concurrent changes and failed reads never return approval', () => {
  const db = fixture();
  db.comment();
  assert.throws(() => checkOrder(12, path => {
    if (path.includes('/comments')) db.issue.state = 'closed';
    return db.request(path);
  }));
  assert.throws(() => checkOrder(12, path => {
    if (path.includes('/comments')) throw Error('offline');
    return db.request(path);
  }));
});
test('dispatch preview works offline, untrusted create fails before gh', () => {
  const run = mode => spawnSync(process.execPath, ['scripts/qa02.mjs', mode], {
    env: { QA_ORDER: JSON.stringify({ ...order, aktion: mode === 'create' ? 'Erstellen' : 'Vorschau' }), PATH: '' }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(run('preview').stdout), render(order));
  const result = run('create');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Eigentümer/);
});
test('a renamed title cannot cause a second issue', () => {
  const db = fixture();
  db.issues = [{ ...db.issue, title: 'renamed' }];
  assert.throws(() => createOrder(order, db.request));
  assert.equal(db.writes, 0);
});
test('a simultaneous pause cancels a release even within the same second', () => {
  const db = fixture();
  db.comment();
  assert.throws(() => checkOrder(12, path => {
    if (path.includes('/events')) db.comment('/qa02 pause');
    return db.request(path);
  }), /Kommentare/);
});
