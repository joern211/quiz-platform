import { appendFileSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import * as draft from './qa03.mjs';
import * as review from './qa04.mjs';
import * as correction from './qa05.mjs';
import { io, stage, collect } from './qa05-run.mjs';
import { guard } from './qa05-evidence.mjs';
import { authorizePublication } from './qa08-auth.mjs';
import { inspect, record, reserve } from './qa06.mjs';

export function describePause(p) {
  return [
    '### QA06 · PAUSIERT · ' + p.step + ' · ' + p.reason,
    'Auftrag #' + p.number + ' · ' + (p.pr ? 'PR #' + p.pr : 'reservierter Branch') +
      ' · ' + p.saved + ' · Pause ' + p.pause,
    'Basis ' + p.base + ' · Quelle ' + p.head + ' · CI ' + (p.ci ?? 'offen') +
      ' · verbrauchte QA05-Versuche ' + p.attempts.length,
    'Reset ' + (p.reset === '-' ? 'unbekannt, manuell klären' : p.reset + ' · Verfügbarkeit danach separat bestätigen'),
    p.pr ? 'Vor Fortsetzung bash scripts/qa01-resume.sh ' + p.pr + ' ausführen.' :
      'Branch ' + p.branch + ' und vorhandene PRs prüfen. Keine neue Reservierung.'
  ].join('\n\n');
}

function main(env, command) {
  const manifest = env.RUNNER_TEMP + '/qa06-source.json';
  const work = 'qa05-work';
  const summary = message => appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n');
  const output = (key, value) => appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
  if (command === 'collect') {
    guard(env.CLAUDE_RESULT === 'success', 'Kein erfolgreiches Ergebnis');
    const data = env.STEP === 'QA05' ? collect(env.CLAUDE_RESULT, work, manifest) :
      { ...JSON.parse(readFileSync(manifest, 'utf8')), files: draft.collect(env.GITHUB_SHA) };
    writeFileSync(env.RUNNER_TEMP + '/qa06.json', JSON.stringify(data), { flag: 'wx' });
    return;
  }
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  if (command === 'gate' && event.comment.body.startsWith('/qa06 pause ')) {
    return summary(describePause(record(env, event, io.get)));
  }
  guard(typeof review.handoff === 'function', 'QA04-Nachbesserung fehlt auf main');
  if (command === 'gate') {
    const preview = inspect(env, event, io);
    if (preview.p.step !== 'QA04') draft.requireSubscription(env.SUBSCRIPTION);
    const result = reserve(env, event, io);
    if (result.review) return summary('QA04 · Status nach Reset\n\n' + review.describe(result.review) +
      '\n\nKeine Anfrage versandt. Bestehende automatische Reviews und offene Threads über QA01 abgleichen.');
    summary('QA06 · ' + result.p.step + ' einmalig reserviert. Bei Abbruch manuell prüfen.');
    return output('step', result.p.step);
  }
  const { p, fix } = inspect(env, event, io, true);
  guard(env.STEP === p.step && ['QA03', 'QA05'].includes(p.step), 'Schritt geändert');
  if (command === 'start') {
    if (fix) return stage(fix, work, manifest);
    const { approval, digest, base } = p;
    writeFileSync(manifest, JSON.stringify({ approval, digest, base }), { flag: 'wx' });
    return output('order', JSON.stringify({ title: event.issue.title, body: event.issue.body }));
  }
  guard(command === 'publish', 'Unbekannter Schritt');
  const file = env.RUNNER_TEMP + '/qa06-download/qa06.json';
  const stat = lstatSync(file);
  guard(stat.isFile() && stat.size <= 1048576, 'Ungültiges Ergebnis');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const saved = fix ? correction.publish(env, event, io, data, p) :
    draft.publish(p, data, expected => inspect(env, event, io, true, Date.now(), expected).p, io.get,
      authorizePublication(env, p.number));
  summary('Gesichert · ' + (fix ? 'Commit ' : 'Draft #') + saved +
    '. Stand prüfen, QA06-Sperre ausdrücklich beenden und neue PR-CI, QA01 und QA04 abgleichen.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.env, process.argv[2]); } catch {
    const message = 'QA06 pausiert. QA01, Auftrag, Pausen-ID, Reset, Verfügbarkeit, laufende Arbeiten und Tags prüfen. Kein automatischer Neuversuch.';
    process.stderr.write(message + '\n');
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
    process.exitCode = 1;
  }
}
