/**
 * Where policy comes from, and where it must never come from.
 *
 * Policy is never read from the tree being scanned: a `.glance.json` in a
 * repository could turn detection off on itself and scan clean. It comes from
 * the flag or the user's config; a config found in the target is ignored and
 * named in a warning. There is no `off` level (see `Policy`).
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createTreeListing, type TreeListing } from './listing';
import { type Policy, POLICIES, type Warning } from './types';
import { PROJECT_SKIP, WALK_DEPTH } from './walk-limits';

export const DEFAULT_POLICY: Policy = 'balanced';

/**
 * Config file names that are honoured in the user's own config location and
 * refused anywhere inside a scan target.
 */
export const CONFIG_NAMES = ['.glance.json', 'glance.json', '.glance.config.json', 'glance.config.json'];

/** The user's own config location. Never anywhere inside a scan target. */
export function userConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = xdgConfigHome(env);
  if (xdg) return path.join(xdg, 'glance', 'config.json');
  return path.join(os.homedir(), '.glance', 'config.json');
}

/** `$XDG_CONFIG_HOME`, or null when unset, empty or relative (the XDG spec says to ignore a relative one). */
function xdgConfigHome(env: NodeJS.ProcessEnv): string | null {
  const xdg = env.XDG_CONFIG_HOME;
  return xdg?.trim() && path.isAbsolute(xdg) ? xdg : null;
}

/**
 * The user's own auto-run allowlist, beside the user config: same format as a
 * project's `.glance/allow.yml`, but no scanned tree can write it.
 */
export function userAllowlistPath(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const xdg = xdgConfigHome(env);
  if (xdg) return path.join(xdg, 'glance', 'allow.yml');
  return path.join(home, '.glance', 'allow.yml');
}

export function isValidPolicy(v: unknown): v is Policy {
  return typeof v === 'string' && POLICIES.indexOf(v as Policy) !== -1;
}

/**
 * Resolve the policy: flag, then user config, then the default. An unreadable
 * user config falls back quietly; an invalid value warns, because
 * `"policy": "off"` is someone trying what this module exists to prevent.
 */
export function resolvePolicy(
  flag: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { policy: Policy; warnings: Warning[] } {
  const warnings: Warning[] = [];

  if (flag !== undefined) {
    if (!isValidPolicy(flag)) {
      throw new Error(
        'unknown policy "' +
          flag +
          '". Valid values are: ' +
          POLICIES.join(', ') +
          '. There is no "off" level; suppress individual findings with a baseline.',
      );
    }
    return { policy: flag, warnings };
  }

  const cfgPath = userConfigPath(env);
  try {
    const doc = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (doc && doc.policy !== undefined) {
      if (isValidPolicy(doc.policy)) return { policy: doc.policy, warnings };
      warnings.push({
        code: 'invalid_policy',
        path: cfgPath,
        message:
          'ignored invalid policy ' +
          JSON.stringify(doc.policy) +
          ' in ' +
          cfgPath +
          '; using "' +
          DEFAULT_POLICY +
          '". There is no "off" level.',
      });
    }
  } catch {
    // Absent or unreadable user config is the normal case, not a problem.
  }
  return { policy: DEFAULT_POLICY, warnings };
}

/** Directories to check for a planted config, deduped. */
function dirsOf(paths: string[]): string[] {
  const seen: Record<string, true> = {};
  const out: string[] = [];
  for (const p of paths) {
    if (!p) continue;
    const d = path.dirname(p);
    if (!seen[d]) {
      seen[d] = true;
      out.push(d);
    }
  }
  return out;
}

/**
 * Find config files planted inside the scan target. Never read, only reported:
 * the tree tried to configure the tool inspecting it.
 */
export function findPlantedConfigs(
  inventoryPaths: string[],
  roots: string[] = [],
  list: TreeListing = createTreeListing(),
): string[] {
  const found: string[] = [];
  const seen: Record<string, true> = {};

  const check = (dir: string) => {
    for (const name of CONFIG_NAMES) {
      const full = path.join(dir, name);
      if (seen[full]) continue;
      try {
        if (fs.statSync(full).isFile()) {
          seen[full] = true;
          found.push(full);
        }
      } catch {
        // not there
      }
    }
  };

  for (const d of dirsOf(inventoryPaths)) check(d);

  // A directory scan: the planted file may sit anywhere under the tree, not only
  // beside a file that happened to be inventoried.
  for (const root of roots) {
    const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
    for (let top = stack.pop(); top; top = stack.pop()) {
      const { dir, depth } = top;
      if (depth > WALK_DEPTH) continue;
      check(dir);
      let entries: fs.Dirent[];
      try {
        entries = list(dir);
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.isSymbolicLink()) continue;
        if (PROJECT_SKIP.indexOf(e.name) !== -1) continue;
        stack.push({ dir: path.join(dir, e.name), depth: depth + 1 });
      }
    }
  }

  return found.sort();
}

export function plantedConfigWarnings(paths: string[]): Warning[] {
  return paths.map((p) => ({
    code: 'planted_config' as const,
    path: p,
    message: `ignored config file inside the scan target: ${p}. Policy is never read from the tree being scanned.`,
  }));
}
