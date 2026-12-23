import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { api, checkOrder } from './qa02.mjs';

const repo = 'joern211/quiz-platform';
const ci = 'actions/workflows/ci.yml';
const sha = /^[a-f0-9]{40}$/;
export const codex = x => x.user?.id === 199175422 && x.user.type === 'Bot' &&
  x.user.login === 'chatgpt-codex-connector[bot]';
export const ownBot = x => x.user?.id === 41898282 && x.user.login === 'github-actions[bot]' && x.user.type === 'Bot';
const marker = (pr, head, base) => '<!-- qa04:v1 ' + pr + ' ' + head + ' ' + base + ' -->';
function guard(ok, message) {
  if (!ok) throw Error(message);
}

// A general comment, a reaction or a quota notice cannot attest to a commit.
export function evidence(pr, head, base, reviews, inline, comments) {
  guard(Number.isSafeInteger(pr) && pr > 0 && sha.test(head) && sha.test(base) &&
    [reviews, inline, comments].every(Array.isArray), 'Fehlende Review-Daten');
  const current = reviews.filter(r => codex(r) && r.commit_id === head);
  const links = [];
  for (const review of current) {
    if (!Number.isSafeInteger(review.id) || !Number.isFinite(Date.parse(review.submitted_at))) continue;
    const notes = inline.filter(c => codex(c) && c.original_commit_id === head &&
      c.pull_request_review_id === review.id && Number.isSafeInteger(c.id));
    if (['APPROVED', 'CHANGES_REQUESTED'].includes(review.state) ||
        (review.state === 'COMMENTED' && notes.length)) {
      links.push('https://github.com/' + repo + '/pull/' + pr + '#pullrequestreview-' + review.id);
    }
  }
  if (links.length) return { state: 'REVIEW_BELEGT', links };
  if (current.length || inline.some(c => codex(c) && c.original_commit_id === head))
    return { state: 'OFFEN_UNKLAR', links };
  for (const comment of comments) {
    const body = comment.body ?? '';
    if (ownBot(comment) && body === '@codex review\n\n' + marker(pr, head, base))
      return { state: 'OFFEN_ANGEFRAGT', links };
    if (ownBot(comment) && /^@codex review\n\n<!-- qa04:v1 \d+ [a-f0-9]{40} [a-f0-9]{40} -->$/.test(body)) continue;
    if (/@codex\s+review\b/i.test(body) || codex(comment)) return { state: 'OFFEN_UNKLAR', links };
  }
  return { state: 'OFFEN', links };
}

export function list(get, path, key) {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    const result = get(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    const rows = key ? result[key] : result;
    guard(Array.isArray(rows), 'Unvollständige GitHub-Antwort');
    all.push(...rows);
    if (rows.length < 100) {
      if (key) guard(all.length === result.total_count, 'Unvollständige Liste');
      return all;
    }
  }
  throw Error('Seitenlimit erreicht');
}

export function binding(pr, get, pauseId) {
  const branch = pr.head.ref;
  const text = pr.body ?? '';
  const generated = /^qa03\/issue-([1-9]\d*)$/.exec(branch);
  const refs = [...text.matchAll(/^Refs #(\d+)\s*$/gm)];
  const digests = [...text.matchAll(/^QA02(?:-Prüfsumme)? `?([0-9a-f]{64})`?\s*$/gm)];
  if (!generated && !ownBot(pr) && !/QA02|Refs #/i.test(text) && !/^qa0[234]\//.test(branch)) return null;
  guard(refs.length === 1 && digests.length === 1 && (!ownBot(pr) || generated) &&
    (!generated || generated[1] === refs[0][1]), 'QA02-Verknüpfung unklar');
  const checked = checkOrder(Number(refs[0][1]), get);
  guard(checked.hold === pauseId && checked.status === 'FREIGEGEBEN' && checked.digest === digests[0][1] &&
    (!generated || pr.title === checked.paket + ' · Auftrag #' + checked.number),
  'Keine aktuelle QA02-Freigabe');
  return checked;
}

export function checkedJobs(run, pr, get, conclusion) {
  const head = pr.head.sha, base = pr.base.sha;
  guard(run.event === 'pull_request' && run.path === '.github/workflows/ci.yml' &&
    run.repository?.full_name === repo && run.head_repository?.full_name === repo &&
    run.status === 'completed' && run.conclusion === conclusion && run.head_sha === head &&
    run.head_branch === pr.head.ref && run.display_title === 'CI PR ' + pr.number + ' ' + head + ' ' + base,
  'CI-Ergebnis unpassend oder veraltet');
  const mapped = run.pull_requests;
  guard(Array.isArray(mapped) && (mapped.length === 0 || (mapped.length === 1 &&
    mapped[0].number === pr.number && mapped[0].head.sha === head && mapped[0].base.sha === base)),
  'Widersprüchliche PR-Zuordnung');
  const runs = list(get, ci + '/runs?event=pull_request&head_sha=' + head, 'workflow_runs');
  const latest = runs.filter(r => r.head_branch === pr.head.ref).sort((a, b) => b.id - a.id)[0];
  guard(latest?.id === run.id && latest.run_attempt === run.run_attempt &&
    latest.status === 'completed' && latest.conclusion === conclusion, 'Neuerer oder offener CI-Lauf');
  const jobs = list(get, 'actions/runs/' + run.id + '/jobs?filter=latest', 'jobs');
  // Inspect metadata only. Never fetch a PR checkout, executable or artifact into the runner.
  for (const path of ['.github/workflows/ci.yml', 'scripts/qa01.mjs']) {
    const trusted = get('contents/' + path + '?ref=' + base);
    const proposed = get('contents/' + path + '?ref=' + head);
    guard(trusted.type === 'file' && proposed.type === 'file' && sha.test(trusted.sha) &&
      proposed.sha === trusted.sha, 'CI-Definition geändert. Manuelle Prüfung erforderlich');
  }
  return jobs;
}

export function checkCI(run, pr, get) {
  const jobs = checkedJobs(run, pr, get, 'success');
  for (const [name, step] of [['CI', 'Web tests'], ['E2E', 'Run Chromium E2E suite'], ['QA01', 'Record actual outcomes']]) {
    const found = jobs.filter(j => j.name === name);
    guard(found.length === 1 && found[0].head_sha === pr.head.sha && found[0].status === 'completed' &&
      found[0].conclusion === 'success' && found[0].steps.some(s => s.name === step && s.conclusion === 'success'),
    'Unvollständige Prüfungen');
  }
  return jobs;
}

export function inspect(env, event, get = api) {
  const source = event.workflow_run;
  guard(env.GITHUB_REPOSITORY === repo && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_EVENT_NAME === 'workflow_run' && env.GITHUB_RUN_ATTEMPT === '1' &&
    event.action === 'completed' && source.event === 'pull_request' && source.conclusion === 'success' &&
    source.head_repository?.full_name === repo && Number.isSafeInteger(source.id), 'Kein zulässiges Ereignis');
  const run = get('actions/runs/' + source.id);
  const match = /^CI PR ([1-9]\d*) ([a-f0-9]{40}) ([a-f0-9]{40})$/.exec(run.display_title);
  guard(match && run.id === source.id && source.head_sha === run.head_sha &&
    source.run_attempt === run.run_attempt && source.display_title === run.display_title &&
    run.workflow_id === get(ci).id, 'CI-Nachweis fehlt');
  const number = Number(match[1]);
  guard(Number.isSafeInteger(number), 'Ungültige PR-Nummer');
  const pr = get('pulls/' + number);
  guard(pr.number === number && pr.state === 'open' && !pr.merged &&
    pr.head.repo?.full_name === repo && pr.base.repo?.full_name === repo && pr.base.ref === 'main' &&
    pr.base.sha === env.GITHUB_SHA && pr.base.sha === match[3] && pr.head.sha === match[2] &&
    ((pr.user?.id === 330038437 && pr.user.type === 'User') || ownBot(pr)), 'PR nicht berechtigt');
  checkCI(run, pr, get);
  const order = binding(pr, get);
  const report = evidence(number, pr.head.sha, pr.base.sha,
    list(get, 'pulls/' + number + '/reviews'), list(get, 'pulls/' + number + '/comments'),
    list(get, 'issues/' + number + '/comments'));
  return { number, head: pr.head.sha, base: pr.base.sha, order, ...report };
}

export function dispatch(env, event, request = api) {
  const first = inspect(env, event, request);
  if (first.state !== 'OFFEN') return first;
  if (env.QA04_PR && env.QA04_PR !== String(first.number)) return { ...first, state: 'OFFEN' };
  if (env.QA04_MODE !== 'github-comment') return { ...first, state: 'MANUELL' };
  const id = Number(env.GITHUB_RUN_ID);
  const title = 'QA04 auto success ' + event.workflow_run.display_title;
  // Serialized workflow plus an earlier-run check: even a lost POST response is not retried.
  const history = list(request, 'actions/workflows/qa04.yml/runs?event=workflow_run', 'workflow_runs');
  guard(history.some(r => r.id === id && r.display_title === title), 'Eigener Lauf nicht nachweisbar');
  if (history.some(r => r.id < id && r.display_title === title)) return { ...first, state: 'OFFEN_VORLAUF' };
  const last = inspect(env, event, request);
  guard(JSON.stringify(first) === JSON.stringify(last), 'Stand während der Prüfung geändert');
  const pr = request('pulls/' + last.number);
  guard(JSON.stringify(binding(pr, request)) === JSON.stringify(last.order),
    'Auftrag inzwischen geändert');
  guard(pr.state === 'open' && pr.head.sha === last.head && pr.base.sha === last.base &&
    pr.head.repo?.full_name === repo && pr.base.ref === 'main' && pr.base.repo?.full_name === repo &&
    pr.number === last.number, 'PR inzwischen geändert');
  const body = '@codex review\n\n' + marker(last.number, last.head, last.base);
  const response = request('issues/' + last.number + '/comments', { body });
  guard(ownBot(response) && response.body === body, 'Keine Bestätigung der Anfrage');
  return { ...last, state: 'OFFEN_ANGEFRAGT' };
}

export function describe(report) {
  const messages = {
    REVIEW_BELEGT: 'Codex-Review am Commit belegt. Befunde prüfen, keine Merge-Freigabe.',
    OFFEN_UNKLAR: 'OFFEN – Signal ohne eindeutiges Ergebnis. PR und Kontingent prüfen. Keine Wiederholung.',
    OFFEN_ANGEFRAGT: 'OFFEN – Anfrage vorhanden. Eine Antwort für diesen Commit fehlt.',
    OFFEN_VORLAUF: 'OFFEN – früherer Lauf zum selben Stand. Vor einer manuellen Anfrage den PR prüfen.',
    OFFEN: 'OFFEN – kein belegtes Codex-Review.',
    MANUELL: 'OFFEN – vorab PR-Stand und bestehende Reviews prüfen. Bei deaktivierten parallelen Auslösern einmal selbst im PR `@codex review` kommentieren.'
  };
  return [messages[report.state], ...report.links].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'status') {
    const [, , , number, head, base] = process.argv;
    const rows = JSON.parse(readFileSync(0, 'utf8'));
    process.stdout.write(describe(evidence(Number(number), head, base, ...rows)) + '\n');
  } else {
    let summary;
    try {
      const report = dispatch(process.env, JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')));
      summary = '### QA04 · PR #' + report.number + ' · `' + report.head + '`\n\n' + describe(report);
    } catch {
      summary = '### QA04 · OFFEN\n\nNachweis fehlt oder Stand, Berechtigung oder Anfrage unklar. CI, Freigabe und PR prüfen. Keine automatische Wiederholung.';
      process.exitCode = 1;
    }
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  }
}
