#!/usr/bin/env node
// Preview by default. Only --publish creates a GitHub release. Never move an existing tag.
import { releaseVersion } from './release-version.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function planRelease(dir, manifest, commit, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || manifest.version !== version ||
      !/^[0-9a-f]{40}$/.test(commit) || !/^[0-9a-f]{7,40}$/.test(manifest.commit) ||
      !commit.startsWith(manifest.commit) || manifest.tarball !== 'kotodama-maestro.tar.gz') {
    throw new Error('Release version, commit or filename mismatch');
  }
  const archive = join(dir, manifest.tarball);
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (digest !== manifest.sha256) throw new Error('Release SHA-256 mismatch');
  const tag = 'v' + version;
  const file = new URL('../docs/releases/' + tag + '.md', import.meta.url);
  const body = existsSync(file) ? readFileSync(file, 'utf8').trim() : manifest.notes;
  const notes = body + '\n\nSHA-256  `' + digest + '`\n';
  return { tag, archive, commit, notes };
}

export function publish(plan, run, existingTag = '') {
  if (existingTag) {
    console.log('Tag already exists, skipping GitHub Release:', plan.tag);
    return;
  }
  const args = ['release', 'create', plan.tag, plan.archive, '--target', plan.commit,
    '--title', 'Kotodama Maestro ' + plan.tag, '--notes', plan.notes];
  run(args);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, ref, flag, ...rest] = process.argv.slice(2);
  if (!dir || !ref || (flag && flag !== '--publish') || rest.length) {
    throw new Error('Usage: node scripts/github-release.mjs <artifact-dir> <commit> [--publish]');
  }
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const commit = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
  const base = JSON.parse(git('show', commit + ':package.json')).version;
  const { version } = releaseVersion(process.cwd(), commit, base);
  const manifest = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
  const plan = planRelease(resolve(dir), manifest, commit, version);
  console.log(plan.tag, plan.commit, plan.archive, '\n' + plan.notes);
  if (flag === '--publish') {
    const existing = git('ls-remote', 'origin', 'refs/tags/' + plan.tag);
    publish(plan, args => execFileSync('gh', args, { stdio: 'inherit' }), existing);
  }
}
