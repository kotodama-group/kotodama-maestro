import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { loginShellPathDirs } from '../../../shared/binary-scan.js';
import { IS_WIN, resolveExecutable } from '../../../engines/contract.js';
import { LARK_PROFILE } from '../../../shared/brand.js';

/** The lark-cli profile used for agents launched by Kotodama Maestro. */
export { LARK_PROFILE };

export interface LarkApp {
  appId: string;
  brand: 'feishu' | 'lark';
}

export type LarkProfileBinding = LarkApp & { profile?: string };

export function sameLarkApp(left: LarkApp, right: LarkApp) {
  return left.appId === right.appId && left.brand === right.brand;
}

/**
 * The user's own `lark-cli`, found in the order their terminal finds it.
 *
 * A background service's PATH is not the terminal's: launchd listed an April npm copy (1.0.10) ahead of
 * the Homebrew one (1.0.100) the user runs, so agents got a different CLI than the user. The login
 * shell's PATH goes first.
 */
export function findLarkCli(override?: string, env = process.env) {
  const runnable = (candidate: string | undefined) => {
    if (!candidate) return false;
    try {
      const actual = realpathSync(candidate);
      accessSync(candidate, constants.X_OK);
      const stat = statSync(actual);
      return stat.isFile();
    } catch {
      return false;
    }
  };
  if (override && override !== 'lark-cli') {
    const bin = resolveExecutable([override], env);
    return runnable(bin) ? bin : undefined;
  }
  const dirs = [...new Set([...loginShellPathDirs(env), ...String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)])];
  const names = IS_WIN ? ['lark-cli.exe', 'lark-cli.cmd', 'lark-cli.bat', 'lark-cli'] : ['lark-cli'];
  for (const dir of dirs) {
    for (const name of names) {
      const bin = join(dir, name);
      if (runnable(bin)) return bin;
    }
  }
  return undefined;
}
