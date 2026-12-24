import { checkOrder } from './qa02.mjs';
import { binding, checkCI, evidence, list, qa03Author } from './qa04.mjs';
import { guard } from './qa05-evidence.mjs';
import * as correction from './qa05.mjs';
import { appScope, requireMainRules } from './qa08-auth.mjs';

const repo = 'joern211/quiz-platform';
const owner = c => c.user?.id === 330038437 && c.user.type === 'User';
const sha = /^[a-f0-9]{40}$/;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const prefix = number => 'qa06/issue-' + number + '/';
const checkpoint = p => prefix(p.number) + 'pause-' + p.pause;
const spent = p => prefix(p.number) + 'used-' + p.step + '-' + p.head;

export function parsePause(c) {
  const match = /^\/qa06 pause (QA0[345]) (0|[1-9]\d*) (limit|login|infra|unklar) (\S+)$/.exec(c.body);
  guard(match && owner(c) && c.created_at === c.updated_at && Number.isSafeInteger(c.id) &&
    Number.isSafeInteger(Number(match[2])) && (match[1] === 'QA03') === (match[2] === '0'), 'Pausenbefehl prüfen');
  const [, step, pr, reason, reset] = match;
  if (reset !== '-') {
    guard(reason === 'limit' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(reset) &&
      Date.parse(reset) > Date.parse(c.created_at) &&
      new Date(reset).toISOString() === reset.replace('Z', '.000Z'), 'Reset unklar');
  }
  return { pause: c.id, step, pr: Number(pr), reason, reset };
}

function identity(env, event, get) {
  const number = event.issue.number, c = event.comment;
  guard(env.GITHUB_REPOSITORY === repo && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_EVENT_NAME === 'issue_comment' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_ACTOR_ID === '330038437' && env.GITHUB_TRIGGERING_ACTOR === 'joern211' &&
    /^[1-9]\d*$/.test(env.GITHUB_RUN_ID) && event.repository.full_name === repo &&
    event.action === 'created' && event.sender.id === 330038437 && !event.issue.pull_request &&
    env.QA06_ISSUE === String(number) && ['record', 'subscription-only'].includes(env.QA06_MODE) &&
    owner(c) && c.created_at === c.updated_at && Number.isSafeInteger(c.id), 'Kein freigegebener Pilot');
  const order = checkOrder(number, get, event.issue);
  guard(order.status === 'FREIGEGEBEN' && order.hold > 0, 'QA02 oder Pause fehlt');
  const history = list(get, 'issues/' + number + '/comments').filter(x => owner(x) && /^\/qa06\b/.test(x.body.trim()));
  const last = history.at(-1);
  guard(last?.id === c.id && last.body === c.body && last.created_at === c.created_at &&
    last.updated_at === c.updated_at, 'Befehl ersetzt oder verändert');
  const pause = history.find(x => x.id === order.hold);
  guard(pause && (pause === last || history.at(-2) === pause), 'Manuelle Übernahme oder frühere Fortsetzung');
  guard(sha.test(env.GITHUB_SHA) && get('git/ref/heads/main').object.sha === env.GITHUB_SHA, 'main geändert');
  return { ...parsePause(pause), number, digest: order.digest, approval: order.approvalId,
    base: env.GITHUB_SHA, paket: order.paket };
}

function revision(ctx, get, env) {
  const { number, pr, base, pause } = ctx;
  let branch = 'qa03/issue-' + number;
  if (!pr) {
    const pulls = get('pulls?state=all&head=joern211:' + branch);
    guard(Array.isArray(pulls) && !pulls.length, 'PR bereits vorhanden');
    const head = get('git/ref/heads/' + branch).object.sha;
    guard(sha.test(head), 'Reservierung fehlt');
    return { ...ctx, branch, head, ci: null, attempts: [], saved: head === base ? 'Branch reserviert' : 'Commit gesichert' };
  }
  const pull = get('pulls/' + pr);
  guard(pull.number === pr && pull.state === 'open' && pull.merged === false && pull.base.ref === 'main' &&
    pull.base.sha === base && pull.base.repo.full_name === repo && pull.head.repo.full_name === repo &&
    (qa03Author(pull, env) || owner(pull)) && sha.test(pull.head.sha) &&
    binding(pull, get, pause, env)?.number === number, 'Fremder oder geänderter PR');
  branch = pull.head.ref;
  const head = pull.head.sha;
  guard(get('git/ref/heads/' + branch).object.sha === head, 'Branch geändert');
  const runs = list(get, 'actions/workflows/ci.yml/runs?event=pull_request&head_sha=' + head, 'workflow_runs');
  const latest = runs.filter(r => r.head_branch === branch).sort((a,b) => b.id - a.id)[0];
  const attempts = get('git/matching-refs/tags/qa05/pr-' + pr + '/').map(t => t.object.sha);
  guard(attempts.every(id => sha.test(id)), 'Budget unklar');
  guard(!latest || (Number.isSafeInteger(latest.run_attempt) && latest.run_attempt > 0),
    'CI-Versuch unklar');
  return { ...ctx, branch, head, ci: latest?.id ?? null, ciAttempt: latest?.run_attempt ?? null,
    attempts, saved: 'PR-Commit gesichert' };
}

function writeTag(get, tag, data) {
  const obj = get('git/tags', { tag, message: JSON.stringify(data), object: data.head, type: 'commit' });
  guard(sha.test(obj.sha), 'Markierung fehlt');
  const ref = 'refs/tags/' + tag;
  const result = get('git/refs', { ref, sha: obj.sha });
  guard(result.ref === ref && result.object.sha === obj.sha, 'Markierung unbestätigt');
}

function readTag(get, name) {
  const ref = get('git/ref/tags/' + name);
  guard(ref.ref === 'refs/tags/' + name && ref.object.type === 'tag' && sha.test(ref.object.sha), 'Marke unklar');
  const tag = get('git/tags/' + ref.object.sha);
  const data = JSON.parse(tag.message);
  guard(tag.tag === name && tag.sha === ref.object.sha && tag.object.type === 'commit' &&
    data.head === tag.object.sha && sha.test(data.head), 'Marke ungültig');
  return data;
}

export function record(env, event, get) {
  const ctx = identity(env, event, get);
  guard(ctx.pause === event.comment.id, 'Kein Pausenereignis');
  const p = revision(ctx, get, env);
  writeTag(get, checkpoint(p), p);
  return p;
}

function idle(env, get) {
  for (const status of ['in_progress', 'queued', 'waiting', 'pending', 'requested']) {
    const runs = list(get, 'actions/runs?status=' + status, 'workflow_runs');
    guard(runs.every(r => String(r.id) === env.GITHUB_RUN_ID ||
      !/^\.github\/workflows\/(?:qa0[34568][^/]*|ci)\.yml$/.test(r.path) && typeof r.path === 'string'),
    'Anderer Lauf aktiv');
  }
}

export function inspect(env, event, io, reserved = false, now = Date.now(), expectedHead) {
  const { get } = io;
  const ctx = identity(env, event, get);
  const c = event.comment, confirmed = Date.parse(c.created_at);
  guard(env.QA06_MODE === 'subscription-only' && env.QA06_PILOT === String(ctx.pause) &&
    c.body === '/qa06 bereit ' + ctx.pause && ctx.reason === 'limit' &&
    confirmed >= Date.parse(ctx.reset) && confirmed <= now && now - confirmed <= 45 * 60000,
  'Kein frischer Verfügbarkeitsnachweis nach Reset');
  const p = readTag(get, checkpoint(ctx));
  const live = revision(ctx, get, env);
  if (expectedHead && p.step === 'QA03' && expectedHead !== p.head) {
    // QA03.publish passes its own freshly created commit at its final guard.
    guard(live.head === expectedHead && p.head === p.base, 'Veröffentlichung unbestätigt');
    live.head = p.head;
    live.saved = p.saved;
  }
  if (reserved && p.step === 'QA05') {
    guard(live.attempts.length === p.attempts.length + 1, 'Versuch fehlt');
    live.attempts.pop(); // QA05 validates this exact reservation independently.
  }
  guard(same(live, p), 'Auftrag, Stand, CI oder Budget geändert');
  const use = { head: p.head, pause: p.pause, ready: c.id, run: env.GITHUB_RUN_ID };
  if (reserved) guard(same(readTag(get, spent(p)), use), 'Fremder Versuch');
  else {
    const refs = get('git/matching-refs/tags/' + spent(p));
    guard(Array.isArray(refs) && !refs.length, 'Fortsetzung verbraucht');
  }
  idle(env, get);
  if (p.step === 'QA03') {
    if (appScope(env, p.number)) requireMainRules(get('rules/branches/main'));
    guard(env.QA03_MODE === 'subscription-only' && p.head === p.base, 'Gesicherten Commit manuell prüfen');
    return { p, use };
  }
  guard(Number.isSafeInteger(p.ci) && p.ci > 0, 'CI fehlt');
  const pull = get('pulls/' + p.pr);
  const run = get('actions/runs/' + p.ci);
  guard(run.id === p.ci && run.run_attempt === p.ciAttempt && run.workflow_id === get('actions/workflows/ci.yml').id &&
    pull.head.sha === p.head && pull.base.sha === p.base && pull.state === 'open' &&
    binding(pull, get, p.pause, env)?.number === p.number, 'Prüfstand geändert');
  const review = evidence(p.pr, p.head, p.base, list(get, 'pulls/' + p.pr + '/reviews'),
    list(get, 'pulls/' + p.pr + '/comments'), list(get, 'issues/' + p.pr + '/comments'));
  if (p.step === 'QA04') {
    checkCI(run, pull, get);
    return { p, use, review }; // Reconcile only. Never resend a request.
  }
  guard(!['OFFEN_UNKLAR', 'OFFEN_ANGEFRAGT', 'REVIEW_LAEUFT', 'REVIEW_OHNE_BEFUND',
    'REVIEW_BEFUNDE_ERLEDIGT'].includes(review.state), 'Review abwarten oder manuell abgleichen');
  const fix = correction.inspect(env, event, io, reserved, p);
  guard(fix && fix.mark.head === p.head && fix.mark.approval === p.approval, 'Kein zulässiger Korrekturschritt');
  return { p, use, fix };
}

export function reserve(env, event, io, now) {
  const { p, use, review } = inspect(env, event, io, false, now);
  writeTag(io.get, spent(p), use);
  if (p.step === 'QA05') guard(correction.claim(env, event, io, p), 'Korrektur nicht reserviert');
  return { p, review };
}
