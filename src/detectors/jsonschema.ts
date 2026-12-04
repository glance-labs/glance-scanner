/**
 * A JSON Schema (draft 2020-12) validator, restricted to the keywords the two
 * detector schemas use, instead of a dependency (ADR 0002).
 *
 * Supported: $ref (local, `#/$defs/<name>`), $defs, type, enum, const,
 * properties, required, additionalProperties, patternProperties, propertyNames,
 * items, prefixItems, minItems, maxItems, uniqueItems, minimum, maximum,
 * minLength, maxLength, pattern, allOf, anyOf, oneOf, not.
 *
 * `format` is advisory and deliberately ignored. Any other unknown keyword is a
 * schema authoring error and throws: a constraint that quietly does not run is
 * the failure this file exists to avoid.
 */

export interface ValidationError {
  /** JSON Pointer into the instance. */
  path: string;
  /** The keyword that refused it. */
  keyword: string;
  message: string;
}

const KNOWN = [
  '$schema',
  '$id',
  '$comment',
  '$defs',
  '$ref',
  'title',
  'description',
  'default',
  'examples',
  'format',
  'deprecated',
  'type',
  'enum',
  'const',
  'properties',
  'required',
  'additionalProperties',
  'patternProperties',
  'propertyNames',
  'items',
  'prefixItems',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'minProperties',
  'maxProperties',
];

/** A schema node: `true`, `false`, or an object of the keywords in `KNOWN`. Our own schema files supply them. */
export type Schema = boolean | SchemaObject;

export interface SchemaObject {
  $ref?: string;
  $defs?: Record<string, Schema>;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  prefixItems?: Schema[];
  items?: Schema;
  required?: string[];
  minProperties?: number;
  maxProperties?: number;
  properties?: Record<string, Schema>;
  patternProperties?: Record<string, Schema>;
  propertyNames?: Schema;
  additionalProperties?: Schema;
  allOf?: Schema[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  not?: Schema;
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeMatches(want: string, v: unknown): boolean {
  const t = typeOf(v);
  if (want === 'number') return t === 'number' || t === 'integer';
  return t === want;
}

export class SchemaValidator {
  private root: Schema;

  constructor(schema: Schema) {
    this.root = schema;
    this.checkKeywords(schema, '#');
  }

  /** Refuse a schema that uses a keyword this validator does not implement. */
  private checkKeywords(schema: unknown, at: string): void {
    if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return;
    const s = schema as Record<string, unknown>;
    for (const k of Object.keys(s)) {
      if (KNOWN.indexOf(k) === -1) {
        throw new Error(`schema ${at}: unsupported keyword "${k}"`);
      }
    }
    for (const k of ['properties', 'patternProperties', '$defs']) {
      const map = s[k];
      if (map && typeof map === 'object') {
        for (const [name, sub] of Object.entries(map)) this.checkKeywords(sub, `${at}/${k}/${name}`);
      }
    }
    for (const k of ['additionalProperties', 'items', 'not', 'propertyNames']) {
      const sub = s[k];
      if (sub && typeof sub === 'object') this.checkKeywords(sub, `${at}/${k}`);
    }
    for (const k of ['allOf', 'anyOf', 'oneOf', 'prefixItems']) {
      const subs = s[k];
      if (Array.isArray(subs))
        subs.forEach((x: unknown, i: number) => {
          this.checkKeywords(x, `${at}/${k}/${i}`);
        });
    }
  }

  private deref(schema: Schema | undefined): Schema | undefined {
    let s = schema;
    let seen = 0;
    while (s && typeof s === 'object' && typeof s.$ref === 'string') {
      const ref = s.$ref;
      if (ref.indexOf('#/$defs/') !== 0) throw new Error(`only local #/$defs/ refs are supported: ${ref}`);
      const name = ref.slice('#/$defs/'.length);
      const defs = typeof this.root === 'object' ? this.root.$defs : undefined;
      const target = defs?.[name];
      if (!target) throw new Error(`unresolved $ref: ${ref}`);
      s = target;
      if (++seen > 50) throw new Error(`$ref cycle at ${ref}`);
    }
    return s;
  }

  validate(instance: unknown): ValidationError[] {
    const errs: ValidationError[] = [];
    this.check(this.root, instance, '', errs);
    return errs;
  }

  private check(schema: Schema | undefined, v: unknown, path: string, errs: ValidationError[]): void {
    const s = this.deref(schema);
    if (s === true || s === undefined) return;
    if (s === false) {
      errs.push({ path, keyword: 'false', message: 'no value is allowed here' });
      return;
    }

    const push = (keyword: string, message: string) => errs.push({ path, keyword, message });

    if (s.type !== undefined) {
      const types: string[] = Array.isArray(s.type) ? s.type : [s.type];
      if (!types.some((t) => typeMatches(t, v))) {
        push('type', `expected ${types.join(' or ')}, got ${typeOf(v)}`);
        return; // every other keyword below assumes the type held
      }
    }

    if (s.const !== undefined && JSON.stringify(v) !== JSON.stringify(s.const)) {
      push('const', `must be ${JSON.stringify(s.const)}, got ${JSON.stringify(v)}`);
    }

    if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) {
      push('enum', `${JSON.stringify(v)} is not one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}`);
    }

    if (typeof v === 'string') {
      if (typeof s.minLength === 'number' && v.length < s.minLength) {
        push('minLength', `shorter than ${s.minLength}`);
      }
      if (typeof s.maxLength === 'number' && v.length > s.maxLength) {
        push('maxLength', `longer than ${s.maxLength} (${v.length})`);
      }
      if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) {
        push('pattern', `does not match ${s.pattern}`);
      }
    }

    if (typeof v === 'number') {
      if (typeof s.minimum === 'number' && v < s.minimum) push('minimum', `below ${s.minimum}`);
      if (typeof s.maximum === 'number' && v > s.maximum) push('maximum', `above ${s.maximum}`);
      if (typeof s.exclusiveMinimum === 'number' && v <= s.exclusiveMinimum) {
        push('exclusiveMinimum', `not above ${s.exclusiveMinimum}`);
      }
      if (typeof s.exclusiveMaximum === 'number' && v >= s.exclusiveMaximum) {
        push('exclusiveMaximum', `not below ${s.exclusiveMaximum}`);
      }
      if (typeof s.multipleOf === 'number' && v % s.multipleOf !== 0) {
        push('multipleOf', `not a multiple of ${s.multipleOf}`);
      }
    }

    if (Array.isArray(v)) {
      if (typeof s.minItems === 'number' && v.length < s.minItems) {
        push('minItems', `needs at least ${s.minItems} item(s), got ${v.length}`);
      }
      if (typeof s.maxItems === 'number' && v.length > s.maxItems) {
        push('maxItems', `at most ${s.maxItems} item(s), got ${v.length}`);
      }
      if (s.uniqueItems === true) {
        const seen: string[] = [];
        for (const it of v) {
          const k = JSON.stringify(it);
          if (seen.indexOf(k) !== -1) {
            push('uniqueItems', `duplicate item ${k}`);
            break;
          }
          seen.push(k);
        }
      }
      const prefix: Schema[] = Array.isArray(s.prefixItems) ? s.prefixItems : [];
      v.forEach((item: unknown, i) => {
        if (i < prefix.length) this.check(prefix[i], item, `${path}/${i}`, errs);
        else if (s.items !== undefined) this.check(s.items, item, `${path}/${i}`, errs);
      });
    }

    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (Array.isArray(s.required)) {
        for (const r of s.required) {
          if (keys.indexOf(r) === -1) push('required', `missing required property "${r}"`);
        }
      }
      if (typeof s.minProperties === 'number' && keys.length < s.minProperties) {
        push('minProperties', `needs at least ${s.minProperties} propertie(s)`);
      }
      if (typeof s.maxProperties === 'number' && keys.length > s.maxProperties) {
        push('maxProperties', `at most ${s.maxProperties} propertie(s)`);
      }
      const props = s.properties || {};
      const patterns = s.patternProperties || {};
      const patternKeys = Object.keys(patterns);
      for (const k of keys) {
        const child = `${path}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`;
        if (s.propertyNames !== undefined) this.check(s.propertyNames, k, child, errs);
        let covered = false;
        if (Object.hasOwn(props, k)) {
          covered = true;
          this.check(props[k], obj[k], child, errs);
        }
        for (const pk of patternKeys) {
          if (new RegExp(pk, 'u').test(k)) {
            covered = true;
            this.check(patterns[pk], obj[k], child, errs);
          }
        }
        if (!covered && s.additionalProperties !== undefined) {
          if (s.additionalProperties === false) {
            errs.push({ path: child, keyword: 'additionalProperties', message: `unknown property "${k}"` });
          } else {
            this.check(s.additionalProperties, obj[k], child, errs);
          }
        }
      }
    }

    if (Array.isArray(s.allOf)) for (const sub of s.allOf) this.check(sub, v, path, errs);

    if (Array.isArray(s.anyOf)) {
      const ok = s.anyOf.some((sub) => {
        const e: ValidationError[] = [];
        this.check(sub, v, path, e);
        return !e.length;
      });
      if (!ok) push('anyOf', `matches none of the ${s.anyOf.length} allowed shapes`);
    }

    if (Array.isArray(s.oneOf)) {
      const n = s.oneOf.filter((sub) => {
        const e: ValidationError[] = [];
        this.check(sub, v, path, e);
        return !e.length;
      }).length;
      if (n !== 1) push('oneOf', `must match exactly one of the ${s.oneOf.length} allowed shapes, matched ${n}`);
    }

    if (s.not !== undefined) {
      const e: ValidationError[] = [];
      this.check(s.not, v, path, e);
      if (!e.length) push('not', 'matches a forbidden shape');
    }
  }
}

/** Render errors the way `glance detector lint` prints them. */
export function formatErrors(errs: ValidationError[]): string[] {
  return errs.map((e) => `${e.path || '<root>'}: ${e.message} [${e.keyword}]`);
}
