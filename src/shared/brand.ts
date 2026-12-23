/** Product identity shared by the standalone gateway, installers, and user-facing diagnostics. */
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PRODUCT_NAME = 'Kotodama Maestro';
export const PRODUCT_PACKAGE = 'kotodama-maestro';
export const CLI_NAME = 'kotodama-maestro';

export const STATE_DIR_NAME = '.kotodama-maestro';
export const PROFILE_STATE_DIR_NAME = 'kotodama-maestro';

const STATE_DIR_ENV = 'KOTODAMA_MAESTRO_STATE_DIR';

export const MAC_SERVICE_LABEL = 'com.coldcen.kotodama-maestro';
export const LINUX_SERVICE_NAME = 'kotodama-maestro.service';
export const WINDOWS_TASK_NAME = 'KotodamaMaestro';

export const LARK_PROFILE = 'kotodama-maestro';

/** Read a Kotodama Maestro environment variable. */
export function readBrandEnv(suffix: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[`KOTODAMA_MAESTRO_${suffix}`]?.trim() || undefined;
}

/** Explicit state directory from the Kotodama Maestro environment variable. */
export function explicitStateDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[STATE_DIR_ENV]?.trim() || undefined;
}

/** Resolve the user-level state directory. */
export function resolveUserStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = explicitStateDir(env);
  if (explicit) return explicit;
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  return join(home, STATE_DIR_NAME);
}
