/** Optional desktop companion. It never starts or stops the gateway. */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT_NAME } from '../shared/brand.js';

const scripts = fileURLToPath(new URL('../../bin/desktop/', import.meta.url));
const appName = PRODUCT_NAME + '.app';
const owner = 'group.kotodama.maestro.desktop';

export function startupBanner(tty: boolean, env = process.env) {
  if (!tty) return '';
  if (env.NO_COLOR !== undefined || env.TERM === 'dumb') return '✦ ' + PRODUCT_NAME;
  // Two rows of the small Maestro mark per terminal cell. No image protocol required.
  const colors = { R: '48;5;202', W: '48;5;230', K: '48;5;235', Y: '48;5;221', ' ': '49' };
  const rows = [
    '  RRRRRRRR  ', ' RRRRRWWRYR ',
    'RRRRRWWRYYYR', 'RRRWWWWWRYRR',
    'RRWWWWWWWRRR', 'RRWWKWWKWRRR',
    'RRWWKWWKWRRR', 'RRWWWWWWWRRR',
    'RRWWKWKWRRRR', 'RWWRKKKRRRRR',
    ' RRRKRKRRRR ', '  RRRRRRRR  ',
  ];
  const lines: string[] = [];
  for (let y = 0; y < rows.length; y += 2) {
    let line = '';
    for (let x = 0; x < rows[y].length; x++) {
      const top = rows[y][x];
      const bottom = rows[y + 1][x];
      if (bottom === ' ' && top !== ' ') {
        line += '\x1b[49;' + colors[top].replace(/^4/, '3') + 'm▀';
        continue;
      }
      line += top === bottom ? '\x1b[' + colors[top] + 'm ' :
        '\x1b[' + colors[top] + ';' + colors[bottom].replace(/^4/, '3') + 'm▄';
    }
    lines.push(line + '\x1b[0m' + (y === 4 ? '  \x1b[1m' + PRODUCT_NAME + '\x1b[0m' : ''));
  }
  return lines.join('\n');
}

function isOurApp(app: string) {
  try {
    return readFileSync(join(app, 'Contents/Resources/maestro-owner'), 'utf8') === owner;
  } catch {
    return false;
  }
}

function installMac(state: string, launch: boolean) {
  const dest = join(state, appName);
  if (existsSync(dest) && !isOurApp(dest)) throw new Error('已有同名应用，未覆盖 ' + dest);
  const staging = mkdtempSync(join(state, '.maestro-desktop-'));
  try {
    const app = join(staging, appName);
    const resources = join(app, 'Contents/Resources');
    const plist = join(app, 'Contents/Info.plist');
    execFileSync('/usr/bin/osacompile', ['-s', '-o', app, join(scripts, 'maestro.applescript')], { stdio: 'pipe' });
    // Recent applets prefer the generic asset catalog to CFBundleIconFile.
    rmSync(join(resources, 'Assets.car'), { force: true });
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', owner, plist]);
    const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }));
    if (info.CFBundleIconName) execFileSync('/usr/bin/plutil', ['-remove', 'CFBundleIconName', plist]);
    copyFileSync(join(scripts, '../../docs/brand/icons/Maestro.icns'), join(resources, 'applet.icns'));
    writeFileSync(join(resources, 'maestro-owner'), owner);
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'pipe' });
    const previous = join(staging, 'previous.app');
    if (existsSync(dest)) renameSync(dest, previous);
    try {
      renameSync(app, dest);
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, dest);
      throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  if (launch) execFileSync('/usr/bin/open', [dest]);
}

function windows(state: string, mode: string) {
  execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-STA', '-File', join(scripts, 'tray.ps1'),
    '-StateDir', resolve(state), '-Mode', mode,
  ], { windowsHide: true, timeout: 20000 });
}

export function installDesktop(state: string, launch = true) {
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    throw new Error('桌面图标仅支持 macOS 和 Windows');
  }
  mkdirSync(join(state, 'logs'), { recursive: true });
  if (process.platform === 'darwin') installMac(state, launch);
  else windows(state, launch ? 'Install' : 'Check');
}

export function removeDesktop(state: string) {
  if (process.platform === 'darwin') {
    const app = join(state, appName);
    if (isOurApp(app)) rmSync(app, { recursive: true });
  } else if (process.platform === 'win32' && existsSync(join(state, '.maestro-tray'))) {
    windows(state, 'Remove');
  }
}
