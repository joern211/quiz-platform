import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { validateFiles } from './qa03.mjs';
import { binding, qa03Author, list } from './qa04.mjs';
import { guard, evidence } from './qa05-evidence.mjs';
import { appScope, authorizePublication, appBot, requireMainRules } from './qa08-auth.mjs';

const repo = 'joern211/quiz-platform';
const sha = /^[a-f0-9]{40}$/;
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const prefix = number => 'qa05/pr-' + number + '/';
const headline = m => 'QA05 #' + m.number + ' · ' + m.slot + '/2 · ' + m.cause;
const editable = path => !/(?:^|[./_-])(?:tests?|specs?|__tests__|fixtures?|mocks?|e2e|__mocks__|snapshots?)(?:[./_-]|$)/i.test(path);

export function history(number, get) {
  const refs = get('git/matching-refs/tags/' + prefix(number));
  guard(Array.isArray(refs) && refs.length <= 2, 'Unklares Budget');
  return refs.map(({ ref, object }, index) => {
    const name = prefix(number) + (index + 1);
    guard(ref === 'refs/tags/' + name && object.type === 'tag' && sha.test(object.sha), 'Versuchsmarke fehlt');
    const tag = get('git/tags/' + object.sha);
    const m = JSON.parse(tag.message);
    guard(tag.tag === name && tag.sha === object.sha && tag.object.type === 'commit' &&
      tag.object.sha === m.head && sha.test(m.head) && m.slot === index + 1 && m.number === number &&
      Array.isArray(m.keys) && m.keys.length > 0, 'Ungültige Versuchsmarke');
    return m;
  });
}

// Never check out a PR tree. Only read bounded regular blobs at their immutable IDs.
function snapshot(pr, get) {
  const changes = list(get, 'pulls/' + pr.number + '/files');
  guard(changes.length === pr.changed_files && changes.every(c => ['modified', 'added'].includes(c.status)),
    'Änderungen nicht vollständig oder außerhalb QA03');
  validateFiles(changes.map(c => ({ path: c.filename, content: '' })));
  const tree = get('git/trees/' + pr.head.sha + '?recursive=1');
  guard(tree.truncated === false, 'Baum unvollständig');
  let size = 0;
  return validateFiles(changes.map(({ filename: path, sha: id }) => {
    const item = tree.tree.find(t => t.path === path);
    guard(item?.type === 'blob' && item.mode === '100644' && sha.test(id) && item.sha === id &&
      (size += item.size) <= 524288, 'Kein regulärer Text');
    const blob = get('git/blobs/' + id);
    guard(blob.encoding === 'base64' && blob.sha === id, 'Blob fehlt');
    const bytes = Buffer.from(blob.content, 'base64');
    guard(bytes.toString().length > 0 && bytes.equals(Buffer.from(bytes.toString())), 'Kein UTF-8-Text');
    return { path, content: bytes.toString() };
  }));
}

export function inspect(env, event, io, reserved = false, resume) {
  const { get } = io;
  const source = resume ? get('actions/runs/' + resume.ci) : event.workflow_run;
  // Repository-wide mode is explicit and mutually exclusive with the single-PR pilot.
  const queue = env.QA05_SCOPE === 'approved-qa02' && !env.QA05_PR && !env.QA05_PILOT;
  guard(queue || (!env.QA05_SCOPE && env.QA05_PR && env.QA05_PILOT), 'QA05-Modus nicht eindeutig');
  const match = /^(?:CI PR|QA05 review) ([1-9]\d*) [a-f0-9]{40} (?:[a-f0-9]{40}|[1-9]\d*)$/.exec(source.display_title);
  const number = queue ? Number(match?.[1]) : Number(env.QA05_PR);
  guard(resume ? env.GITHUB_EVENT_NAME === 'issue_comment' && event.action === 'created' &&
    env.GITHUB_ACTOR_ID === '330038437' && env.QA06_MODE === 'subscription-only' &&
    event.comment.body === '/qa06 bereit ' + resume.pause && resume.pr === number &&
    source.event === 'pull_request' && source.id === resume.ci :
    env.GITHUB_EVENT_NAME === 'workflow_run' && event.action === 'completed', 'Ungültiges Ereignis');
  guard(env.GITHUB_REPOSITORY === repo && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_RUN_ATTEMPT === '1' &&
    env.QA05_MODE === 'subscription-only' && env.QA03_MODE === 'subscription-only' &&
    Number.isSafeInteger(number) && number > 0 && /^[1-9]\d*$/.test(env.GITHUB_RUN_ID) &&
    source.head_repository.full_name === repo &&
    Number.isSafeInteger(source.id) && ['pull_request', 'pull_request_review'].includes(source.event),
  'Kein Pilot oder unerlaubter Auslöser');
  const pr = get('pulls/' + number);
  const branch = pr.head.ref, head = pr.head.sha, base = pr.base.sha;
  guard(pr.number === number && qa03Author(pr, env) && typeof pr.draft === 'boolean' && pr.merged === false && pr.state === 'open' &&
    pr.base.ref === 'main' && pr.base.repo.full_name === repo && pr.head.repo.full_name === repo &&
    /^qa03\/issue-[1-9]\d*$/.test(branch) && sha.test(head) && sha.test(base) && base === env.GITHUB_SHA,
  'Kein passender QA03-PR');
  const prior = history(number, get);
  const current = reserved ? prior.pop() : null;
  guard(prior.length < 2 && !prior.some(t => t.head === head), 'Versuch bereits verbraucht');
  const previous = prior[0];
  const proof = evidence(source, pr, io);
  if (!proof && !reserved) return null;
  guard(proof, 'Befund entfallen');
  const files = snapshot(pr, get);
  const allowed = files.filter(f => editable(f.path)).map(f => f.path);
  guard(allowed.length && (!proof.notes || proof.notes.every(n => allowed.includes(n.path))),
    'Korrektur außerhalb der freigegebenen Dateien');
  const keys = proof.test ? [hash(proof.test)] :
    proof.notes.map(n => hash([n.path, n.body.replace(/\s+/g, ' ').toLowerCase()]));
  guard(!previous || !keys.some(k => previous.keys.includes(k)), 'Identischer Fehler');
  const order = binding(pr, get, resume?.pause, env);
  const app = appScope(env, order.number);
  guard(!appBot(pr, env) || app, 'QA08-App-Auftrag ohne aktiven Veröffentlichungspfad');
  if (app) requireMainRules(get('rules/branches/main'));
  const issue = get('issues/' + order.number);
  guard(hash([repo, order.number, issue.title, issue.body]) === order.digest &&
    (queue || env.QA05_PILOT === (previous?.head ?? head) + '/' + order.approvalId), 'Pilotfreigabe passt nicht');
  const commit = get('git/commits/' + head);
  const initial = pr.title + '\n\nRefs #' + order.number + '\nQA02 ' + order.digest;
  guard(commit.sha === head && commit.parents.length === 1 && commit.parents[0].sha === (previous?.head ?? base) &&
    (previous ? previous.base === base && previous.digest === order.digest &&
      previous.approval === order.approvalId && commit.message.startsWith(headline(previous) + '\n\nQA05 run ' + previous.run + '\n') :
      commit.message.trimEnd() === initial), 'Parallele Änderung oder unbestätigter Vorgänger');
  const mark = { number, branch, head, base, slot: prior.length + 1, run: env.GITHUB_RUN_ID,
    approval: order.approvalId, digest: order.digest, ci: proof.ci, ciAttempt: proof.attempt,
    cause: proof.test ? proof.test.step + ' ' + proof.test.file : 'Codex ' + proof.notes.map(n => n.id).join(','),
    keys, proof: hash(proof) };
  if (reserved) guard(hash(current) === hash(mark), 'Versuch oder Befund inzwischen geändert');
  guard(get('git/ref/heads/main').object.sha === base && get('git/ref/heads/' + branch).object.sha === head,
    'Revision inzwischen geändert');
  return { mark, files, allowed, proof, order: issue.body };
}

export function claim(env, event, io, resume) {
  const ctx = inspect(env, event, io, false, resume);
  if (!ctx) return null;
  const m = ctx.mark;
  const tag = prefix(m.number) + m.slot;
  const obj = io.get('git/tags', { tag, message: JSON.stringify(m), object: m.head, type: 'commit' });
  guard(sha.test(obj.sha), 'Tag fehlt');
  // Create-only. A competing delivery must never fall through to the next slot.
  const ref = 'refs/tags/' + tag;
  const result = io.get('git/refs', { ref, sha: obj.sha });
  guard(result.ref === ref && result.object.sha === obj.sha, 'Reservierung nicht bestätigt');
  return m;
}

const mutation = 'mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}';

export function publish(env, event, io, output, resume, lookupApp) {
  const files = validateFiles(output.files);
  const ctx = inspect(env, event, io, true, resume);
  const m = ctx.mark;
  authorizePublication(env, Number(m.branch.slice('qa03/issue-'.length)), lookupApp,
    () => io.get('rules/branches/main'));
  guard(output.head === m.head && files.every(f => ctx.allowed.includes(f.path) && f.content.trim() &&
    f.content.trim() !== ctx.files.find(x => x.path === f.path).content.trim()), 'Kein Fortschritt oder falscher Pfad');
  const input = {
    branch: { repositoryNameWithOwner: repo, branchName: m.branch }, expectedHeadOid: m.head,
    message: { headline: headline(m), body: 'QA05 run ' + m.run + '\nQuelle ' + m.head + ', CI ' + m.ci +
      '\nKorrektur in ' + files.map(f => f.path).join(', ') + '\nOffen: CI, QA01 und QA04 für neuen Stand prüfen.' },
    fileChanges: { additions: files.map(f => ({ path: f.path, contents: Buffer.from(f.content).toString('base64') })) }
  };
  const id = io.graph(mutation, { input }).createCommitOnBranch.commit.oid;
  guard(sha.test(id) && id !== m.head, 'Commit unbestätigt');
  return id;
}
