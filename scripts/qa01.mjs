import process from 'node:process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function evaluate(ci, e2e) {
  if (ci === 'success' && e2e === 'success') return 'PASS';
  if ([ci, e2e].includes('failure')) return 'FAIL';
  return 'INCOMPLETE';
}

export function record(env) {
  const { QA_CI: ci, QA_E2E: e2e, QA_HEAD: head, GITHUB_SHA: tested } = env;
  if (![head, tested].every(s => /^[a-f0-9]{40}$/.test(s))) throw Error('Missing commit identity');
  return {
    version: 1, head, tested, event: env.GITHUB_EVENT_NAME,
    run: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT,
    ci, e2e, outcome: evaluate(ci, e2e), aiReview: 'UNVERIFIED',
    scope: 'CI + Chromium E2E'
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = record(process.env);
  writeFileSync('qa01.json', JSON.stringify(r, null, 2) + '\n');
  const message = [
    '## QA01 · ' + r.outcome, '',
    'PR-Stand bzw. Quellstand `' + r.head + '`  ',
    'Getesteter Stand `' + r.tested + '`  ',
    'Lauf ' + r.run + ', Versuch ' + r.attempt, '',
    '| Bereich | Ergebnis |', '| --- | --- |',
    '| Build, Typen, Lint, Server und Web | ' + r.ci + ' |',
    '| Chromium E2E | ' + r.e2e + ' |',
    '| Unabhängige fachliche Prüfung | separat prüfen |', '',
    r.outcome === 'PASS' ? 'Technische Tests bestanden. Keine automatische Merge-Freigabe.'
      : 'Offen. Fehlgeschlagene Jobs prüfen. Bei Codeänderung neuen Stand testen.', ''
  ].join('\n');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, message);
  if (r.outcome !== 'PASS') process.exitCode = 1;
}
