/**
 * Claude Desktop extensions (MCPB bundles), one folder each in
 * `<Claude Desktop data dir>/Claude Extensions/<id>/`. Only `manifest.json` is
 * read (https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md):
 * the bundle's server code and `node_modules/` are not. The extension's
 * settings file holds the API keys the user typed into `userConfig`, so it is
 * parsed for `isEnabled` alone, and its text reaches no rule and no output.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { findNodeAtLocation, type Node, type ParseError, parseTree } from 'jsonc-parser';

export const EXTENSIONS_DIR = 'Claude Extensions';
export const EXTENSION_SETTINGS_DIR = 'Claude Extensions Settings';

const objectOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** `<...>/Claude Extensions/<id>/manifest.json`. */
export function isExtensionManifest(file: string): boolean {
  const parts = path.resolve(file).split(path.sep);
  return parts.length > 3 && parts[parts.length - 1] === 'manifest.json' && parts[parts.length - 3] === EXTENSIONS_DIR;
}

/**
 * True when the extension's settings file says `isEnabled: false`. A missing or
 * broken settings file reads as enabled, so the extension is scanned. The parse
 * error is dropped unread: its message quotes the text, keys included.
 */
export function extensionDisabled(manifest: string): boolean {
  const dir = path.dirname(manifest);
  const settings = path.join(path.dirname(path.dirname(dir)), EXTENSION_SETTINGS_DIR, `${path.basename(dir)}.json`);
  try {
    return objectOf(JSON.parse(fs.readFileSync(settings, 'utf8')))?.isEnabled === false;
  } catch {
    return false;
  }
}

/**
 * The manifest's `server.mcp_config` as a server map: the base entry, and one
 * per `platform_overrides` key, merged over the base the way Claude Desktop
 * merges them. `${__dirname}` and `${/}` are expanded so the rules see the real
 * path; `${user_config.*}` and the other substitutions are left as written.
 */
export function extensionServers(manifest: string, doc: Record<string, unknown>): Record<string, unknown> {
  const config = objectOf(objectOf(doc.server)?.mcp_config);
  if (!config) return {};
  const dir = path.dirname(manifest);
  const expand = (v: unknown) =>
    typeof v === 'string'
      ? v.replace(/\$\{__dirname\}/g, () => dir).replace(/\$\{(?:pathSeparator|\/)\}/g, path.sep)
      : v;
  const entry = (c: Record<string, unknown>) => {
    const env = objectOf(c.env);
    const expandedEnv: Record<string, unknown> = {};
    for (const k of Object.keys(env || {})) expandedEnv[k] = expand((env as Record<string, unknown>)[k]);
    return {
      command: expand(c.command),
      args: Array.isArray(c.args) ? c.args.map(expand) : c.args,
      env: env ? expandedEnv : c.env,
    };
  };
  const name = typeof doc.name === 'string' && doc.name ? doc.name : path.basename(dir);
  const out: Record<string, unknown> = { [name]: entry(config) };
  const overrides = objectOf(config.platform_overrides) || {};
  for (const platform of Object.keys(overrides)) {
    const override = objectOf(overrides[platform]);
    if (override) out[`${name} (${platform})`] = entry({ ...config, ...override });
  }
  return out;
}

/** The manifest fields Claude Desktop shows the model. */
const PROSE_PATHS = [
  ['description'],
  ['long_description'],
  ['tools', '*', 'description'],
  ['prompts', '*', 'description'],
  ['prompts', '*', 'text'],
];

function stringsAt(node: Node | undefined, segments: string[]): Node[] {
  if (!node) return [];
  if (!segments.length) return node.type === 'string' ? [node] : [];
  const [head, ...rest] = segments;
  if (head !== '*') return stringsAt(findNodeAtLocation(node, [head]), rest);
  if (node.type !== 'array') return [];
  return ([] as Node[]).concat(...(node.children || []).map((c) => stringsAt(c, rest)));
}

/**
 * The manifest with everything but its prose fields blanked, for the
 * instruction rules. Each value is decoded and written where its literal was,
 * newlines as spaces, so line numbers hold. A manifest that does not parse is
 * all blank: discovery already lists it as unparsed.
 */
export function manifestProse(text: string): string {
  const chars = text.replace(/[^\n]/g, ' ').split('');
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { allowTrailingComma: true });
  if (errors.length) return chars.join('');
  for (const segments of PROSE_PATHS) {
    for (const node of stringsAt(tree, segments)) {
      const value = String(node.value).replace(/[\r\n]/g, ' ');
      for (let i = 0; i < value.length; i++) chars[node.offset + 1 + i] = value[i];
    }
  }
  return chars.join('');
}
