// is-main.mjs — true when the file at `url` is the script node was started with, through a link too.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isMain(url) {
  try { return realpathSync(process.argv[1]) === fileURLToPath(url); } catch { return false; }
}
