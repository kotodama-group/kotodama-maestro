import { execFileSync } from 'node:child_process';

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// CI checks out all tags. Both packaging and GitHub Release validation use the same snapshot.
export function releaseVersion(cwd, commit, base) {
  if (!stable.test(base)) throw new Error(`Invalid package version: ${base}`);
  const highest = (...args) => execFileSync('git', ['tag', '--sort=-version:refname', ...args, '--list', 'v*'],
    { cwd, encoding: 'utf8' }).split('\n').map(tag => tag.slice(1)).find(v => stable.test(v));
  const tagged = highest('--points-at', commit);
  if (tagged) return { version: tagged, tagged: true };

  const latest = highest();
  if (!latest) return { version: base, tagged: false };
  const [major, minor, patch] = latest.split('.');
  const version = base.localeCompare(latest, 'en', { numeric: true }) > 0
    ? base : `${major}.${minor}.${BigInt(patch) + 1n}`;
  return { version, tagged: false };
}
