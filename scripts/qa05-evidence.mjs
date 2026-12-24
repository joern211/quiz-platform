import { stripVTControlCharacters } from 'node:util';
import { checkedJobs, checkCI, list, codex } from './qa04.mjs';

export function guard(ok, reason) {
  if (!ok) throw new Error(reason);
}

const workflow = 'actions/workflows/ci.yml';
const e2eStep = 'Run Chromium E2E suite';

export function assertion(step, raw) {
  const chromium = step === e2eStep;
  const command = chromium ? 'pnpm exec playwright test' :
    'pnpm --filter @quiz/' + (step === 'Server tests' ? 'server' : 'web') + ' test';
  const lines = stripVTControlCharacters(raw).replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, '');
  const parts = lines.split('##[group]Run ' + command);
  guard(parts.length === 2, 'Testabschnitt fehlt');
  const log = parts[1].split('##[group]')[0];
  guard(!/time[ -]?out|timed out|ECONN|ENOSPC|EAI_AGAIN|out of memory|worker exited|unhandled|cancelled|flaky|failed suites|browserType\.launch/i.test(log),
    'Infrastruktur oder unklares Ergebnis');
  const pattern = chromium ? /^\s*1\) \[chromium\] › ([\w./-]+\.spec\.ts):\d+:\d+ › ([^\n\r]+)/gm :
    /^\s*FAIL\s+([\w./-]+\.(?:test|spec)\.tsx?) > ([^\r\n]+)/gm;
  const found = [...log.matchAll(pattern)];
  guard(found.length === 1 && (chromium ?
    /^\s*1 failed\s*$/m.test(log) && /Error: expect\(/.test(log) :
    /^\s*Tests\s+1 failed\b/m.test(log) && /AssertionError: expected /.test(log)), 'Keine eindeutige Assertion');
  const [, file, title] = found[0];
  guard(!file.includes('..') && !file.startsWith('/') && title.trim() && title.length <= 300,
    'Unklarer Testname');
  return { step, file, title: title.trim() };
}

function currentAttempt(run, jobs) {
  guard(jobs.length === 3 && jobs.every(j => j.run_id === run.id && j.run_attempt === run.run_attempt),
    'Gemischte oder fehlende CI-Versuchsnachweise');
  return jobs;
}

function failedTest(run, pr, io) {
  const jobs = currentAttempt(run, checkedJobs(run, pr, io.get, 'failure'));
  const [ci, e2e, report] = ['CI', 'E2E', 'QA01'].map(name => jobs.find(j => j.name === name));
  const failed = ci?.conclusion === 'failure' ? ci : e2e;
  const failures = j => j.steps.filter(s => s.conclusion === 'failure').map(s => s.name);
  guard(jobs.length === 3 && [ci, e2e, report].every(j => j?.status === 'completed' &&
    j.head_sha === pr.head.sha && j.run_id === run.id && Number.isSafeInteger(j.id) &&
    j.steps.every(s => ['success', 'failure', 'skipped'].includes(s.conclusion))) &&
    report.conclusion === 'failure' && failures(report).join() === 'Record actual outcomes' &&
    report.steps.some(s => s.name === 'Run actions/upload-artifact@v4' && s.conclusion === 'success') &&
    failed.conclusion === 'failure' && failures(failed).length === 1 &&
    (failed === ci ? e2e.conclusion === 'skipped' && ['Server tests', 'Web tests'].includes(failures(ci)[0]) :
      ci.conclusion === 'success' && failures(e2e)[0] === e2eStep), 'Unvollständige oder gemischte Fehler');
  const step = failures(failed)[0];
  for (const name of ['Server tests', 'Web tests']) {
    if (name === step) break;
    guard(ci.steps.some(s => s.name === name && s.conclusion === 'success'), 'Testnachweis fehlt');
  }
  return assertion(step, io.logs(failed.id));
}

const query = 'query($number:Int!){repository(owner:"joern211",name:"quiz-platform"){pullRequest(number:$number){headRefOid reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved isOutdated comments(first:1){nodes{fullDatabaseId}}}}}}}';

function findings(pr, io) {
  const path = 'pulls/' + pr.number;
  const reviews = list(io.get, path + '/reviews').filter(r => codex(r) && r.commit_id === pr.head.sha &&
    Number.isSafeInteger(r.id) && Number.isFinite(Date.parse(r.submitted_at)) &&
    ['COMMENTED', 'CHANGES_REQUESTED'].includes(r.state));
  const notes = list(io.get, path + '/comments');
  const live = io.graph(query, { number: pr.number }).repository.pullRequest;
  guard(live.headRefOid === pr.head.sha && live.reviewThreads.pageInfo.hasNextPage === false, 'Threads unvollständig');
  const result = [];
  for (const t of live.reviewThreads.nodes) {
    if (t.isResolved !== false || t.isOutdated !== false) continue;
    const id = Number(t.comments.nodes[0].fullDatabaseId);
    const c = notes.find(n => n.id === id);
    if (!Number.isSafeInteger(id) || !c || !codex(c) || c.original_commit_id !== pr.head.sha ||
        c.commit_id !== pr.head.sha || !reviews.some(r => r.id === c.pull_request_review_id)) continue;
    guard(Number.isSafeInteger(c.line) && c.line > 0 && c.side === 'RIGHT' &&
      c.body.trim().length >= 12 && c.body.length <= 4000 &&
      !/quota|usage limit|rate limit|out of credits|kontingent/i.test(c.body), 'Befund unklar');
    result.push({ review: c.pull_request_review_id, id, path: c.path, line: c.line, body: c.body.trim() });
  }
  return result;
}

export function evidence(source, pr, io) {
  const get = io.get;
  const signal = source.event === 'pull_request_review';
  const run = get('actions/runs/' + source.id);
  const repo = pr.base.repo.full_name;
  guard(run.id === source.id && run.event === source.event && run.head_sha === source.head_sha &&
    run.display_title === source.display_title && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0 &&
    run.run_attempt === source.run_attempt && (!signal || run.run_attempt === 1) &&
    run.status === 'completed' && run.conclusion === source.conclusion &&
    run.repository.full_name === repo && run.head_repository.full_name === repo, 'Falscher Auslöser');
  let ci = run, review;
  if (signal) {
    const match = /^QA05 review (\d+) ([a-f0-9]{40}) (\d+)$/.exec(run.display_title);
    guard(match && Number(match[1]) === pr.number && match[2] === pr.head.sha && run.conclusion === 'success' &&
      run.path === '.github/workflows/qa05-review.yml' && run.workflow_id === get('actions/workflows/qa05-review.yml').id &&
      codex({ user: run.actor }), 'Fremdes Review');
    review = Number(match[3]);
    const latest = list(get, workflow + '/runs?event=pull_request&head_sha=' + pr.head.sha, 'workflow_runs')
      .filter(r => r.head_branch === pr.head.ref).sort((a, b) => b.id - a.id)[0];
    ci = get('actions/runs/' + latest.id);
    guard(ci.id === latest.id && ci.conclusion === 'success', 'Grüne CI fehlt');
  }
  guard(ci.event === 'pull_request' && ci.workflow_id === get(workflow).id &&
    Number.isSafeInteger(ci.run_attempt) && ci.run_attempt > 0, 'Unbekannte CI');
  if (ci.conclusion === 'failure') return { ci: ci.id, attempt: ci.run_attempt, test: failedTest(ci, pr, io) };
  currentAttempt(ci, checkCI(ci, pr, get));
  const notes = findings(pr, io);
  guard(!signal || notes.some(n => n.review === review), 'Review veraltet oder erledigt');
  return notes.length ? { ci: ci.id, attempt: ci.run_attempt, notes } : null;
}
