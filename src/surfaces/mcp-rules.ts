/**
 * Rules for MCP server entries. Severity discipline matters more here than
 * coverage: `npx -y` is how nearly every MCP server ships, so
 * `unpinned_remote_execution` is medium (see its emit site). See
 * `docs/detection-notes.md#mcp-rules`.
 */

import {
  type McpServerEntry,
  type RuleId,
  RULE_INFO,
  type Severity,
  type FindingContext,
  type SurfaceKind,
  type Policy,
} from './types';
import { inTestFolder, isInside, posixRelative } from './paths';
import { secretShape } from './secrets';
import { displayUrl } from '../display-url';
import { hostOfUrl, isExactVersionSpec, isLoopbackHost } from '../host-and-version';
import { modularEnabled, unencryptedTransportFindings } from '../detectors';

export interface RawFinding {
  /** The id of the rule that matched. */
  rule: RuleId;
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
  contexts?: FindingContext[];
  /** Hook entries one auto-run finding covers, when more than one. See `Finding.entries`. */
  entries?: number;
  entryLines?: number[];
  /** The path a finding with no line takes its id from, when not `path`: a linked copy's real file. */
  anchor?: string;
}

/**
 * Whether an MCP config is a sample no agent is likely to load: in a test folder, or in a folder named `*sandbox`. For
 * MCP configs only, as `sandbox` often names shipped code (`src/sandbox/`), whose findings must keep their severity.
 */
export function isSampleConfig(root: string, file: string): boolean {
  return inTestFolder(root, file) || (isInside(root, file) && /sandbox\//i.test(posixRelative(root, file)));
}

/** Shell metacharacters that change what a command does. */
const METACHAR_RE = /[;&|`\n\r]|\$\(|\|\||&&|>>|[<>]/;
const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'csh', 'fish', 'cmd', 'cmd.exe', 'powershell', 'pwsh'];

function isShell(command: string): boolean {
  const base = (command || '').split(/[\\/]/).pop() || '';
  return SHELLS.indexOf(base.toLowerCase()) !== -1;
}

/** Package specifiers that fetch-and-run without a pinned version. */
function unpinnedRemoteExec(command: string, args: string[]): string | null {
  const base = (command || '').split(/[\\/]/).pop() || '';
  const cmd = base.toLowerCase();

  if (cmd === 'npx') {
    const yes = args.some((a) => a === '-y' || a === '--yes');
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

export function scanMcpServer(entry: McpServerEntry, policy: Policy, root?: string): RawFinding[] {
  const out: RawFinding[] = [];
  const path = entry.source;
  const args = entry.args || [];
  const command = entry.command || '';

  // ── unencrypted_transport ────────────────────────────────────────────────
  // Under GLANCE_DETECTORS=modular this comes from `detectors/glance-unencrypted-transport/`, swapped here so the
  // other three rules stay on this path. The printed form is built from the parts: a server name can hold a URL.
  const shownUrl = `${entry.name} -> ${displayUrl(entry.url || '')}`;
  if (modularEnabled()) {
    for (const f of unencryptedTransportFindings(entry, policy, root)) {
      out.push({
        rule: f.rule as RuleId,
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
        severity: 'high',
        surface: 'mcp',
        path,
        evidence: `${entry.name} -> ${entry.url}`,
        shownEvidence: shownUrl,
      });
    }
  }

  // ── secret_in_config ─────────────────────────────────────────────────────
  // `env_keys` alone never fires this: a name is not a secret. The evidence
  // names where the value sits, never the value.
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
        severity: RULE_INFO.secret_in_config.highest,
        surface: 'mcp',
        path,
        evidence: `${entry.name} ${where} = <${shape}>`,
      });
    }
  }

  // ── shell_injection_risk ─────────────────────────────────────────────────
  // Args handed to execve are not shell-interpreted, so a bare `|` in an argument is not a finding. It becomes
  // one when a shell is the command, or when the argument has a substitution that some wrapper will expand.
  if (command && METACHAR_RE.test(command)) {
    out.push({
      rule: 'shell_injection_risk',
      severity: RULE_INFO.shell_injection_risk.highest,
      surface: 'mcp',
      path,
      evidence: `${entry.name} command: ${command}`,
    });
  } else if (isShell(command)) {
    const inline = args.filter((a) => METACHAR_RE.test(a));
    if (inline.length) {
      out.push({
        rule: 'shell_injection_risk',
        severity: RULE_INFO.shell_injection_risk.highest,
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
        severity: RULE_INFO.shell_injection_risk.highest,
        surface: 'mcp',
        path,
        evidence: `${entry.name} arg substitution: ${subst[0]}`,
      });
    }
  }

  // ── unpinned_remote_execution (medium; exact pins stay silent) ───────────
  // A floating server runs whatever the registry serves next, with the privileges of the agent. Medium, not
  // high, because `npx -y` is how the ecosystem ships and medium leaves the exit code at 0.
  const unpinned = unpinnedRemoteExec(command, args);
  if (unpinned) {
    out.push({
      rule: 'unpinned_remote_execution',
      severity: 'medium',
      surface: 'mcp',
      path,
      evidence: `${entry.name}: ${unpinned}`,
    });
  }

  return out;
}
