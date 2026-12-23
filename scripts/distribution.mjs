import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRelease, publish } from './github-release.mjs';
import { startupBanner, installDesktop, removeDesktop } from '../dist/gateway/desktop.js';

const dir = mkdtempSync(join(tmpdir(), 'maestro preview '));
try {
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
