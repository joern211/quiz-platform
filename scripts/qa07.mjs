import { createHash } from 'node:crypto';
import process from 'node:process';
import { checkOrder } from './qa02.mjs';
import { binding, checkCI, codex, describe, evidence, hasOutstandingReviewRequest, list, ownBot, qa03Author } from './qa04.mjs';
import { history } from './qa05.mjs';
import { guard } from './qa05-evidence.mjs';

const repo = 'joern211/quiz-platform';
const root = 'https://github.com/' + repo;
const sha = /^[a-f0-9]{40}$/;
const id = n => Number.isSafeInteger(n) && n > 0;
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const query = 'query($number:Int!){repository(owner:"joern211",name:"quiz-platform"){pullRequest(number:$number){headRefOid baseRefOid reviewDecision reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved comments(first:1){nodes{fullDatabaseId}}}}}}}';
const link = (n, label) => '[' + label + '](' + root + '/actions/runs/' + n + ')';
const marker = n => '<!-- qa07:report:v1 ' + n + ' -->';
const lock = (n, name) => 'qa07/pr-' + n + '/' + name;

function tests(pr, get, stop) {
  const runs = list(get, 'actions/workflows/ci.yml/runs?event=pull_request&head_sha=' + pr.head.sha, 'workflow_runs');
  const latest = runs.filter(r => r.head_branch === pr.head.ref).sort((a,b) => b.id - a.id)[0];
  if (!id(latest?.id)) return stop('Passende PR-CI fehlt. Neue Prüfungen abwarten.');
  const run = get('actions/runs/' + latest.id);
  guard(run.id === latest.id && id(run.workflow_id) && run.workflow_id === get('actions/workflows/ci.yml').id &&
    id(run.run_attempt), 'Fremder Lauf');
  const url = link(run.id, 'CI · Versuch ' + run.run_attempt);
  if (run.status !== 'completed') return stop(url + ' noch offen. Ergebnis abwarten.');
  if (run.conclusion !== 'success') return stop(url + ' nicht erfolgreich. Fehlgeschlagene oder abgebrochene Jobs prüfen.');
  let jobs;
  try { jobs = checkCI(run, pr, get); } catch (error) {
    if (error.report?.state === 'MANUELLE_SPERRE') return stop(url + ' · ' + describe(error.report));
    return stop(url + ' · Prüfstand nicht bestätigt. Zuordnung, Basis und Pflichtjobs prüfen.');
  }
  guard(jobs.every(j => j.conclusion === 'success' && j.run_id === run.id && j.status === 'completed') &&
    jobs.find(j => j.name === 'CI').steps.some(s => s.name === 'Server tests' && s.conclusion === 'success'),
  'Pflichtschritte fehlen');
  const results = list(get, 'actions/runs/' + run.id + '/artifacts', 'artifacts')
    .filter(a => a.name === 'qa01-' + run.run_attempt);
  const a = results[0];
  guard(results.length === 1 && id(a.id) && a.expired === false && a.workflow_run?.id === run.id &&
    a.workflow_run.head_sha === pr.head.sha, 'QA01 fehlt');
  return url + ' · Server, Web und Chromium bestanden · [QA01-Bericht](' +
    root + '/actions/runs/' + run.id + '/artifacts/' + a.id + ')';
}

function reviews(pr, comments, io, stop) {
  const n = pr.number, path = 'pulls/' + n;
  const rows = list(io.get, path + '/reviews');
  const notes = list(io.get, path + '/comments');
  const result = evidence(n, pr.head.sha, pr.base.sha, rows, notes, comments);
  const live = io.graph(query, { number: n }).repository.pullRequest;
  const threads = live.reviewThreads;
  guard(live.headRefOid === pr.head.sha && live.baseRefOid === pr.base.sha &&
    threads.pageInfo.hasNextPage === false && threads.nodes.every(t => typeof t.isResolved === 'boolean'),
  'Thread-Abfrage unvollständig');
  const open = threads.nodes.filter(t => !t.isResolved);
  const links = open.slice(0, 8).map(t => {
    const key = Number(t.comments.nodes[0].fullDatabaseId);
    guard(id(key), 'Thread ohne ID');
    return '[Befund](' + root + '/pull/' + n + '#discussion_r' + key + ')';
  });
  const current = rows.filter(r => r.commit_id === pr.head.sha);
  const formal = current.filter(codex);
  const roots = threads.nodes.map(t => Number(t.comments.nodes[0]?.fullDatabaseId));
  const unverified = notes.some(c => codex(c) && c.original_commit_id === pr.head.sha &&
    !c.in_reply_to_id && !roots.includes(c.id));
  const complete = ['REVIEW_OHNE_BEFUND', 'REVIEW_BEFUNDE_ERLEDIGT'].includes(result.state) ||
    (result.state === 'REVIEW_BELEGT' && formal.some(r => r.state === 'APPROVED' ||
      (r.state === 'COMMENTED' && notes.some(c => codex(c) && c.original_commit_id === pr.head.sha &&
        c.pull_request_review_id === r.id && threads.nodes.some(t =>
          Number(t.comments.nodes[0].fullDatabaseId) === c.id && t.isResolved)))));
  const text = describe(result) + '\n\nOffene Threads · ' + open.length + ' ' + links.join(' · ');
  if (unverified || !complete || open.length || ![null, 'APPROVED'].includes(live.reviewDecision) ||
    hasOutstandingReviewRequest(current) || current.some(r => r.state === 'PENDING') ||
    formal.some(r => r.state === 'DISMISSED') ||
    (result.state === 'REVIEW_BELEGT' && comments.some(codex))) return stop(text + '\n\nReview und offene Anforderungen prüfen.');
  return text;
}

function progress(pr, order, get, stop) {
  const attempts = history(pr.number, get);
  const commits = attempts.length ? list(get, 'pulls/' + pr.number + '/commits') : [];
  const lines = attempts.map(m => {
    guard(id(Number(m.run)) && m.branch === pr.head.ref && m.digest === order.digest, 'Versuch unklar');
    const corrected = commits.find(c => c.parents.length === 1 && c.parents[0].sha === m.head &&
      c.commit.message.split('\n')[2] === 'QA05 run ' + m.run && sha.test(c.sha));
    const label = link(m.run, 'Versuch ' + m.slot + ' für ' + m.head.slice(0, 8));
    if (!corrected) return label + stop(' · Korrektur nicht belegt. Manuell prüfen.');
    return label + ' → [Korrektur ' + corrected.sha.slice(0, 8) + '](' + root + '/commit/' + corrected.sha + ')';
  });
  const pauses = get('git/matching-refs/tags/qa06/issue-' + order.number + '/');
  guard(Array.isArray(pauses), 'Pausenhistorie unklar');
  const count = pauses.filter(t => t.ref.startsWith('refs/tags/qa06/issue-' + order.number + '/pause-')).length;
  return 'QA05 · ' + attempts.length + '/2 Versuche ' + lines.join(' · ') +
    '\n\nQA06 · ' + count + ' gespeicherte Pausen · ' + (order.hold ?
      stop('[Pause ' + order.hold + '](' + order.url + '#issuecomment-' + order.hold + ') aktiv. QA06 prüfen.') : 'keine aktive Pause');
}

function idle(get) {
  for (const status of ['in_progress', 'queued', 'waiting', 'pending', 'requested']) {
    const runs = list(get, 'actions/runs?status=' + status, 'workflow_runs');
    if (runs.some(r => typeof r.path !== 'string' || /\/qa0[34568][^/]*\.yml/.test(r.path))) return false;
  }
  return true;
}

export function inspect(number, io, env = process.env) {
  const { get } = io;
  guard(id(number), 'Ungültige PR-Nummer');
  const pr = get('pulls/' + number);
  const head = pr.head.sha, base = pr.base.sha;
  guard(pr.number === number && pr.state === 'open' && pr.merged === false && sha.test(head) && sha.test(base) &&
    pr.head.repo?.full_name === repo && pr.base.repo?.full_name === repo && pr.base.ref === 'main' &&
    ((pr.user?.id === 330038437 && pr.user.type === 'User') ||
      (qa03Author(pr, env) && /^qa03\/issue-[1-9]\d*$/.test(pr.head.ref))), 'Kein berechtigter PR');
  const comments = list(get, 'issues/' + number + '/comments');
  const reports = comments.filter(c => ownBot(c) && c.body?.startsWith(marker(number) + '\n'));
  guard(reports.length <= 1 && reports.every(c => id(c.id)), 'Bericht nicht eindeutig');
  const previous = reports[0];
  const key = head + '-' + base;
  const notice = '<!-- qa07:notice:v1 ' + number + ' ' + key + ' -->';
  const notified = comments.some(c => ownBot(c) && c.body?.startsWith(notice + '\n'));
  let ready = true;
  const stop = text => { ready = false; return text; };
  const read = (fn, fallback) => {
    try { return fn(); } catch { return stop(fallback); }
  };
  const lines = ['Quelle \x60' + head + '\x60 · Basis \x60' + base + '\x60'];
  const refs = [...(pr.body ?? '').matchAll(/^Refs #([1-9]\d*)\s*$/gm)];
  const issue = refs.length === 1 ? Number(refs[0][1]) : null;
  if (!previous && !id(issue)) return null;
  const order = id(issue) ? read(() => checkOrder(issue, get), null) : null;
  if (order) {
    const title = read(() => get('issues/' + issue).title.split('] ').slice(1).join(' ')
      .replace(/[^\p{L}\p{N} .,()–-]/gu, ' ').slice(0, 100), 'Titel unbekannt');
    lines.push('[' + order.paket + ' · Auftrag #' + issue + '](' + order.url + ') · ' + title);
    if (!read(() => binding(pr, get, order.hold, env)?.approvalId === order.approvalId, false)) {
      lines.push(stop('Freigabe oder Zuordnung ungültig. QA02 prüfen.'));
      if (!previous) return null;
    }
    lines.push(read(() => progress(pr, order, get, stop), 'QA05/QA06 nicht verifizierbar. Tags prüfen.'));
  } else {
    if (!previous) return null;
    lines.push(stop('Auftrag nicht bestätigt. Verknüpfung und QA02 prüfen.'));
  }
  lines.push(read(() => {
    const files = list(get, 'pulls/' + number + '/files');
    guard(files.length === pr.changed_files && files.length && [pr.additions, pr.deletions].every(Number.isSafeInteger),
      'Diff fehlt');
    const names = files.slice(0, 10).map(f => '\x60' + f.filename.replace(/[^a-zA-Z0-9_./-]/g, '_').slice(0, 150) + '\x60');
    return '[Änderungen](' + root + '/pull/' + number + '/files) · ' + files.length + ' Dateien (+' +
      pr.additions + ' / −' + pr.deletions + ')\n\n' + names.join(', ') + (files.length > 10 ? ' …' : '');
  }, 'Änderungen unvollständig. Diff prüfen.'));
  lines.push(read(() => tests(pr, get, stop), 'CI oder QA01 nicht vollständig belegt. Prüfungen abgleichen.'));
  lines.push(read(() => reviews(pr, comments, io, stop), 'Review-Nachweise unvollständig. Threads manuell prüfen.'));
  if (pr.mergeable !== true || !['clean', 'draft'].includes(pr.mergeable_state))
    lines.push(stop('Konflikt oder unklare Merge-Voraussetzungen. GitHub-Status prüfen.'));
  if (!read(() => idle(get), false)) lines.push(stop('QA-Läufe aktiv oder unklar. Abschluss abwarten.'));
  if (!read(() => get('git/ref/heads/main').object.sha === base, false))
    lines.push(stop('Basis geändert oder unbekannt. Aktuellen Stand neu prüfen.'));
  const title = ready ? 'Bereit für deine persönliche Prüfung' : 'Offen · frühere Empfehlung gilt nicht';
  const body = [marker(number), '## QA07 · ' + title, ...lines, ready ?
    'Diff und Nachweise selbst prüfen. Nur Jörn entscheidet über den Merge.' :
    'Vor einem Merge offene Punkte klären und QA07 erneut prüfen.'].join('\n\n');
  return { number, head, base, key, ready, body, notice, notified, previous, approval: order?.approvalId };
}

export function fingerprint(r) {
  return hash([r.number, r.head, r.base, r.approval, r.body, r.previous?.id, r.previous?.body, r.notified]);
}

export function reservations(r) {
  return { report: !r.previous ? lock(r.number, 'report') : null,
    notice: r.ready && !r.notified ? lock(r.number, 'notice-' + r.key) : null };
}

// Only the reservation job has contents:write. Create-only refs survive cancellation,
// deletion of a comment or a lost HTTP response. Never retry an uncertain POST.
export function claim(r, get) {
  const result = { fingerprint: fingerprint(r), report: false, notice: false };
  for (const [type, tag] of Object.entries(reservations(r))) {
    if (!tag) continue;
    const ref = 'refs/tags/' + tag;
    const rows = get('git/matching-refs/tags/' + tag);
    guard(Array.isArray(rows), 'Reservierung nicht abrufbar');
    if (rows.some(t => t.ref === ref)) {
      guard(type !== 'report', 'Bericht reserviert, Kommentar fehlt. Manuell prüfen.');
      continue;
    }
    const created = get('git/refs', { ref, sha: r.base });
    guard(created.ref === ref && created.object.sha === r.base, 'Reservierung unbestätigt');
    result[type] = true;
  }
  return result;
}

function patch(r, get) {
  const url = 'issues/comments/' + r.previous.id;
  const live = get(url);
  guard(ownBot(live) && live.id === r.previous.id && live.body === r.previous.body &&
    live.issue_url === 'https://api.github.com/repos/' + repo + '/issues/' + r.number, 'Kommentar geändert');
  const updated = get(url, { body: r.body }, 'PATCH');
  guard(ownBot(updated) && updated.id === live.id && updated.body === r.body, 'Änderung unbestätigt');
  return updated;
}

function post(n, body, get) {
  const sent = get('issues/' + n + '/comments', { body });
  guard(ownBot(sent) && id(sent.id) && sent.body === body, 'Veröffentlichung unbestätigt');
  return sent;
}

export function publish(number, io, ticket) {
  const r = inspect(number, io);
  guard(r, 'Keine aktuelle Bindung');
  const same = fingerprint(r) === ticket.fingerprint;
  if (!same && (!r.previous || r.ready)) throw Error('Stand geändert. Neu bewerten.');
  const report = r.previous;
  if (!report) guard(ticket.report && same, 'Bericht nicht reserviert');
  const posted = !report ? post(number, r.body, io.get) :
    report.body === r.body ? report : patch(r, io.get);
  if (!r.ready) return r;
  // Never send a positive notification from the first snapshot alone.
  const next = inspect(number, io);
  guard(next?.previous?.id === posted.id && next.previous.body === r.body, 'Bericht nicht bestätigt');
  if (!next.ready) {
    patch(next, io.get);
    return next;
  }
  if (next.body !== r.body || next.approval !== r.approval) {
    patch({ ...next, body: marker(number) + '\n\n## QA07 · Offen\n\nStand geändert. Erneut prüfen.' }, io.get);
    throw Error('Prüfstand inzwischen geändert');
  }
  if (ticket.notice && !next.notified && same) {
    const body = r.notice + '\n\n@joern211 · [QA07-Bericht](' + root + '/pull/' + number +
      '#issuecomment-' + posted.id + ') für \x60' + r.head + '\x60 aktualisiert. Bitte vor dem Merge den aktuellen Bericht prüfen.';
    post(number, body, io.get);
  }
  return next;
}
