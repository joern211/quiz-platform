import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { inspect as inspectReview, checkCI, list } from './qa04.mjs';
import { history } from './qa05.mjs';
import { guard } from './qa05-evidence.mjs';
import { io } from './qa05-run.mjs';
import { appBot, appScope, authorizePublication, requireMainRules, repo } from './qa08-auth.mjs';

const sha = /^[a-f0-9]{40}$/;
const tag = number => 'refs/tags/qa08/pr-' + number + '/ready';

// Prove the initial generated commit and every claimed correction against the
// current approval. A manually edited branch or an uncompleted reservation stops.
function generatedHistory(pr, order, get) {
  let current = pr.head.sha;
  for (const m of history(pr.number, get).reverse()) {
    guard(m.branch === pr.head.ref && m.base === pr.base.sha && m.approval === order.approvalId &&
      m.digest === order.digest && m.head !== current && sha.test(current), 'Korrekturhistorie unklar');
    const commit = get('git/commits/' + current);
    const prefix = 'QA05 #' + pr.number + ' · ' + m.slot + '/2 · ' + m.cause + '\n\nQA05 run ' + m.run + '\n';
    guard(commit.sha === current && commit.parents.length === 1 && commit.parents[0].sha === m.head &&
      commit.message.startsWith(prefix), 'Korrektur nicht bestätigt');
    current = m.head;
  }
  const initial = get('git/commits/' + current);
  guard(initial.sha === current && initial.parents.length === 1 && initial.parents[0].sha === pr.base.sha &&
    initial.message.trimEnd() === pr.title + '\n\nRefs #' + order.number + '\nQA02 ' + order.digest,
  'Kein unveränderter QA03-Ursprung');
}

export function inspect(env, event, io) {
  const { get } = io;
  guard(env.QA08_READY_MODE === 'native' && env.QA04_MODE !== 'github-comment' &&
    env.QA03_MODE === 'subscription-only', 'Kein eindeutiger nativer Review-Modus');
  const review = inspectReview(env, event, get);
  const pr = get('pulls/' + review.number);
  guard(review.order && appScope(env, review.order.number) && appBot(pr, env) &&
    pr.number === review.number && pr.state === 'open' && pr.merged === false &&
    pr.head.repo.full_name === repo && pr.base.repo.full_name === repo && pr.base.ref === 'main' &&
    pr.head.ref === 'qa03/issue-' + review.order.number && pr.head.sha === review.head &&
    pr.base.sha === review.base && typeof pr.draft === 'boolean' &&
    get('git/ref/heads/main').object.sha === review.base &&
    get('git/ref/heads/' + pr.head.ref).object.sha === review.head,
  'Nicht der geprüfte App-PR');
  if (!pr.draft) return null;
  // Ready triggers a native review. If the integration already started one,
  // intentionally avoid a second trigger and hand off to the owner.
  guard(review.state === 'OFFEN', 'Review vorhanden oder unklar; kein Ready-Auslöser');
  requireMainRules(get('rules/branches/main'));
  generatedHistory(pr, review.order, get);
  const run = get('actions/runs/' + event.workflow_run.id);
  const jobs = checkCI(run, pr, get);
  guard(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0 && jobs.length === 3 &&
    jobs.every(j => j.run_id === run.id && j.run_attempt === run.run_attempt &&
      j.status === 'completed' && j.conclusion === 'success') &&
    jobs.find(j => j.name === 'CI')?.steps.some(s => s.name === 'Server tests' && s.conclusion === 'success'),
  'Vollständiger CI-Versuch fehlt');
  const artifacts = list(get, 'actions/runs/' + run.id + '/artifacts', 'artifacts')
    .filter(x => x.name === 'qa01-' + run.run_attempt);
  guard(artifacts.length === 1 && Number.isSafeInteger(artifacts[0].id) && artifacts[0].id > 0 &&
    artifacts[0].expired === false && artifacts[0].workflow_run?.id === run.id &&
    artifacts[0].workflow_run.head_sha === review.head, 'QA01-Nachweis fehlt');
  guard(typeof pr.node_id === 'string' && pr.node_id.startsWith('PR_'), 'PR-ID fehlt');
  return { number: pr.number, node: pr.node_id, head: review.head, base: review.base,
    branch: pr.head.ref, issue: review.order.number, approval: review.order.approvalId,
    digest: review.order.digest, run: run.id, attempt: run.run_attempt };
}

const ready = 'mutation($input:MarkPullRequestReadyForReviewInput!){markPullRequestReadyForReview(input:$input){pullRequest{number isDraft headRefOid baseRefOid}}}';

export function transition(env, event, io, lookupApp) {
  const first = inspect(env, event, io);
  if (!first) return null;
  authorizePublication(env, first.issue, lookupApp, () => io.get('rules/branches/main'));
  const ref = tag(first.number);
  const old = io.get('git/matching-refs/tags/' + ref.slice('refs/tags/'.length));
  guard(Array.isArray(old) && !old.length, 'Ready bereits reserviert; manuell abgleichen');
  // Create-only reservation: even a lost mutation response consumes the attempt.
  const created = io.get('git/refs', { ref, sha: first.head });
  guard(created.ref === ref && created.object.sha === first.head, 'Ready-Reservierung nicht bestätigt');
  const current = inspect(env, event, io);
  guard(JSON.stringify(current) === JSON.stringify(first), 'Stand oder Freigabe inzwischen geändert');
  const result = io.graph(ready, { input: { pullRequestId: first.node } }).markPullRequestReadyForReview.pullRequest;
  guard(result.number === first.number && result.isDraft === false && result.headRefOid === first.head &&
    result.baseRefOid === first.base, 'Ready-Zustellung unklar');
  const final = io.get('pulls/' + first.number);
  guard(final.draft === false && final.head.sha === first.head && final.base.sha === first.base,
    'Revision nach Ready geändert; Review separat prüfen');
  return first;
}

function main(env, command) {
  const summary = message => appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n');
  if (command === 'check') {
    guard(env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_ACTOR_ID === '330038437' &&
      env.GITHUB_TRIGGERING_ACTOR === 'joern211' && env.QA08_MODE === 'app-pilot', 'Nur Eigentümer-Pilot');
    const app = authorizePublication(env, Number(env.QA08_ISSUE));
    guard(app && io.get('git/ref/heads/main').object.sha === env.GITHUB_SHA, 'Installation oder main unklar');
    return summary('QA08 · App-Identität und lesender Repository-Zugang bestätigt. Schreibrechte und echte PR-Ereignisse noch im Pilot prüfen. Kein Auftrag gestartet.');
  }
  guard(command === 'ready', 'Unbekannter Schritt');
  const r = transition(env, JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')), io);
  summary(r ? 'QA08 · PR #' + r.number + ' Ready für ' + r.head + '. Nativen Codex-Nachweis abwarten; keine zweite Anfrage.' :
    'QA08 · PR bereits Ready. Kein weiterer Auslöser.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.env, process.argv[2]); } catch {
    const message = 'QA08 pausiert. App-Identität, Freigabe, CI, Revision, Ready-Reservierung und Review prüfen. Keine Wiederholung oder zweiter Auslöser.';
    process.stderr.write(message + '\n');
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
    process.exitCode = 1;
  }
}
