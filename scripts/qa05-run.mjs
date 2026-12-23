import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, readFileSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { api } from './qa02.mjs';
import { validateFiles } from './qa03.mjs';
import { guard } from './qa05-evidence.mjs';
import { claim, inspect, publish } from './qa05.mjs';

function gh(path, data) {
  return execFileSync('gh', ['api', '--hostname', 'github.com', path, ...(data ? ['--input', '-'] : [])],
    { input: JSON.stringify(data), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 16777216 });
}
export const io = {
  get: api,
  logs: id => gh('repos/joern211/quiz-platform/actions/jobs/' + id + '/logs'),
  graph(query, variables) {
    const result = JSON.parse(gh('graphql', { query, variables }));
    guard(!result.errors && result.data, 'GraphQL fehlgeschlagen');
    return result.data;
  }
};

function read(path) {
  const stat = lstatSync(path);
  guard(stat.isFile() && stat.nlink === 1 && stat.size <= 1048576 && realpathSync(path) === resolve(path),
    'Ungültige Ergebnisdatei');
  return readFileSync(path, 'utf8');
}
export function stage(ctx, work, manifest) {
  mkdirSync(work);
  for (const { path, content } of validateFiles(ctx.files)) {
    const target = resolve(work, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, { flag: 'wx' });
  }
  writeFileSync(resolve(work, 'auftrag.json'), JSON.stringify({ order: ctx.order, allowed: ctx.allowed,
    evidence: ctx.proof }), { flag: 'wx' });
  writeFileSync(manifest, JSON.stringify({ head: ctx.mark.head, files: ctx.files, allowed: ctx.allowed }), { flag: 'wx' });
}
export function collect(result, work, manifest) {
  guard(result === 'success', 'Modelllauf nicht erfolgreich');
  const { head, files, allowed } = JSON.parse(read(manifest));
  const changes = [];
  for (const f of validateFiles(files)) {
    const content = read(resolve(work, f.path));
    if (content === f.content) continue;
    guard(allowed.includes(f.path), 'Geschützte Datei verändert');
    changes.push({ path: f.path, content });
  }
  return { head, files: validateFiles(changes) };
}

function main(env, command) {
  const work = 'qa05-work', manifest = env.RUNNER_TEMP + '/qa05-source.json';
  const summary = message => appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n');
  if (command === 'collect') {
    const data = collect(env.CLAUDE_RESULT, work, manifest);
    writeFileSync(env.RUNNER_TEMP + '/qa05.json', JSON.stringify(data), { flag: 'wx' });
    return;
  }
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  if (command === 'claim') {
    const m = claim(env, event, io);
    if (!m) return summary('Kein aktueller offener Codex-Befund. QA04 separat prüfen.');
    summary('QA05 #' + m.number + ' · Versuch ' + m.slot + '/2 für ' + m.head + ' · ' + m.cause +
      '\n\nBei Abbruch pausieren und QA01 prüfen. Keine Wiederholung.');
    appendFileSync(env.GITHUB_OUTPUT, 'reserved=yes\n');
  } else if (command === 'start') {
    stage(inspect(env, event, io, true), work, manifest);
  } else if (command === 'publish') {
    const data = JSON.parse(read(env.RUNNER_TEMP + '/qa05-download/qa05.json'));
    const id = publish(env, event, io, data);
    summary('Korrektur ' + id + ' für ' + data.head +
      '. Neue PR-CI, QA01 und QA04 offen. Falls der Lauf fehlt, CI manuell freigeben oder PR erneut öffnen.');
  } else throw Error('Unbekannter Schritt');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.env, process.argv[2]); } catch {
    const msg = 'QA05 pausiert. QA01, Freigabe, Kontingent, Tags, Revision und aktuelle CI bzw. offene Threads prüfen. Kein automatischer Neustart.';
    process.stderr.write(msg + '\n');
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, msg + '\n');
    process.exitCode = 1;
  }
}
