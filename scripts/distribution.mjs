import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseVersion } from './release-version.mjs';
import { getLocalVersionInfo, checkForUpdate } from '../dist/gateway/updater.js';
import { planRelease, publish } from './github-release.mjs';
import { startupBanner, installDesktop, removeDesktop } from '../dist/gateway/desktop.js';

const dir = mkdtempSync(join(tmpdir(), 'maestro preview '));
try {
  // Use a real repository to exercise lightweight and annotated tags, numeric ordering and reruns.
  const repo = join(dir, 'source');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ version: '0.13.3' }));
  git('add', 'package.json');
  git('commit', '-qm', 'base');
  const next = (base = '0.13.3') => releaseVersion(repo, 'HEAD', base);
  assert.equal(next().version, '0.13.3');
  git('tag', 'v0.13.3');
  git('tag', 'v1.0.0-rc.1');
  git('commit', '--allow-empty', '-qm', 'fix');
  assert.deepEqual(next(), { version: '0.13.4', tagged: false });
  assert.equal(next('0.14.0').version, '0.14.0');
  git('tag', '-a', 'v0.13.4', '-m', 'patch');
  assert.deepEqual(next(), { version: '0.13.4', tagged: true });
  assert.equal(getLocalVersionInfo(repo).version, '0.13.4');
  const remote = { version: '0.13.4', commit: git('rev-parse', '--short=7', 'HEAD') };
  const check = await checkForUpdate({ appDir: repo, fetchImpl: async () => ({ ok: true, json: async () => remote }) });
  assert.equal(check.ok, true);
  assert.equal(check.currentVersion, '0.13.4');
  assert.equal(check.hasUpdate, false);
  git('tag', 'v0.13.9');
  git('tag', 'v0.13.10');
  git('commit', '--allow-empty', '-qm', 'next');
  assert.equal(next().version, '0.13.11');
  assert.equal(getLocalVersionInfo(repo).version, '0.13.3');
  const untagged = await checkForUpdate({ appDir: repo, fetchImpl: async () => ({
    ok: true, json: async () => ({ version: '0.13.11', commit: git('rev-parse', '--short=7', 'HEAD') }),
  }) });
  assert.equal(untagged.ok, true);
  assert.equal(untagged.hasUpdate, false, 'missing local tag does not trigger an update loop');
  assert.throws(() => next('bad'), /version/);

  const commit = 'a'.repeat(40);
  const tarball = 'kotodama-maestro.tar.gz';
  const sha256 = createHash('sha256').update('package').digest('hex');
  const manifest = { version: '1.2.3', commit: 'aaaaaaa', tarball, sha256, notes: 'Notes' };
  writeFileSync(join(dir, tarball), 'package');
  const plan = planRelease(dir, manifest, commit, '1.2.3');
  assert.equal(plan.tag, 'v1.2.3');
  assert.match(plan.notes, /Notes/);
  assert.ok(plan.notes.includes(sha256));
  const calls = [];
  publish(plan, args => calls.push(args));
  publish(plan, () => assert.fail('must not replace an existing release'), 'existing tag');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 4), ['release', 'create', 'v1.2.3', join(dir, tarball)]);
  assert.equal(calls[0][calls[0].indexOf('--target') + 1], commit);
  for (const change of [{ commit: 'bbbbbbb' }, { commit: '' }, { tarball: '../other' }, { version: '1.2.4' }]) {
    assert.throws(() => planRelease(dir, { ...manifest, ...change }, commit, '1.2.3'));
  }
  writeFileSync(join(dir, tarball), 'changed');
  assert.throws(() => planRelease(dir, manifest, commit, '1.2.3'), /SHA-256/);

  assert.equal(startupBanner(false, {}), '');
  assert.doesNotMatch(startupBanner(true, { NO_COLOR: '1' }), /\x1b/);
  assert.match(startupBanner(true, { TERM: 'xterm-256color' }), /Kotodama Maestro/);
  assert.match(startupBanner(true, { TERM: 'xterm-256color' }), /\x1b\[/);
  assert.equal(startupBanner(true, { TERM: 'dumb' }), '✦ Kotodama Maestro');
  if (process.platform === 'darwin') {
    const app = join(dir, 'Kotodama Maestro.app');
    installDesktop(dir, false);
    execFileSync('codesign', ['--verify', '--strict', app]);
    assert.deepEqual(readFileSync(join(app, 'Contents/Resources/applet.icns')), readFileSync('docs/brand/icons/Maestro.icns'));
    installDesktop(dir, false);
    removeDesktop(dir);
    assert.throws(() => readFileSync(join(app, 'Contents/Info.plist')), /ENOENT/);
    mkdirSync(app);
    writeFileSync(join(app, 'unrelated'), 'keep');
    assert.throws(() => installDesktop(dir, false), /未覆盖/);
    removeDesktop(dir);
    assert.equal(readFileSync(join(app, 'unrelated'), 'utf8'), 'keep');
  }
  console.log('Distribution checks passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
