import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { api, checkOrder } from './qa02.mjs';
import { appBot } from './qa08-auth.mjs';

const repo = 'joern211/quiz-platform';
const ci = 'actions/workflows/ci.yml';
const sha = /^[a-f0-9]{40}$/;
export const codex = x => x.user?.id === 199175422 && x.user.type === 'Bot' &&
  x.user.login === 'chatgpt-codex-connector[bot]';
export const ownBot = x => x.user?.id === 41898282 && x.user.login === 'github-actions[bot]' && x.user.type === 'Bot';
export const qa03Author = (pr, env = process.env) => ownBot(pr) ||
  (appBot(pr, env) && /^qa03\/issue-[1-9]\d*$/.test(pr.head?.ref));
const marker = (pr, head, base) => '<!-- qa04:v1 ' + pr + ' ' + head + ' ' + base + ' -->';
function guard(ok, message) {
  if (!ok) throw Error(message);
}

// Diagnose failures at the trusted reporting boundary without exposing API
// URLs, response bodies, stderr, credentials, or user-controlled content.
class ReviewApiFailure extends Error {}
function apiStage(path, payload) {
  const route = path.split('?')[0];
  if (payload && /^issues\/\d+\/comments$/.test(route)) return 'Review-Kommentar schreiben';
  if (route === 'actions/workflows/qa04.yml/runs') return 'QA04-Laufhistorie lesen';
  if (route === ci) return 'CI-Workflow-ID lesen';
  if (route === ci + '/runs') return 'CI-Laufhistorie lesen';
  if (/^actions\/runs\/\d+\/jobs$/.test(route)) return 'CI-Jobs lesen';
  if (/^actions\/runs\/\d+$/.test(route)) return 'CI-Lauf lesen';
  if (route.startsWith('contents/')) return 'Prüfdefinition lesen';
  if (/^pulls\/\d+\/reviews$/.test(route)) return 'PR-Reviews lesen';
  if (/^pulls\/\d+\/comments$/.test(route)) return 'Inline-Kommentare lesen';
  if (/^pulls\/\d+$/.test(route)) return 'PR-Metadaten lesen';
  if (/^issues\/\d+\/comments$/.test(route)) return 'Issue-/PR-Kommentare lesen';
  if (/^issues\/\d+(?:\/events)?$/.test(route)) return 'Auftragsstand lesen';
  return 'GitHub-Abfrage';
}
export function diagnosticRequest(request) {
  return (path, payload, method) => {
    try { return request(path, payload, method); }
    catch (error) {
      // gh CLI writes a fixed HTTP status suffix to stderr. Keep only the
      // numeric status, never the surrounding text. A lost write remains
      // ambiguous and is not retried.
      const status = /\bHTTP ([45][0-9]{2})\b/.exec(String(error?.stderr ?? ''))?.[1];
      throw new ReviewApiFailure(apiStage(path, payload) + ' fehlgeschlagen' +
        (status ? ' (HTTP ' + status + ')' : ' (kein HTTP-Status verfügbar)'));
    }
  };
}
const safeLabels = new Set([
  'QA02-Verknüpfung unklar', 'Keine aktuelle QA02-Freigabe', 'PR nicht berechtigt',
  'CI-Nachweis fehlt', 'CI-Ergebnis unpassend oder veraltet', 'Neuerer oder offener CI-Lauf',
  'Unvollständige Prüfungen', 'QA08 verlangt einen einzigen nativen Review-Auslöser',
  'Fehlende Review-Daten', 'Unvollständige GitHub-Antwort', 'Unvollständige Liste',
  'Seitenlimit erreicht', 'Widersprüchliche PR-Zuordnung', 'Prüfdefinition nicht verifizierbar',
  'Kein zulässiges Ereignis', 'Ungültige PR-Nummer', 'Eigener Lauf nicht nachweisbar',
  'Stand während der Prüfung geändert', 'Auftrag inzwischen geändert', 'PR inzwischen geändert',
  'Keine Bestätigung der Anfrage', 'Kein QA02-Issue', 'Geändertes Auftragsformat',
  'Falscher Auftrag', 'Issue während der Prüfung geändert', 'Kommentare inzwischen geändert'
]);
export function safeFailure(error) {
  if (error instanceof ReviewApiFailure || safeLabels.has(error?.message)) return error.message;
  return 'Unbekannter interner Prüffehler';
}

// Callers provide only reviews for the current commit. A neutral comment
// never clears a decisive review, and one reviewer cannot clear another's.
export function hasOutstandingReviewRequest(current) {
  const latest = new Map();
  for (const r of current) {
    if (!['APPROVED', 'CHANGES_REQUESTED'].includes(r.state)) continue;
    const time = Date.parse(r.submitted_at);
    if (!Number.isSafeInteger(r.id) || r.id <= 0 ||
        !Number.isSafeInteger(r.user?.id) || r.user.id <= 0 || !Number.isFinite(time)) return true;
    const previous = latest.get(r.user.id);
    if (!previous || time > previous.time || (time === previous.time && r.id > previous.id)) {
      latest.set(r.user.id, { time, id: r.id, state: r.state });
    } else if (time === previous.time && r.id === previous.id && r.state !== previous.state) {
      return true;
    }
  }
  return [...latest.values()].some(r => r.state === 'CHANGES_REQUESTED');
}

function summaryState(pr, head, comments, current, inline, links) {
  const unknown = { state: 'OFFEN_UNKLAR', links };
  const bot = comments.filter(codex);
  if (!bot.some(c => c.body?.includes('codex-review-state:'))) return null;
  const summaries = bot.filter(c => c.body?.includes('codex-review-state:'));
  if (summaries.length !== 1 || !Number.isSafeInteger(summaries[0].id) || summaries[0].id <= 0) return unknown;
  // Manual reviews also post a separate receipt. Accept only the observed,
  // revision-labeled receipt schema as non-authoritative; unknown bot messages
  // (e.g. quota notices) remain blocking. Never infer a review from a receipt.
  const receipts = bot.filter(c => c !== summaries[0]);
  if (receipts.some(c => !Number.isSafeInteger(c.id) || c.id <= 0 ||
      !/^<!-- codex-review-receipt:v1 -->\r?\n/.test(c.body ?? '') ||
      [...c.body.matchAll(/^\*\*Reviewed commit:\*\* `[a-f0-9]{7,40}`\r?$/gm)].length !== 1 ||
      /quota|usage limit|rate limit|out of credits|kontingent/i.test(c.body))) return unknown;
  const body = summaries[0].body;
  const match = /^<!-- codex-pull-request-review-summary -->\r?\n<!-- codex-review-state:v1 ({[^\r\n]+}) -->(?:\r?\n|$)/.exec(body);
  if (!match || body.split('codex-review-state:').length !== 2) return unknown;
  let code;
  try { code = JSON.parse(match[1])?.code_review; } catch { return unknown; }
  if (code?.commit_sha !== head || current.some(r => r.state === 'DISMISSED')) return unknown;
  const result = state => ({ state, links: [...links,
    'https://github.com/' + repo + '/pull/' + pr + '#issuecomment-' + summaries[0].id] });
  const { status, has_any_findings: any, has_unresolved_findings: open } = code;
  if (status === 'running' && any === null && open === null) return result('REVIEW_LAEUFT');
  if (status !== 'completed' || typeof any !== 'boolean' || typeof open !== 'boolean') return unknown;
  if (!any && (open || hasOutstandingReviewRequest(current) ||
    inline.some(c => codex(c) && c.original_commit_id === head))) return unknown;
  return result(!any ? 'REVIEW_OHNE_BEFUND' : open ? 'REVIEW_OFFENE_BEFUNDE' : 'REVIEW_BEFUNDE_ERLEDIGT');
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
  const summary = summaryState(pr, head, comments, current, inline, links);
  if (summary) return summary;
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

export function binding(pr, get, pauseId, env = process.env) {
  const branch = pr.head.ref;
  const text = pr.body ?? '';
  const generated = /^qa03\/issue-([1-9]\d*)$/.exec(branch);
  const lines = text.split(/\r?\n/);
  const refs = lines.map(line => /^Refs #([1-9]\d*)[ \t]*$/.exec(line)).filter(Boolean);
  const digests = lines.map(line => /^QA02(?:-Prüfsumme)? (`?)([0-9a-f]{64})\1[ \t]*$/.exec(line)).filter(Boolean);
  // A standalone reference or checksum claim must bind to exactly one order.
  // An explicit checksum label, quoted value or lone value after QA02 is
  // a claim even if malformed. Ordinary prose mentioning QA02 is not.
  const claims = lines.filter(line =>
    /^[ \t]*(?:[-*][ \t]+)?(?:Refs(?:[ \t]+#|[ \t]*[:=][ \t]*#)|QA02(?:-Prüfsumme\b|[ \t]+(?:`|[0-9a-f]{8,}|[^ \t]+[ \t]*$)|[ \t]*$))/i.test(line));
  const orderBranch = /^qa0[234]\/issue(?:-|\/|$)/.test(branch);
  const orderTitle = /^\[QA02\//i.test(pr.title ?? '') || / · Auftrag #[1-9]\d*$/.test(pr.title ?? '');
  if (!generated && !qa03Author(pr, env) && !orderBranch && !orderTitle &&
      !refs.length && !digests.length && !claims.length) return null;
  guard(refs.length === 1 && digests.length === 1 && claims.length === 2 &&
    (!qa03Author(pr, env) || generated) &&
    (!/^qa03\/issue(?:-|\/|$)/.test(branch) || generated) &&
    (!generated || generated[1] === refs[0][1]), 'QA02-Verknüpfung unklar');
  const checked = checkOrder(Number(refs[0][1]), get);
  guard(checked.hold === pauseId && checked.status === 'FREIGEGEBEN' && checked.digest === digests[0][2] &&
    (!generated || pr.title === checked.paket + ' · Auftrag #' + checked.number),
  'Keine aktuelle QA02-Freigabe');
  return checked;
}

class ManualCheck extends Error {
  constructor(pr, paths) {
    super('Prüfdefinition geändert');
    this.report = { state: 'MANUELLE_SPERRE', number: pr.number, head: pr.head.sha,
      base: pr.base.sha, paths, links: [] };
  }
}

// Only the reporting boundary may turn this specific stop into a handoff.
// checkCI and checkedJobs must still reject it for every automated consumer.
export function handoff(env, event, get = api) {
  try { return dispatch(env, event, get); } catch (error) {
    if (!(error instanceof ManualCheck)) throw error;
    return error.report;
  }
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
  if (conclusion === 'success') requireSuccess(jobs, pr);
  const changed = [];
  // Inspect metadata only. Never fetch a PR checkout, executable or artifact into the runner.
  for (const path of ['.github/workflows/ci.yml', 'scripts/qa01.mjs']) {
    const trusted = get('contents/' + path + '?ref=' + base);
    const proposed = get('contents/' + path + '?ref=' + head);
    guard(trusted.type === 'file' && proposed.type === 'file' && sha.test(trusted.sha) &&
      sha.test(proposed.sha), 'Prüfdefinition nicht verifizierbar');
    if (proposed.sha !== trusted.sha) changed.push(path);
  }
  if (changed.length) throw new ManualCheck(pr, changed);
  return jobs;
}

export function checkCI(run, pr, get) {
  return checkedJobs(run, pr, get, 'success');
}

function requireSuccess(jobs, pr) {
  for (const [name, step] of [['CI', 'Web tests'], ['E2E', 'Run Chromium E2E suite'], ['QA01', 'Record actual outcomes']]) {
    const found = jobs.filter(j => j.name === name);
    guard(found.length === 1 && found[0].head_sha === pr.head.sha && found[0].status === 'completed' &&
      found[0].conclusion === 'success' && found[0].steps.some(s => s.name === step && s.conclusion === 'success'),
    'Unvollständige Prüfungen');
  }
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
    ((pr.user?.id === 330038437 && pr.user.type === 'User') || qa03Author(pr, env)), 'PR nicht berechtigt');
  const order = binding(pr, get, undefined, env);
  checkCI(run, pr, get);
  const report = evidence(number, pr.head.sha, pr.base.sha,
    list(get, 'pulls/' + number + '/reviews'), list(get, 'pulls/' + number + '/comments'),
    list(get, 'issues/' + number + '/comments'));
  return { number, head: pr.head.sha, base: pr.base.sha, order, ...report };
}

export function dispatch(env, event, request = api) {
  guard(!env.QA08_MODE || env.QA04_MODE !== 'github-comment', 'QA08 verlangt einen einzigen nativen Review-Auslöser');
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
  guard(JSON.stringify(binding(pr, request, undefined, env)) === JSON.stringify(last.order),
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
  if (report.state === 'MANUELLE_SPERRE') return 'OFFEN · Automatik gesperrt. Geänderte Prüfdefinition für PR #' +
    report.number + ' (' + report.base + ' → ' + report.head + '). Diff manuell prüfen und vorhandene Reviews abgleichen. Dateien ' +
    report.paths.join(', ') + '. Keine Freigabe und keine automatische Anfrage.';
  const messages = {
    REVIEW_LAEUFT: 'OFFEN – Codex prüft diesen Commit bereits. Keine zweite Anfrage.',
    REVIEW_OHNE_BEFUND: 'Codex meldet für diesen Commit keine Befunde. Keine Merge-Freigabe.',
    REVIEW_OFFENE_BEFUNDE: 'Codex meldet offene Befunde. Aktuelle Threads prüfen.',
    REVIEW_BEFUNDE_ERLEDIGT: 'Codex meldet Befunde ohne offene Punkte. Erledigung manuell prüfen.',
    REVIEW_BELEGT: 'Codex-Review am Commit belegt. Befunde prüfen, keine Merge-Freigabe.',
    OFFEN_UNKLAR: 'OFFEN – Signal ohne eindeutiges Ergebnis. PR und Kontingent prüfen. Keine Wiederholung.',
    OFFEN_ANGEFRAGT: 'OFFEN – Anfrage vorhanden. Eine Antwort für diesen Commit fehlt.',
    OFFEN_VORLAUF: 'OFFEN – früherer Lauf zum selben Stand. Vor einer manuellen Anfrage den PR prüfen.',
    OFFEN: 'OFFEN – kein belegtes Codex-Review.',
    MANUELL: 'OFFEN – vorab PR-Stand und bestehende Reviews prüfen. Bei automatischem Review beim Draft-Wechsel abwarten. Nur ohne andere Auslöser einmal im PR `@codex review` kommentieren.'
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
      const report = handoff(process.env, JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')), diagnosticRequest(api));
      if (report.state === 'MANUELLE_SPERRE') process.stdout.write('::warning::' + describe(report) + '\n');
      summary = '### QA04 · PR #' + report.number + ' · `' + report.head + '`\n\n' + describe(report);
    } catch (error) {
      const detail = safeFailure(error);
      process.stderr.write('::error::QA04 – ' + detail + '. Keine automatische Wiederholung.\n');
      summary = '### QA04 · OFFEN\n\nNachweis fehlt oder Stand, Berechtigung oder Anfrage unklar. CI, Freigabe und PR prüfen. Keine automatische Wiederholung.\n\nUrsache: ' + detail + '.';
      process.exitCode = 1;
    }
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  }
}
