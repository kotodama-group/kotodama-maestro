/** An imported entrypoint can exit with code zero before the gateway finishes its checks. */
export const VERIFY_OK = '[HMR-VERIFY] OK';

export function verificationCompleted(stdout: string): boolean {
  return stdout.trimEnd().split(/\r?\n/).at(-1) === VERIFY_OK;
}
