import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import process from 'node:process';

const repo = 'joern211/quiz-platform';
const owner = 330038437;
const fields = { ziel: 'Ziel', umfang: 'Umsetzung', grenzen: 'Ausgeschlossen', abnahme: 'Abnahmekriterien', tests: 'Tests' };
const marker = id => '<!-- qa02:v1 ' + id + ' -->';
const idPattern = /^[A-Z][A-Z0-9-]{1,29}$/;
const rules = 'AGENTS.md und CLAUDE.md beachten. Nur dieses Paket bearbeiten. Änderungen und Tests im Draft-PR dokumentieren, Issue verlinken. Bei Limits pausieren. Kein Merge.';
const notice = 'Freigabe separat über QA02 prüfen. Ein offenes Issue allein ist kein Arbeitsauftrag.';

function requireValid(condition, message) {
  if (!condition) throw Error(message);
}

export function render(order) {
  requireValid(order && typeof order === 'object' && typeof order.paket === 'string' &&
    idPattern.test(order.paket), 'Ungültige Paketkennung');
  const keys = ['titel', ...Object.keys(fields)];
  requireValid(Object.keys(order).length === keys.length + 1, 'Falsche Anzahl an Feldern');
  for (const key of keys) {
    const value = order[key];
    requireValid(typeof value === 'string' && value.trim() === value && value.length > 0 &&
      value.length <= (key === 'titel' ? 100 : 1500) &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>@]/u.test(value), 'Ungültiges Feld ' + key);
  }
  const title = '[QA02/' + order.paket + '] ' + order.titel;
  const body = [marker(order.paket), notice, ...Object.entries(fields).map(([key, heading]) =>
    '## ' + heading + '\n' + order[key]), '## Übergabe\n' + rules].join('\n\n');
  return { title, body };
}

function parseIssue(issue) {
  const match = /^\[QA02\/([A-Z0-9-]+)\] (.+)$/.exec(issue.title);
  requireValid(!issue.pull_request && match && issue.body?.startsWith(marker(match[1])), 'Kein QA02-Issue');
  const order = { paket: match[1], titel: match[2] };
  const sections = issue.body.split('\n\n');
  Object.keys(fields).forEach((key, i) => { order[key] = sections[i + 2]?.split('\n')[1]; });
  const expected = render(order);
  requireValid(issue.title === expected.title && issue.body === expected.body, 'Geändertes Auftragsformat');
  return order;
}

// Use a fixed repository, argument arrays and stdin. No issue content enters a shell.
export function api(path, payload, method = 'POST') {
  const args = ['api', '--hostname', 'github.com', 'repos/' + repo + '/' + path];
  if (payload) args.push('--method', method, '--input', '-');
  return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', input: JSON.stringify(payload),
    timeout: 30000, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }));
}

function* pages(request, path) {
  for (let page = 1; page <= 100; page++) {
    const rows = request(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    requireValid(Array.isArray(rows), 'Unvollständige GitHub-Antwort');
    yield* rows;
    if (rows.length < 100) return;
  }
  throw Error('Seitenlimit erreicht. Manuell prüfen.');
}

export function createOrder(order, request = api) {
  const draft = render(order);
  const prefix = '[QA02/' + order.paket + ']';
  const matches = [...pages(request, 'issues?state=all&sort=created&direction=asc')]
    .filter(row => !row.pull_request && (row.title.startsWith(prefix) || row.body?.startsWith(marker(order.paket))));
  requireValid(matches.length <= 1, 'Mehrere Issues für dieses Paket');
  const issue = matches[0] ?? request('issues', draft);
  requireValid(issue.title === draft.title && issue.body === draft.body && issue.state === 'open',
    'Paket bereits vergeben, geschlossen oder geändert. Vorhandenes Issue prüfen.');
  return checkOrder(issue.number, request, draft);
}

export function checkOrder(number, request = api, expected) {
  requireValid(Number.isSafeInteger(number) && number > 0, 'Ungültige Issue-Nummer');
  const path = 'issues/' + number;
  const issue = request(path);
  const order = parseIssue(issue);
  requireValid(issue.number === number && issue.html_url === 'https://github.com/' + repo + '/' + path &&
    (!expected || (issue.title === expected.title && issue.body === expected.body)), 'Falscher Auftrag');
  const digest = createHash('sha256').update(JSON.stringify([repo, number, issue.title, issue.body])).digest('hex');
  const command = '/qa02 freigeben ' + digest;
  const comments = [...pages(request, path + '/comments')];
  const last = comments.filter(c => c.user?.id === owner && c.user.type === 'User' &&
    /^\/qa02(?:\s|$)/.test(c.body?.trim())).at(-1);
  let status = 'OFFEN';
  if (issue.state !== 'open') status = 'GESCHLOSSEN';
  else if (last) {
    status = 'PAUSIERT';
    if (last.body.trim() === command && last.created_at && last.created_at === last.updated_at) {
      const events = [...pages(request, path + '/events')];
      const invalidated = events.some(e => ['closed', 'reopened', 'renamed', 'transferred'].includes(e.event)
        && !(Date.parse(e.created_at) < Date.parse(last.created_at)));
      if (!invalidated && Number.isFinite(Date.parse(last.created_at))) status = 'FREIGEGEBEN';
    }
  }
  if (status === 'FREIGEGEBEN') {
    const confirmed = [...pages(request, path + '/comments')];
    requireValid(JSON.stringify(comments) === JSON.stringify(confirmed), 'Kommentare inzwischen geändert');
  }
  const current = request(path);
  requireValid(['id', 'number', 'title', 'body', 'state', 'updated_at', 'html_url']
    .every(key => issue[key] === current[key]), 'Issue während der Prüfung geändert');
  // A QA06 hold cannot grant QA02 approval. A ready signal alone never lifts it.
  const hold = comments.slice(comments.lastIndexOf(last) + 1).filter(c =>
    c.user?.id === owner && c.user.type === 'User' && /^\/qa06\s+pause(?:\s|$)/.test(c.body?.trim())).at(-1);
  const released = hold && comments.slice(comments.lastIndexOf(hold) + 1).some(c =>
    c.user?.id === owner && c.user.type === 'User' && c.created_at && c.created_at === c.updated_at &&
    c.body === '/qa06 ende ' + hold.id);
  return { ...(hold && !released ? { hold: hold.id || -1 } : {}), status, paket: order.paket, number, url: issue.html_url, command, digest,
    ...(status === 'FREIGEGEBEN' ? { approvalId: last.id } : {}) };
}

function main() {
  const [, , mode, arg] = process.argv;
  let result;
  if (mode === 'check') {
    requireValid(/^[1-9][0-9]*$/.test(arg), 'Issue-Nummer fehlt');
    result = checkOrder(Number(arg));
  } else {
    const order = JSON.parse(process.env.QA_ORDER);
    requireValid(order?.aktion === (mode === 'create' ? 'Erstellen' : 'Vorschau'), 'Falsche Aktion');
    delete order.aktion;
    if (mode === 'preview') result = render(order);
    else {
      requireValid(mode === 'create' && process.env.GITHUB_REPOSITORY === repo &&
        process.env.GITHUB_REF === 'refs/heads/main' && process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
        process.env.GITHUB_ACTOR_ID === String(owner) && process.env.GITHUB_TRIGGERING_ACTOR === 'joern211',
      'Erstellung nur über den Eigentümer auf main');
      result = createOrder(order);
    }
  }
  process.stdout.write(JSON.stringify(result) + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) {
    const summary = mode === 'preview'
      ? '## Vorschau\n\n    ' + (result.title + '\n\n' + result.body).replaceAll('\n', '\n    ')
      : '## ' + result.paket + ' · ' + result.status + '\n\n[Issue #' + result.number + '](' + result.url +
        ')\n\nNach Prüfung als eigenen Kommentar einfügen\n\n    ' + result.command + '\n\nPause\n\n    /qa02 pause';
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) {
    process.stderr.write((error.code || error.status || error instanceof SyntaxError
      ? 'GitHub-Abfrage oder Eingabe fehlgeschlagen. Kein gültiger Status.' : error.message) + '\n');
    process.exitCode = 1;
  }
}
