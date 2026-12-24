import process from 'node:process';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { api, checkOrder } from './qa02.mjs';
import { appScope, authorizePublication, requireMainRules } from './qa08-auth.mjs';

const repo = 'joern211/quiz-platform';
const owner = 330038437;
const sha = /^[a-f0-9]{40}$/;
const maxBytes = 512 * 1024;
function ensure(ok, why) {
  if (!ok) throw Error(why);
}

export function requireSubscription(value) {
  ensure(typeof value === 'string' && value.length > 0 && !/\s/.test(value) &&
    !value.startsWith('sk-ant-api'), 'Abo-Zugang fehlt oder ist ungeeignet');
}

export function verify(env, event, request = api) {
  const { issue, comment } = event;
  ensure(env.QA03_MODE === 'subscription-only' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_REPOSITORY === repo && env.GITHUB_REF === 'refs/heads/main' && sha.test(env.GITHUB_SHA) &&
    env.GITHUB_EVENT_NAME === 'issue_comment' && env.GITHUB_ACTOR_ID === String(owner) &&
    env.GITHUB_TRIGGERING_ACTOR === 'joern211' && event.action === 'created' &&
    event.repository?.full_name === repo && event.sender?.id === owner &&
    issue?.state === 'open' && !issue.pull_request && Number.isSafeInteger(comment?.id) &&
    comment.user?.id === owner && comment.user.type === 'User' &&
    comment.created_at === comment.updated_at, 'Kein zulässiger Start');
  const current = checkOrder(issue.number, request, issue);
  ensure(!current.hold && current.status === 'FREIGEGEBEN' && current.approvalId === comment.id &&
    current.command === comment.body && issue.title.startsWith('[QA02/' + current.paket + '] '),
  'Keine aktuelle Freigabe für dieses Ereignis');
  ensure(request('git/ref/heads/main').object.sha === env.GITHUB_SHA, 'main hat sich geändert');
  if (appScope(env, issue.number)) requireMainRules(request('rules/branches/main'));
  return { number: issue.number, base: env.GITHUB_SHA, digest: current.digest, paket: current.paket,
    approval: comment.id, branch: 'qa03/issue-' + issue.number };
}

function pulls(ctx, request) {
  const rows = request('pulls?state=all&base=main&head=joern211:' + ctx.branch);
  ensure(Array.isArray(rows), 'PR-Abfrage unvollständig');
  return rows;
}

// Creating the ref is atomic. Never claim an existing branch or retry a lost response.
export function claim(ctx, request = api) {
  ensure(pulls(ctx, request).length === 0, 'PR existiert bereits');
  const ref = 'refs/heads/' + ctx.branch;
  const result = request('git/refs', { ref, sha: ctx.base });
  ensure(result.ref === ref && result.object.sha === ctx.base, 'Reservierung nicht bestätigt');
}

function head(ctx, request) {
  return request('git/ref/heads/' + ctx.branch).object.sha;
}

export function validateFiles(files) {
  ensure(Array.isArray(files) && files.length > 0 && files.length <= 60 &&
    Buffer.byteLength(JSON.stringify(files)) <= maxBytes, 'Keine oder zu viele Änderungen');
  const names = new Set();
  for (const { path, content } of files) {
    ensure(typeof path === 'string' && path.length < 240 &&
      /^(?:docs\/(?:[\w-]+\/)*[\w.-]+\.md|(?:apps\/(?:server|web)|packages\/[\w-]+)\/src\/(?:[\w-]+\/)*[\w.-]+\.(?:ts|tsx|css))$/.test(path) &&
      !path.includes('/.') && !names.has(path.toLowerCase()), 'Pfad außerhalb der Freigabe');
    names.add(path.toLowerCase());
    ensure(typeof content === 'string' && !content.includes('\0') &&
      !/(?:sk-ant-|github_pat_|gh[pousr]_[A-Za-z0-9]{20}|-----BEGIN [A-Z ]*PRIVATE KEY)/.test(content),
    'Unzulässiger Dateiinhalt');
  }
  return files;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
export function collect(base) {
  ensure(git('rev-parse', 'HEAD').trim() === base, 'Lokaler Stand wurde verändert');
  const names = new Set([...git('diff', '--name-only', '--no-renames', '-z', base).split('\0'),
    ...git('ls-files', '-o', '--exclude-standard', '-z').split('\0')].filter(Boolean));
  return validateFiles([...names].map(path => {
    const stat = lstatSync(path);
    ensure(stat.isFile() && !(stat.mode & 0o111) && stat.size <= maxBytes, 'Keine reguläre Textdatei');
    return { path, content: readFileSync(path, 'utf8') };
  }));
}

// Keep the raw API error private. The diagnostics expose only fixed labels,
// an allowlisted HTTP code and a revision that the ref update confirmed.
function failureKind(error, step) {
  const err = typeof error?.stderr === 'string' || Buffer.isBuffer(error?.stderr)
    ? String(error.stderr) : '';
  if (step === 'Draft-PR erstellen' &&
      /GitHub Actions is not permitted to create or approve pull requests/i.test(err))
    return 'PR-Erstellung durch GitHub Actions nicht erlaubt';
  const http = /\(HTTP (401|403|404|409|422|429|500|502|503|504)\)/.exec(err);
  if (http) return 'GitHub HTTP ' + http[1];
  if (error?.code === 'ETIMEDOUT') return 'Zeitüberschreitung';
  return 'Fehlerursache nicht bestätigt';
}

export class PublishFailure extends Error {
  constructor(step, ctx, saved, cause) {
    super('QA03 · ' + step + ' · ' + failureKind(cause, step), { cause });
    this.issue = Number.isSafeInteger(ctx.number) && ctx.number > 0 ? ctx.number : null;
    this.saved = sha.test(saved ?? '') ? saved : null;
  }
}

export function publishDiagnostic(error) {
  if (!(error instanceof PublishFailure)) return '';
  const lines = [error.message];
  if (error.issue && error.saved) {
    const branch = 'qa03/issue-' + error.issue;
    lines.push('Branch zum Zeitpunkt der Speicherung bestätigt: ' + branch + ' · ' + error.saved,
      'Vor einem neuen PR aktuellen Auftrag, Basis, Branch und vorhandene PRs prüfen.',
      'Gesicherter Commit: https://github.com/' + repo + '/commit/' + error.saved,
      'Branch: https://github.com/' + repo + '/tree/' + branch);
  } else {
    lines.push('Keine bestätigte neue Branch-Revision; Live-Stand prüfen.');
  }
  lines.push('Kein automatischer Neustart und keine wiederholte PR-Erstellung.');
  return lines.join('\n');
}

export function publish(ctx, data, recheck, request = api, expectedApp = null) {
  let step = 'Ergebnis prüfen', saved = null;
  try {
    ensure(data.digest === ctx.digest && data.approval === ctx.approval && data.base === ctx.base,
      'Fremder Arbeitsstand');
    const files = validateFiles(data.files);
    const guard = expected => {
      const now = recheck(expected);
      ensure(now.digest === ctx.digest && now.approval === ctx.approval && now.base === ctx.base &&
        now.number === ctx.number && head(ctx, request) === expected, 'Freigabe oder Branch hat sich geändert');
    };
    step = 'Freigabe vor Veröffentlichung prüfen';
    guard(ctx.base);
    step = 'Vorhandene PRs prüfen und Basis lesen';
    ensure(pulls(ctx, request).length === 0, 'PR inzwischen angelegt');
    const baseTree = request('git/commits/' + ctx.base).tree.sha;
    ensure(sha.test(baseTree), 'Basis fehlt');
    step = 'Tree erstellen';
    const tree = request('git/trees', { base_tree: baseTree,
      tree: files.map(({ path, content }) => ({ path, content, type: 'blob', mode: '100644' })) });
    ensure(sha.test(tree.sha) && tree.sha !== baseTree, 'Keine neue Revision');
    const title = ctx.paket + ' · Auftrag #' + ctx.number;
    const message = title + '\n\nRefs #' + ctx.number + '\nQA02 ' + ctx.digest;
    step = 'Commit erstellen';
    const commit = request('git/commits', { tree: tree.sha, parents: [ctx.base], message });
    ensure(sha.test(commit.sha), 'Kein Commit');
    step = 'Freigabe vor Branch-Update prüfen';
    guard(ctx.base);
    step = 'Branch aktualisieren';
    const updated = request('git/refs/heads/' + ctx.branch, { sha: commit.sha, force: false }, 'PATCH');
    ensure(updated.object.sha === commit.sha, 'Branch nicht bestätigt');
    saved = commit.sha;
    step = 'Freigabe vor PR prüfen';
    guard(commit.sha);
    step = 'Draft-PR erstellen';
    const pr = request('pulls', { title, head: ctx.branch, base: 'main', draft: true,
      body: message + '\n\nClaude-Entwurf. Tests, QA01-Bericht und fachliche Abnahme prüfen. Kein automatischer Merge.' });
    step = 'Draft-PR bestätigen';
    ensure(pr.draft === true && pr.head.sha === commit.sha && Number.isSafeInteger(pr.number) &&
      (!expectedApp || (pr.user?.id === expectedApp.id && pr.user.login === expectedApp.login && pr.user.type === 'Bot')),
      'PR oder App-Identität nicht bestätigt');
    return pr.number;
  } catch (error) {
    throw new PublishFailure(step, ctx, saved, error);
  }
}

function main() {
  const env = process.env;
  const stage = process.argv[2];
  if (stage === 'subscription') return requireSubscription(env.SUBSCRIPTION);
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const check = () => verify(env, event);
  const file = env.RUNNER_TEMP + (stage === 'publish' ? '/qa03-download/qa03.json' : '/qa03.json');
  if (stage === 'collect') {
    ensure(env.CLAUDE_RESULT === 'success', 'Kein erfolgreicher Claude-Abschluss');
    const data = { base: env.GITHUB_SHA, approval: event.comment.id,
      digest: event.comment.body.split(' ').at(-1), files: collect(env.GITHUB_SHA) };
    writeFileSync(file, JSON.stringify(data), { flag: 'wx' });
    return;
  }
  const ctx = check();
  if (stage === 'claim') {
    claim(ctx);
  } else if (stage === 'start') {
    ensure(head(ctx, api) === ctx.base, 'Abweichender Arbeitsbranch');
    const order = JSON.stringify({ number: ctx.number, paket: ctx.paket, digest: ctx.digest,
      title: event.issue.title, body: event.issue.body });
    appendFileSync(env.GITHUB_OUTPUT, 'order=' + order + '\n');
  } else if (stage === 'publish') {
    const stat = lstatSync(file);
    ensure(stat.isFile() && stat.size < maxBytes + 1024, 'Ungültiges Ergebnis');
    const app = authorizePublication(env, ctx.number);
    const number = publish(ctx, JSON.parse(readFileSync(file, 'utf8')), check, api, app);
    appendFileSync(env.GITHUB_STEP_SUMMARY, 'Draft-PR [#' + number + '](https://github.com/' + repo + '/pull/' + number + ')\n');
  } else throw Error('Unbekannter Schritt');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) {
    const diagnostic = publishDiagnostic(error);
    if (diagnostic) {
      process.stderr.write(diagnostic + '\n');
      try {
        if (process.env.GITHUB_STEP_SUMMARY)
          appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## QA03 · Veröffentlichung offen\n\n' + diagnostic + '\n');
      } catch {
        process.stderr.write('Zusammenfassung nicht gespeichert. Log prüfen.\n');
      }
    }
    process.stderr.write('QA03 pausiert. Freigabe, Kontingent, Branch und letzte gesicherte Revision prüfen. Kein automatischer Neustart.\n');
    process.exitCode = 1;
  }
}
