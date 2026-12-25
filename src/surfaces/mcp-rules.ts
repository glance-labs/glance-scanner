/**
 * Rules for MCP server entries. Severity discipline matters more here than
 * coverage: `npx -y` is how nearly every MCP server ships, so
 * `unpinned_remote_exec` is medium (see its emit site). See
 * `docs/detection-notes.md#mcp-rules`.
 */

import {
  type McpServerEntry,
  type Category,
  type RuleId,
  CATEGORY_INFO,
  type Severity,
  type FindingContext,
  type SurfaceKind,
} from './types';
import { secretShape } from './secrets';
import { displayUrl } from '../display-url';
import { modularEnabled, unencryptedTransportFindings } from '../detectors';

export interface RawFinding {
  /** The id of the rule that matched. */
  rule: RuleId;
  category: Category;
  severity: Severity;
  surface: SurfaceKind;
  path: string;
  line?: number;
  /** Last line of the match, when a rule's window is wider than one line. */
  endLine?: number;
  /**
   * The matched text, RAW. Never carries a display marker: this is the string
   * the fingerprint is computed from, so anything added here changes ids.
   */
  evidence: string;
  /** What `--evidence` prints instead of `evidence`, when the raw text holds a secret. Not fingerprinted. */
  shownEvidence?: string;
  /** Why this was downgraded, when it was. Not fingerprinted. See `Finding`. */
  context?: FindingContext;
  /** Hook entries one auto-run finding covers, when more than one. See `Finding.entries`. */
  entries?: number;
  entryLines?: number[];
  /** The path a finding with no line takes its id from, when not `path`: a linked copy's real file. */
  anchor?: string;
}

/**
 * Hosts that never leave the machine, so plain HTTP to them crosses no
 * network. Checked against the parsed hostname, never a substring of the URL:
 * `http://localhost.evil.invalid/` must not pass, and it does not, because its
 * hostname is `localhost.evil.invalid`.
 */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h === '::') return true;
  if (h.endsWith('.localhost')) return true;
  if (h.endsWith('.local')) return true;
  // 127.0.0.0/8
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

export function hostOfUrl(url: string): string | null {
  // Deliberately not `new URL`: an unparseable URL should be treated as
  // unknown rather than throwing out of the scan.
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(url);
  return m ? m[1] : null;
}

/** Shell metacharacters that change what a command does. */
const METACHAR_RE = /[;&|`\n\r]|\$\(|\|\||&&|>>|[<>]/;
const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'csh', 'fish', 'cmd', 'cmd.exe', 'powershell', 'pwsh'];

function isShell(command: string): boolean {
  const base = (command || '').split(/[\\/]/).pop() || '';
  return SHELLS.indexOf(base.toLowerCase()) !== -1;
}

/**
 * Is this specifier an EXACT version, the one real pin? A dist-tag, a range
 * and a bare name all fetch something different tomorrow.
 *
 * npm: the version after the `@` (past an optional `@scope/`) starts with a
 * digit, which no dist-tag or range operator does; a git source pins only at a
 * 40-hex commit. uv/pip: `==1.2.3` or `===1.2.3` only.
 */
export function isExactVersionSpec(spec: string, ecosystem: 'npm' | 'uv'): boolean {
  const s = spec.trim();
  if (!s) return false;

  if (ecosystem === 'npm') {
    // A git source pins at a commit and nowhere else: a branch and a tag both
    // move, and a clone URL alone follows the default branch. The second line
    // also keeps `git+ssh://git@1.2.3.4/o/r` off the version parser below.
    if (/#[0-9a-f]{40}$/i.test(s)) return true;
    if (/^(?:git[+:]|github:|gitlab:|bitbucket:|gist:)/i.test(s)) return false;
    // Strip an optional leading `@scope/`, then read the version after the
    // FIRST remaining `@`. No `@` means no version, which is not a pin.
    const body = s.replace(/^@[^/]+\//, '');
    const at = body.indexOf('@');
    if (at === -1) return false;
    const version = body.slice(at + 1);
    return /^\d/.test(version);
  }

  return /(?:^|[^=<>!~])===?\d/.test(s) || /^===?\d/.test(s);
}

/** Package specifiers that fetch-and-run without a pinned version. */
function unpinnedRemoteExec(command: string, args: string[]): string | null {
  const base = (command || '').split(/[\\/]/).pop() || '';
  const cmd = base.toLowerCase();

  if (cmd === 'npx') {
    const yes = args.some((a) => a === '-y' || a === '--yes');
    // First non-flag argument is the package spec.
    const pkg = args.find((a) => !a.startsWith('-'));
    if (!pkg) return null;
    if (yes && !isExactVersionSpec(pkg, 'npm')) return `npx ${pkg}`;
    return null;
  }
  if (cmd === 'uvx') {
    const pkg = args.find((a) => !a.startsWith('-'));
    if (pkg && !isExactVersionSpec(pkg, 'uv')) return `uvx ${pkg}`;
    return null;
  }
  if (cmd === 'deno') {
    if (args[0] === 'run' && args.some((a) => /^https?:\/\//.test(a))) {
      return `deno run ${args.filter((a) => /^https?:\/\//.test(a))[0]}`;
    }
    return null;
  }
  if (cmd === 'pip' || cmd === 'pip3') {
    if (args[0] === 'run') return 'pip run';
    return null;
  }
  return null;
}

/** An argument's value and the flag it belongs to: `--token=X`, or `X` after `--token`. */
function argValue(arg: string, prev: string | undefined): [string, string?] {
  const eq = /^(--?[A-Za-z][\w-]*)=(.*)$/s.exec(arg);
  if (eq) return [eq[2], eq[1]];
  return prev && /^--?[A-Za-z]/.test(prev) && !prev.includes('=') ? [arg, prev] : [arg];
}

export function scanMcpServer(entry: McpServerEntry): RawFinding[] {
  const out: RawFinding[] = [];
  const path = entry.source;
  const args = entry.args || [];
  const command = entry.command || '';

  // ── unencrypted_transport ────────────────────────────────────────────────
  // Behind GLANCE_DETECTORS=modular this comes from the rule engine instead,
  // out of `detectors/glance-unencrypted-transport/`. Swapped here rather than
  // around the whole function so the other three categories stay on this path.
  // The printed form is built from the parts, never by splitting the evidence:
  // a server name can hold a URL of its own.
  const shownUrl = `${entry.name} -> ${displayUrl(entry.url || '')}`;
  if (modularEnabled()) {
    for (const f of unencryptedTransportFindings(entry, 'balanced')) {
      out.push({
        rule: f.rule as RuleId,
        category: f.category as Category,
        severity: f.severity as Severity,
        surface: 'mcp',
        path,
        evidence: f.evidence,
        shownEvidence: shownUrl,
      });
    }
  } else if (entry.url && /^(?:http|ws):\/\//i.test(entry.url.trim())) {
    const host = hostOfUrl(entry.url.trim());
    if (host && !isLoopbackHost(host)) {
      out.push({
        rule: 'unencrypted_transport',
        category: 'unencrypted_transport',
        severity: 'high',
        surface: 'mcp',
        path,
        evidence: `${entry.name} -> ${entry.url}`,
        shownEvidence: shownUrl,
      });
    }
  }

  // ── secret_in_config ─────────────────────────────────────────────────────
  // Only where the config carries the value inline: env, headers, args and the
  // url. `env_keys` alone can never fire this: a name is not a secret.
  // The evidence names where the value sits, never the value.
  const inline: Array<[string, string, string?]> = [
    ...Object.entries(entry.env || {}).map(([k, v]): [string, string, string] => [`env ${k}`, v, k]),
    ...Object.entries(entry.headers || {}).map(([k, v]): [string, string, string] => [`header ${k}`, v, k]),
    ...args.map((a, i): [string, string, string?] => [`args[${i}]`, ...argValue(a, args[i - 1])]),
    ...(entry.url ? [['url', entry.url] as [string, string]] : []),
  ];
  for (const [where, value, name] of inline) {
    const shape = secretShape(value, name);
    if (shape) {
      out.push({
        rule: 'secret_in_config',
        category: 'secret_in_config',
        severity: CATEGORY_INFO.secret_in_config.highest,
        surface: 'mcp',
        path,
        evidence: `${entry.name} ${where} = <${shape}>`,
      });
    }
  }

  // ── command_injection_risk ───────────────────────────────────────────────
  // Args handed to execve are not shell-interpreted, so a bare `|` in an
  // argument is not a finding. It becomes one when a shell is the command, or
  // when the argument carries a substitution that some wrapper will expand.
  if (command && METACHAR_RE.test(command)) {
    out.push({
      rule: 'shell_injection_risk',
      category: 'command_injection_risk',
      severity: CATEGORY_INFO.command_injection_risk.highest,
      surface: 'mcp',
      path,
      evidence: `${entry.name} command: ${command}`,
    });
  } else if (isShell(command)) {
    const inline = args.filter((a) => METACHAR_RE.test(a));
    if (inline.length) {
      out.push({
        rule: 'shell_injection_risk',
        category: 'command_injection_risk',
        severity: CATEGORY_INFO.command_injection_risk.highest,
        surface: 'mcp',
        path,
        evidence: `${entry.name} shell arg: ${inline[0]}`,
      });
    }
  } else {
    const subst = args.filter((a) => /\$\(|`/.test(a));
    if (subst.length) {
      out.push({
        rule: 'shell_injection_risk',
        category: 'command_injection_risk',
        severity: CATEGORY_INFO.command_injection_risk.highest,
        surface: 'mcp',
        path,
        evidence: `${entry.name} arg substitution: ${subst[0]}`,
      });
    }
  }

  // ── unpinned_remote_exec (medium; exact pins stay silent) ────────────────
  //
  // Ignored, a floating server runs whatever the registry serves next, with
  // the agent's privileges, every session. Medium, not info, so it sorts above
  // the noise; not high, because `npx -y` is how the ecosystem ships and
  // medium leaves the exit code at 0. A correctly pinned server stays silent.
  const unpinned = unpinnedRemoteExec(command, args);
  if (unpinned) {
    out.push({
      rule: 'unpinned_remote_execution',
      category: 'unpinned_remote_exec',
      severity: 'medium',
      surface: 'mcp',
      path,
      evidence: `${entry.name}: ${unpinned}`,
    });
  }

  return out;
}
