/** Cancel handle for the in-flight background source deploy.
 *
 *  The deploy modal closes as soon as the deploy starts (by design), so the
 *  running job lives in the shell banner. The flow registers its abort
 *  function here; the banner's cancel button calls it. Module-level because
 *  exactly one background deploy runs at a time. */
let cancelCurrent: (() => void) | null = null;

export function registerDeployCancel(fn: (() => void) | null): void {
  cancelCurrent = fn;
}

export function cancelActiveDeploy(): void {
  cancelCurrent?.();
}

export function hasActiveDeployCancel(): boolean {
  return cancelCurrent !== null;
}
