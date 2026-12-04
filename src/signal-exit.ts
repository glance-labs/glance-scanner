/**
 * The one SIGINT/SIGTERM handler: it runs every registered cleanup, waits for
 * them up to CLEANUP_LIMIT_MS, then exits 128 + the signal number. With nothing
 * registered no listener is installed, so a signal has its default action.
 */

const EXIT_CODE = { SIGINT: 128 + 2, SIGTERM: 128 + 15 } as const;
type ExitSignal = keyof typeof EXIT_CODE;
const SIGNALS = Object.keys(EXIT_CODE) as ExitSignal[];
// Long enough for git to stop and its folder to be deleted; a second signal exits at once.
const CLEANUP_LIMIT_MS = 5000;

const cleanups = new Set<() => void | Promise<void>>();
let exiting = false;

async function onSignal(signal: ExitSignal): Promise<void> {
  if (exiting) process.exit(EXIT_CODE[signal]);
  exiting = true;
  const runs = [...cleanups].map(async (cleanup) => cleanup());
  const limit = new Promise((resolve) => setTimeout(resolve, CLEANUP_LIMIT_MS).unref());
  await Promise.race([Promise.allSettled(runs), limit]);
  process.exit(EXIT_CODE[signal]);
}

/** Whether a signal is ending the process; work it cut short should not report its own failure. */
export function exitSignalPending(): boolean {
  return exiting;
}

/** Run `cleanup` before a SIGINT or SIGTERM ends the process. Returns the function that unregisters it. */
export function onExitSignal(cleanup: () => void | Promise<void>): () => void {
  if (!cleanups.size) for (const sig of SIGNALS) process.on(sig, onSignal);
  cleanups.add(cleanup);
  return () => {
    if (!cleanups.delete(cleanup) || cleanups.size) return;
    for (const sig of SIGNALS) process.removeListener(sig, onSignal);
  };
}
