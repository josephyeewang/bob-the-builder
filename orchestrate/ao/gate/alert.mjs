// Alerts to the owner's phone and email with no new service (L1373 (1)): an issue in the configured alerts repository,
// assigned to the owner and naming them, so GitHub emails them and its phone app pushes it. One issue per key, kept
// open; a later alert for the same key is a comment on it.
//
//   alert(text, key, { cfg, io }) → { sent: true } | { sent: false, deduped: true } | { sent: false, error }
//
// Once a day per key: a key already sent today (the Mac's local date) is not sent again. Only a delivered alert counts
// as sent, so a failed one is tried again on the next pass.
//
// GitHub tells no one about their own actions: an issue the owner's own login opens does not reach the owner's phone.
// So the alerts are posted with a separate login when `alerts.tokenFile` names one (a token that can write issues in the
// alerts repository only), handed to gh in its environment, never on its command line. Without it they are posted as
// the owner, and reach them only by email, and only with "Include your own updates" on in GitHub's settings.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOwnerFile, NO_ALERTS_TOKEN } from '../review/config.mjs';
import { registerSecret } from '../../shared/secret-guard.mjs';

export const TITLE_PREFIX = 'Bob alert: ';

const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const keyFile = (cfg, key) => join(cfg.stateDir, 'alerts', `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);

export function sentToday(cfg, key, now) {
  try { return JSON.parse(readFileSync(keyFile(cfg, key), 'utf8')).day === localDay(now); } catch { return false; }
}

function markSent(cfg, key, now) {
  const file = keyFile(cfg, key);
  mkdirSync(join(cfg.stateDir, 'alerts'), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ key, day: localDay(now), time: now.toISOString() })}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * The second login's token, read from its owner-only file (L1374: no token, no alerts). Throws a plain reason. The jobs
 * call it at start, so a missing or open token file stops them before anything is reviewed or merged unannounced.
 */
export function alertsToken(cfg) {
  if (!cfg.alerts?.tokenFile) throw new Error(NO_ALERTS_TOKEN);
  return registerSecret(readOwnerFile(cfg.alerts.tokenFile, 'the alerts token file'));
}

export async function alert(text, key, { cfg, io }) {
  const now = io.now();
  if (typeof key !== 'string' || !key.trim()) return { sent: false, error: 'an alert needs a key' };
  if (sentToday(cfg, key, now)) return { sent: false, deduped: true };
  let env;
  try { env = { GH_TOKEN: alertsToken(cfg) }; } catch (e) { return { sent: false, error: e.message }; }
  const repo = cfg.alerts.repo;
  const title = `${TITLE_PREFIX}${key}`.slice(0, 200);
  const body = `@${cfg.ownerLogin} ${text}\n\n<sub>key: ${key} · ${now.toISOString()} · sent at most once a day per key</sub>\n`;
  const list = await io.gh(['issue', 'list', '--repo', repo, '--state', 'open', '--limit', '200', '--json', 'number,title'], { env });
  if (list.code !== 0) return { sent: false, error: `can't list ${repo}'s issues (${list.code})` };
  let open;
  try { open = JSON.parse(list.stdout).find((i) => i.title === title); } catch { return { sent: false, error: 'the issue list is not JSON' }; }
  let r;
  if (open) {
    r = await io.gh(['issue', 'comment', String(open.number), '--repo', repo, '--body-file', '-'], { env, input: body });
  } else {
    r = await io.gh(['issue', 'create', '--repo', repo, '--title', title, '--body-file', '-', '--assignee', cfg.ownerLogin], { env, input: body });
    // A login that may not assign still names the owner in the body, which notifies them.
    if (r.code !== 0) r = await io.gh(['issue', 'create', '--repo', repo, '--title', title, '--body-file', '-'], { env, input: body });
  }
  if (r.code !== 0) return { sent: false, error: `GitHub refused the alert (${r.code})` };
  markSent(cfg, key, now);
  return { sent: true };
}
