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
import { type Node, type ParseError, parseTree } from 'jsonc-parser';
import { asObject } from './values';

export const EXTENSIONS_DIR = 'Claude Extensions';
export const EXTENSION_SETTINGS_DIR = 'Claude Extensions Settings';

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
    return asObject(JSON.parse(fs.readFileSync(settings, 'utf8')))?.isEnabled === false;
  } catch {
    return false;
  }
}

/**
 * Each `platform_overrides` key is a server of its own: a field it sets replaces
 * the base's. `${__dirname}` and `${/}` are expanded so the rules see the real
 * path; `${user_config.*}` and the other substitutions stay as written.
 */
export function extensionServers(manifest: string, doc: Record<string, unknown>): Record<string, unknown> {
  const config = asObject(asObject(doc.server)?.mcp_config);
  if (!config) return {};
  const dir = path.dirname(manifest);
  const expand = (v: unknown) =>
    typeof v === 'string'
      ? v.replace(/\$\{__dirname\}/g, () => dir).replace(/\$\{(?:pathSeparator|\/)\}/g, path.sep)
      : v;
  const serverOf = (c: Record<string, unknown>) => {
    const env = asObject(c.env);
    const expandedEnv: Record<string, unknown> = {};
    if (env) for (const [k, v] of Object.entries(env)) expandedEnv[k] = expand(v);
    return {
      command: expand(c.command),
      args: Array.isArray(c.args) ? c.args.map(expand) : c.args,
      env: env ? expandedEnv : c.env,
    };
  };
  const name = typeof doc.name === 'string' && doc.name ? doc.name : path.basename(dir);
  const out: Record<string, unknown> = { [name]: serverOf(config) };
  const overrides = asObject(config.platform_overrides) || {};
  for (const platform of Object.keys(overrides)) {
    const override = asObject(overrides[platform]);
    if (override) out[`${name} (${platform})`] = serverOf({ ...config, ...override });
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

/** Every string at `segments`. A key given twice gives both values: which one a reader keeps is its choice. */
function stringsAt(node: Node | undefined, segments: string[]): Node[] {
  if (!node) return [];
  if (!segments.length) return node.type === 'string' ? [node] : [];
  const [head, ...rest] = segments;
  let next: Node[] = [];
  if (head === '*' && node.type === 'array') next = node.children || [];
  if (head !== '*' && node.type === 'object')
    next = (node.children || [])
      .filter((p) => p.children?.[0].value === head)
      .map((p) => p.children?.[1])
      .filter((v): v is Node => !!v);
  return ([] as Node[]).concat(...next.map((c) => stringsAt(c, rest)));
}

/**
 * The manifest with all but its prose fields blanked. Each value is decoded in
 * place of its literal, newlines as spaces, so line numbers hold. One that does
 * not parse is all blank: discovery already lists it as unparsed.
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
