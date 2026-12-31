/** Host and version checks shared by the rule engine and the TypeScript rules. */

/**
 * Hosts that never leave the machine, so plain HTTP to them crosses no network. Check the parsed hostname,
 * never a substring of the URL: in `http://localhost.evil.invalid/` the host is `localhost.evil.invalid`.
 */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h === '::') return true;
  if (h.endsWith('.localhost')) return true;
  if (h.endsWith('.local')) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

export function hostOfUrl(url: string): string | null {
  // Deliberately not `new URL`: an unparseable URL should be treated as
  // unknown rather than throwing out of the scan.
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(url);
  return m ? m[1] : null;
}

/**
 * Is this specifier an EXACT version? Dist-tags, ranges and bare names can fetch something different tomorrow.
 * npm: a version starting with a digit after the `@` (past an optional scope), or a 40-hex git commit.
 * uv/pip: `==1.2.3` or `===1.2.3` only.
 */
export function isExactVersionSpec(spec: string, ecosystem: 'npm' | 'uv'): boolean {
  const s = spec.trim();
  if (!s) return false;

  if (ecosystem === 'npm') {
    // A branch and a tag both move, and a bare clone URL follows the default branch.
    // One `#` only: a branch can be named `main#<sha>`.
    if (/^[^#]*#[0-9a-f]{40}$/i.test(s)) return true;
    // Registry names only: no `/`, `:` or `#` past the scope, so the `@1` in
    // `git@1.2.3.4:o/r` or `o/r#pkg@1.2.3` is never read as a version.
    return /^(?:npm:)?(?:@[^/]+\/)?[^@/:#]+@\d[^/:#]*$/i.test(s);
  }

  return /(?:^|[^=<>!~])===?\d/.test(s) || /^===?\d/.test(s);
}
