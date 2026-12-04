/**
 * The `details` an analyze finding carries: the engine's own record, in the
 * engine's JSON field names. Only the fields this code reads are typed. A
 * report written by an agent (`ai_analyze`) can hold any JSON here, so readers
 * go through `detailsField` and check what they get.
 */
import type { DenylistDetails } from './package-denylist';

/** A semgrep finding's details: the normalised check id and the rule's metadata. */
export interface SemgrepDetails {
  check_id: string;
  cwe?: string | string[];
  owasp?: string | string[];
  references?: string[];
}

/** A detect-secrets `results` entry. */
export interface DetectSecretsSecret {
  type?: string;
  filename?: string;
  hashed_secret?: string;
  is_verified?: boolean;
  line_number?: number;
}

/** A bandit `results` entry. */
export interface BanditIssue {
  filename: string;
  line_number?: number;
  issue_severity: string;
  issue_confidence?: string;
  issue_text: string;
  test_id?: string;
  test_name?: string;
  more_info?: string;
}

/** A pylint `--output-format=json` message. */
export interface PylintMessage {
  type: string;
  path: string;
  line?: number;
  column?: number;
  message: string;
  symbol?: string;
  'message-id'?: string;
}

/** A pip-audit vulnerability, with the package it was found in. */
export interface PipAuditDetails {
  id?: string;
  description?: string;
  fix_versions?: string[];
  aliases?: string[];
  name?: string;
  version?: string;
}

/** An npm audit advisory: the object form of a `via` entry. */
export interface NpmAuditAdvisory {
  source?: number;
  name?: string;
  title?: string;
  url?: string;
  severity?: string;
  range?: string;
}

/** npm audit's `fixAvailable` when it names the fix. */
export interface NpmAuditFix {
  name?: string;
  version?: string;
  isSemVerMajor?: boolean;
}

/** An npm audit `vulnerabilities` entry. `via` holds advisories, or names of the packages it comes through. */
export interface NpmAuditVulnerability {
  name?: string;
  severity?: string;
  range?: string;
  via?: Array<string | NpmAuditAdvisory>;
  fixAvailable?: boolean | NpmAuditFix;
}

/** An npm audit finding's details: the vulnerability, named. */
export type NpmAuditDetails = NpmAuditVulnerability & { name: string };

export type FindingDetails =
  | SemgrepDetails
  | DetectSecretsSecret
  | BanditIssue
  | PylintMessage
  | PipAuditDetails
  | NpmAuditDetails
  | DenylistDetails;

type KeyOf<T> = T extends unknown ? keyof T : never;
type ValueOf<T, K extends PropertyKey> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;

/** A field of a finding's details, whichever engine wrote them; undefined when they are not an object. */
export function detailsField<K extends KeyOf<FindingDetails>>(
  details: unknown,
  key: K,
): ValueOf<FindingDetails, K> | undefined {
  if (!details || typeof details !== 'object') return undefined;
  return (details as Partial<Record<K, ValueOf<FindingDetails, K>>>)[key];
}
