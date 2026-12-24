import { execFileSync } from 'node:child_process';
import process from 'node:process';

export const repo = 'joern211/quiz-platform';

function require(ok, message) {
  if (!ok) throw Error(message);
}

export function appIdentity(env = process.env) {
  const slug = env.QA08_APP_SLUG;
  const rawId = env.QA08_APP_BOT_ID;
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug) ||
      typeof rawId !== 'string' || !/^[1-9]\d*$/.test(rawId)) return null;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || [330038437, 41898282, 199175422].includes(id)) return null;
  return { slug, id, login: slug + '[bot]' };
}

export function appBot(item, env = process.env) {
  const app = appIdentity(env);
  return Boolean(app && item.user?.id === app.id && item.user.login === app.login && item.user.type === 'Bot');
}

// Explicitly opt in only after configuring the protected publication environment.
// The pilot cannot spend model budget or publish for a different order.
export function appScope(env, issue) {
  const mode = env.QA08_MODE || '';
  if (!mode) return null;
  require(['app-pilot', 'app'].includes(mode) && env.GITHUB_REPOSITORY === repo &&
    env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.QA04_MODE !== 'github-comment', 'QA08-Modus unzulässig oder doppelter Review-Auslöser');
  const app = appIdentity(env);
  require(app && typeof env.QA08_APP_CLIENT_ID === 'string' &&
    /^[A-Za-z0-9.]{4,100}$/.test(env.QA08_APP_CLIENT_ID), 'QA08-App-Konfiguration fehlt');
  require(Number.isSafeInteger(issue) && issue > 0 &&
    (mode === 'app-pilot' ? env.QA08_ISSUE === String(issue) : !env.QA08_ISSUE), 'QA08-Auftrag nicht aktiviert');
  return app;
}

// Metadata-read endpoint lists active, applicable rules only. The setup also
// requires an empty bypass list, which an installation token may not be able to read.
export function requireMainRules(rules) {
  require(Array.isArray(rules), 'main-Regeln nicht abrufbar');
  const required = ['CI', 'E2E', 'QA01'];
  const candidates = rules.filter(r => r.type === 'required_status_checks' &&
    r.parameters?.strict_required_status_checks_policy === true &&
    required.every(context => r.parameters.required_status_checks?.some(c =>
      c.context === context && c.integration_id === 15368)));
  require(candidates.some(c => Number.isSafeInteger(c.ruleset_id) &&
    ['pull_request', 'non_fast_forward', 'deletion'].every(type =>
      rules.some(r => r.type === type && r.ruleset_id === c.ruleset_id))), 'Aktiver main-Schutz mit allen Pflichtprüfungen fehlt');
}

const ghRead = endpoint => JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', endpoint], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000
}));

function lookupBot(login) {
  return ghRead('users/' + encodeURIComponent(login));
}

// No access token or app key is ever passed to the model. In app mode the
// publication job must have the verified app action result; no fallback to
// GITHUB_TOKEN if token issuance failed or a different app was configured.
export function authorizePublication(env, issue, lookup = lookupBot,
  rules = () => ghRead('repos/' + repo + '/rules/branches/main')) {
  const app = appScope(env, issue);
  if (!app) {
    require(!env.QA08_ACTUAL_SLUG, 'Unerwarteter App-Token im bisherigen Modus');
    return null;
  }
  require(env.QA08_ACTUAL_SLUG === app.slug && typeof env.GH_TOKEN === 'string' &&
    env.GH_TOKEN.length > 0, 'QA08-App-Token fehlt oder gehört zu einer anderen App');
  require(appBot({ user: lookup(app.login) }, env), 'QA08-Bot-Identität nicht bestätigt');
  requireMainRules(rules());
  return app;
}
