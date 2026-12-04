import { escapeControls } from './render-safe';
import { performance } from 'node:perf_hooks';
import * as path from 'node:path';
import type { Category, SurfaceKind } from './surfaces/types';

export type VerboseLog = (event: string, details?: Record<string, unknown>) => void;

/**
 * Logs a file as discovered, under --verbose, and returns the call that logs it
 * scanned, with the categories it was checked for and the time that took. A
 * file whose scan fails gets only the first line.
 */
export function startFileLog(
  onVerbose: VerboseLog | undefined,
  filePath: string,
  surface: SurfaceKind,
): (categories: readonly Category[]) => void {
  if (!onVerbose) return () => undefined;
  const file = path.resolve(filePath);
  onVerbose('file discovered', { path: file, surface });
  const started = performance.now();
  // Tenths: one file's checks together often take under a millisecond.
  return (categories) =>
    onVerbose('file scanned successfully', {
      path: file,
      surface,
      categories,
      duration_ms: Math.round((performance.now() - started) * 10) / 10,
    });
}

function safeValue(value: unknown): unknown {
  if (typeof value === 'string') return escapeControls(value);
  if (Array.isArray(value)) return value.map(safeValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safeValue(item)]));
  }
  return value;
}

/** Progress output is opt-in and always stays off stdout, including with --json. */
export function createVerboseLog(enabled: boolean): VerboseLog {
  if (!enabled) return () => undefined;
  return (event, details) => {
    const suffix = details
      ? ' ' +
        Object.entries(details)
          .map(([key, value]) => {
            const rendered =
              typeof value === 'string' ? `"${escapeControls(value)}"` : JSON.stringify(safeValue(value));
            return `${escapeControls(key)}=${rendered}`;
          })
          .join(' ')
      : '';
    // biome-ignore lint/suspicious/noConsole: --verbose writes to stderr by design
    console.error(`[verbose] ${escapeControls(event)}${suffix}`);
  };
}
