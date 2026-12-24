// The size check. A long surface file can hold text past the point where a
// reader or a context window stops. The check reads the list of files the
// surfaces read, which the caller builds.

import * as fs from 'node:fs';
import type { RawFinding } from './mcp-rules';

export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;

/**
 * One `oversized_file` finding for each file over the limit. The caller passes
 * only files a surface reads, so an image or a vendor bundle is never stat-ed.
 * The check reads the size, never the contents.
 */
export function scanOversized(files: readonly string[], maxFileBytes = DEFAULT_MAX_FILE_BYTES): RawFinding[] {
  const findings: RawFinding[] = [];
  for (const file of files) {
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      continue;
    }
    if (size > maxFileBytes) {
      findings.push({
        rule: 'oversized_file',
        category: 'oversized_file',
        severity: 'medium',
        surface: 'oversized',
        path: file,
        evidence: `${size} bytes, over the ${maxFileBytes}-byte limit`,
      });
    }
  }
  return findings;
}
