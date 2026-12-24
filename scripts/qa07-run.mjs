import { appendFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { io } from './qa05-run.mjs';
import { guard } from './qa05-evidence.mjs';
import { inspect, claim, publish } from './qa07.mjs';

export function target(env, operation) {
  guard(env.GITHUB_REPOSITORY === 'joern211/quiz-platform' && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_RUN_ATTEMPT === '1' && ['workflow_dispatch', 'workflow_run', 'schedule', 'issue_comment',
      'issues', 'push'].includes(env.GITHUB_EVENT_NAME), 'Unzulässiges Ereignis');
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  if (manual) guard(env.GITHUB_ACTOR_ID === '330038437' && env.GITHUB_TRIGGERING_ACTOR === 'joern211',
    'Manueller Start nur durch Eigentümer');
  const number = manual ? env.INPUT_PR : env.QA07_PR;
  guard(/^[1-9]\d*$/.test(number) && Number.isSafeInteger(Number(number)), 'Ungültiges Ziel');
  if (operation === 'preview') guard(manual, 'Nur manuelle Vorschau');
  else guard(['claim', 'publish'].includes(operation) && env.QA07_MODE === 'github-report' &&
    number === env.QA07_PR && (!manual || env.INPUT_PUBLISH === 'true'), 'Pilot nicht aktiviert');
  return Number(number);
}

function main(env, operation) {
  const number = target(env, operation);
  const output = (key, value) => appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
  const summary = body => appendFileSync(env.GITHUB_STEP_SUMMARY, body + '\n');
  if (operation === 'publish') {
    const report = publish(number, io, { fingerprint: env.FINGERPRINT, report: env.CREATE === 'true',
      notice: env.NOTIFY === 'true' });
    return summary(report.body);
  }
  const r = inspect(number, io);
  if (!r) return summary('Kein gebundener QA02-Auftrag. Keine Veröffentlichung.');
  if (operation === 'preview') return summary(r.body);
  const ticket = claim(r, io.get);
  output('fingerprint', ticket.fingerprint);
  output('create', ticket.report);
  output('notify', ticket.notice);
  if (r.ready && !r.notified && !ticket.notice) summary('Hinweis schon reserviert. Zustellung im PR manuell prüfen.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.env, process.argv[2]); } catch {
    const message = 'QA07 offen. Frühere Empfehlungen nicht verwenden. PR, Freigabe, Lauf und Reservierungen prüfen. Keine blinde Wiederholung.';
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  }
}
