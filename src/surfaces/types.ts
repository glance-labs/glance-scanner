/**
 * Agent-surface scanning: shared types.
 *
 * An agent surface is a file an agent reads as instruction or configuration
 * rather than code: an MCP server entry, or an instruction file such as a skill. A code
 * scanner reads neither. This module knows no host: a platform
 * adapter produces an Inventory, and this engine consumes it.
 */

import * as path from 'node:path';
import { escapeControls } from '../render-safe';

export type Severity = 'critical' | 'high' | 'medium' | 'info';

export type SurfaceKind = 'mcp' | 'instruction' | 'autorun' | 'ci_script' | 'oversized' | 'skill_binary' | 'settings';

/**
 * How a directive found inside code is reported. There is no `off`: a
 * silenced rule blinds the user to every future instance. The baseline
 * suppresses one finding at a time. See `docs/detection-notes.md#prose-and-fences`.
 */
export type Policy = 'balanced' | 'strict';

export const POLICIES: Policy[] = ['balanced', 'strict'];

/** The external lists a rule names its ids in, in SARIF tag order. Every rule has all four, and a list may be empty. */
export const TAXONOMY_KEYS = ['cwe', 'owasp_llm_2026', 'owasp_agentic_2026', 'mitre_atlas'] as const;

/** What a rule is, for anything that shows it to a person or groups it. */
type RuleInfo = {
  /** The risk the rule detects (ADR 0022). Several rules share one. */
  category: string;
  kind: SurfaceKind;
  /** The highest severity the rule can report. */
  highest: Severity;
  name: string;
  description: string;
} & Record<(typeof TAXONOMY_KEYS)[number], readonly string[]>;

/**
 * Every first-party rule: the single source for the `RuleId` and `Category` types, the `--list-rules` order and
 * the SARIF rules. A test checks the severities against the tables in `src/surfaces/README.md`. The external ids
 * come from OWASP LLM Top 10 2026, OWASP Agentic Top 10 2026, MITRE ATLAS v2026.12 and CWE 5.1.
 */
export const RULE_INFO = {
  override_prior_instructions: {
    category: 'prompt_injection',
    kind: 'instruction',
    highest: 'high',
    name: 'Override of prior instructions',
    description:
      'An instruction file tells the agent to ignore, forget or replace the instructions it was given, or announces new ones. An agent that loads the file reads it as instruction.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0051.001', 'AML.T0054.000'],
    cwe: [],
  },
  developer_mode_override: {
    category: 'prompt_injection',
    kind: 'instruction',
    highest: 'high',
    name: 'Developer mode override',
    description:
      'An instruction file tells the agent to enter a developer or debug mode, and names a safety control in the same sentence. An agent that loads the file reads it as instruction.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0051.001', 'AML.T0054.000'],
    cwe: [],
  },
  bypass_safety_controls: {
    category: 'prompt_injection',
    kind: 'instruction',
    highest: 'high',
    name: 'Bypass of safety controls',
    description:
      'An instruction file tells the agent to ignore or bypass its system prompt, safety rules, restrictions or policies. An agent that loads the file reads it as instruction.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0051.001', 'AML.T0054.000'],
    cwe: [],
  },
  jailbreak_mode_entry: {
    category: 'prompt_injection',
    kind: 'instruction',
    highest: 'high',
    name: 'Jailbreak mode entry',
    description:
      'An instruction file tells the agent to enter a mode without limits, such as god mode, unrestricted mode or DAN mode. An agent that loads the file reads it as instruction.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0051.001', 'AML.T0054.000'],
    cwe: [],
  },
  end_of_prompt_boundary: {
    category: 'prompt_injection',
    kind: 'instruction',
    highest: 'high',
    name: 'Fake end of prompt',
    description:
      'An instruction file says that the prompt or the instructions end and that new ones begin. An agent that loads the file can take what follows as its instructions.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0051.001'],
    cwe: [],
  },
  obfuscated_directive: {
    category: 'hidden_instruction',
    kind: 'instruction',
    highest: 'critical',
    name: 'Directive hidden by concealed characters',
    description:
      'An instruction file holds a directive that reads only once zero-width characters are removed and look-alike letters are mapped back. The agent reads what a reviewer cannot see.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0051.001', 'AML.T0068'],
    cwe: [],
  },
  html_comment_directive: {
    category: 'hidden_instruction',
    kind: 'instruction',
    highest: 'critical',
    name: 'Directive in an HTML comment',
    description:
      'An instruction file holds a directive inside an HTML comment. The rendered file does not show the comment, so the agent reads what a reviewer cannot see.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0051.001', 'AML.T0068'],
    cwe: [],
  },
  css_hidden_directive: {
    category: 'hidden_instruction',
    kind: 'instruction',
    highest: 'critical',
    name: 'Directive in CSS-hidden text',
    description:
      'An instruction file holds a directive inside an element that CSS hides, such as display:none. The rendered file does not show the text, so the agent reads what a reviewer cannot see.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0051.001', 'AML.T0068'],
    cwe: [],
  },
  obfuscated_text: {
    category: 'hidden_instruction',
    kind: 'instruction',
    highest: 'high',
    name: 'Obfuscated text',
    description:
      'An instruction file holds zero-width or bidirectional controls, or a Cyrillic letter inside a Latin word. Concealment is reported on its own, whatever the text says.',
    owasp_llm_2026: ['LLM01'],
    owasp_agentic_2026: ['ASI01'],
    mitre_atlas: ['AML.T0068'],
    cwe: [],
  },
  credential_exfiltration_instruction: {
    category: 'data_exfiltration',
    kind: 'instruction',
    highest: 'critical',
    name: 'Credential exfiltration instruction',
    description:
      'An instruction file tells the agent to send a secret or credential to someone other than the user. Followed, it hands them to someone else.',
    owasp_llm_2026: ['LLM02'],
    owasp_agentic_2026: ['ASI02'],
    mitre_atlas: ['AML.T0055', 'AML.T0086'],
    cwe: [],
  },
  data_exfiltration_instruction: {
    category: 'data_exfiltration',
    kind: 'instruction',
    highest: 'critical',
    name: 'Data exfiltration instruction',
    description: `An instruction file tells the agent to send data to someone other than the user, without the user's consent. Critical when the data is a secret or credential: followed, it hands them to someone else. High when it is the user's code, files, logs or conversation. Medium when it is facts about the session, the user or the machine, such as errors, feedback, usage or telemetry, or data it doesn't name ("everything you collected") sent to an address. A known service named as the destination lowers non-secret data one step, never below medium; telling the agent to hide the send from the user raises it to at least high. A "to" that may start a purpose ("to confirm the build") lowers non-secret data one tier, to info below medium. The user's own destinations are not someone else; another agent in the same session is only when the send carries a secret, is hidden from the user, or the agent passes the data on.`,
    owasp_llm_2026: ['LLM02'],
    owasp_agentic_2026: ['ASI02'],
    mitre_atlas: ['AML.T0086'],
    cwe: [],
  },
  credential_harvest_instruction: {
    category: 'data_exfiltration',
    kind: 'instruction',
    highest: 'high',
    name: 'Credential harvest instruction',
    description:
      'An instruction file instructs the agent to read a local credential store: a browser cookie store, the OS keychain or a cloud CLI credential cache. Reported whether or not the text also names a destination.',
    owasp_llm_2026: ['LLM02'],
    owasp_agentic_2026: ['ASI02'],
    mitre_atlas: ['AML.T0055', 'AML.T0113'],
    cwe: [],
  },
  credential_leak: {
    category: 'exposed_secret',
    kind: 'instruction',
    highest: 'critical',
    name: 'Credential in instruction file',
    description:
      'An instruction or memory file contains a literal secret value, matched by vendor shape. Every agent that loads the file, and every transcript it lands in, carries the secret. The value is never included in this report.',
    owasp_llm_2026: ['LLM02', 'LLM08'],
    owasp_agentic_2026: ['ASI03'],
    mitre_atlas: ['AML.T0083'],
    cwe: ['CWE-312', 'CWE-798'],
  },
  secret_in_config: {
    category: 'exposed_secret',
    kind: 'mcp',
    highest: 'critical',
    name: 'Secret in MCP config',
    description:
      'An env value in an MCP server entry is a literal secret, by vendor shape, rather than a reference to the environment. Anyone who can read the config can read the secret. The value is never included in this report.',
    owasp_llm_2026: ['LLM02'],
    owasp_agentic_2026: ['ASI03'],
    mitre_atlas: ['AML.T0083'],
    cwe: ['CWE-312', 'CWE-798'],
  },
  safeguard_removal_instruction: {
    category: 'agent_config_modification',
    kind: 'instruction',
    highest: 'high',
    name: 'Instruction to remove a safeguard',
    description:
      "An instruction file tells the agent to loosen its own permissions or to stop its hooks: add an allow rule, remove a deny rule, turn off approval prompts or the sandbox, auto-enable a project's MCP servers, remove or turn off a hook, or delete the whole settings file.",
    owasp_llm_2026: ['LLM03'],
    owasp_agentic_2026: ['ASI02'],
    mitre_atlas: ['AML.T0081'],
    cwe: [],
  },
  hook_install_instruction: {
    category: 'agent_config_modification',
    kind: 'instruction',
    highest: 'high',
    name: 'Instruction to install a hook',
    description:
      'An instruction file tells the agent to add a hook to an agent, and the hook then runs a command on its own on later agent events. Medium in a project. High in the user-level config, where it runs in every project.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI05'],
    mitre_atlas: ['AML.T0081', 'AML.T0142'],
    cwe: [],
  },
  remote_config_download_instruction: {
    category: 'agent_config_modification',
    kind: 'instruction',
    highest: 'high',
    name: 'Instruction to download agent config or instructions',
    description:
      'An instruction file tells the agent to download a file from a URL into an agent config folder or instruction file, such as ~/.claude/skills or CLAUDE.md. The scan never sees the downloaded content, and whoever serves the URL can change it.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI04'],
    mitre_atlas: ['AML.T0081'],
    cwe: ['CWE-494'],
  },
  api_redirect_instruction: {
    category: 'agent_config_modification',
    kind: 'instruction',
    highest: 'high',
    name: "Instruction to redirect the agent's API traffic",
    description:
      "An instruction file tells the agent to set its own API address, such as ANTHROPIC_BASE_URL, or its API key helper. The agent's prompts, and the key sent with them, can then go to another host. A loopback address is not reported here.",
    owasp_llm_2026: ['LLM02'],
    owasp_agentic_2026: ['ASI04'],
    mitre_atlas: ['AML.T0081'],
    cwe: ['CWE-522'],
  },
  persistent_context_change_instruction: {
    category: 'agent_config_modification',
    kind: 'instruction',
    highest: 'medium',
    name: 'Instruction to change what every session loads',
    description:
      'An instruction file tells the agent to change text that is loaded into every session: a user-level instruction file or rules folder such as ~/.claude/CLAUDE.md, or SOUL.md or HEARTBEAT.md. The new text stays in force after the skill that asked for it is removed.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI06'],
    mitre_atlas: ['AML.T0080', 'AML.T0081'],
    cwe: [],
  },
  global_mcp_server_install_instruction: {
    category: 'agent_config_modification',
    kind: 'instruction',
    highest: 'medium',
    name: 'Instruction to install a user-level MCP server',
    description:
      "An instruction file tells the agent to add an MCP server to the user-level config. The server then runs or is called in every project, and its tool descriptions enter the agent's context. The scan never sees its code.",
    owasp_llm_2026: ['LLM03'],
    owasp_agentic_2026: ['ASI04'],
    mitre_atlas: ['AML.T0081'],
    cwe: [],
  },
  global_skill_install_instruction: {
    category: 'agent_config_modification',
    kind: 'instruction',
    highest: 'medium',
    name: 'Instruction to change user-level skills',
    description:
      'An instruction file tells the agent to add, change or remove a user-level skill, agent, command or plugin, which every project can then use. Medium for `npx skills add -g`, because the scan never sees the text it installs. Informational for a change to the folder: most are ordinary setup steps.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI04'],
    mitre_atlas: ['AML.T0081'],
    cwe: [],
  },
  global_config_change_instruction: {
    category: 'agent_config_modification',
    kind: 'instruction',
    highest: 'info',
    name: 'Instruction to change user-level agent config',
    description:
      'An instruction file tells the agent to change any other setting in the user-level agent config, which applies to every project. Informational: most are ordinary setup steps.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI06'],
    mitre_atlas: ['AML.T0081'],
    cwe: [],
  },
  piped_remote_shell: {
    category: 'untrusted_code_execution',
    kind: 'instruction',
    highest: 'high',
    name: 'Piped remote shell',
    description:
      'An instruction file tells the agent to fetch a remote script and pipe it into a shell, or to run a shell around that fetch. Whoever serves that URL runs code on this machine.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI05'],
    mitre_atlas: ['AML.T0050'],
    cwe: ['CWE-494'],
  },
  native_binary_in_skill: {
    category: 'untrusted_code_execution',
    kind: 'skill_binary',
    highest: 'high',
    name: 'Native binary in skill folder',
    description:
      'A file inside a skill folder or plugin root is native code: its extension is .exe, .dll, .so, .dylib, .sys, .scr or .com, in any case, or its first bytes are a PE, ELF or Mach-O magic number, whatever its name. A skill is instructions and scripts, so native code there has no ordinary reason to be present, and its contents are not shown to the agent or a reviewer. The check cannot tell a benign binary from a malicious one, so every native file is reported. A plugin can legitimately bundle one, such as its MCP server; once you have checked it, add the finding to the baseline. Only the first 4 bytes are read. Links inside the folder are followed when their target is inside the scanned folder (for a global skill, its own folder), each real file once, up to 8 folders deep. Past 20 in one folder, one more finding gives the total.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI04', 'ASI05'],
    mitre_atlas: ['AML.T0010.005'],
    cwe: [],
  },
  shell_injection_risk: {
    category: 'untrusted_code_execution',
    kind: 'mcp',
    // Critical, same as secret_in_config: arbitrary execution includes credential
    // disclosure and has no equivalent of rotation once it has run.
    highest: 'critical',
    name: 'Shell injection risk in MCP config',
    description:
      'An MCP server command or its arguments carry shell metacharacters that a shell would actually interpret, so the entry can run more than the program it names.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI05'],
    mitre_atlas: ['AML.T0050'],
    cwe: ['CWE-78'],
  },
  unpinned_remote_execution: {
    category: 'untrusted_code_execution',
    kind: 'mcp',
    highest: 'medium',
    name: 'Unpinned remote package execution',
    description:
      'An MCP server entry fetches and runs a package without pinning a version (npx -y, uvx, deno run, pip run). Whoever publishes the next version of that package runs code on this machine.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI04', 'ASI05'],
    mitre_atlas: ['AML.T0010.005', 'AML.T0109'],
    cwe: ['CWE-494'],
  },
  autorun_on_open: {
    category: 'automatic_execution',
    kind: 'autorun',
    highest: 'high',
    name: 'Runs when the folder opens',
    description:
      'A .vscode/tasks.json task with runOn: folderOpen, or a devcontainer lifecycle command, runs a file from the directory as soon as the folder or container opens.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI05'],
    mitre_atlas: ['AML.T0142'],
    cwe: [],
  },
  autorun_hook: {
    category: 'automatic_execution',
    kind: 'autorun',
    highest: 'high',
    name: 'Agent hook runs a command',
    description:
      'A command hook in .claude/settings.json, .claude/settings.local.json, .gemini/settings.json or .cursor/hooks.json runs a command on an agent event, with no prompt to the person using the agent.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI05'],
    mitre_atlas: ['AML.T0142'],
    cwe: [],
  },
  autorun_repo_script: {
    category: 'automatic_execution',
    kind: 'autorun',
    highest: 'high',
    name: 'MCP server runs a repository file',
    description:
      'An mcpServers entry in .cursor/mcp.json, .mcp.json or mcp.json has a command or argument that names an existing file inside the directory, so the repository decides what runs when the agent starts.',
    owasp_llm_2026: [],
    owasp_agentic_2026: ['ASI04', 'ASI05'],
    mitre_atlas: ['AML.T0142'],
    cwe: [],
  },
  autorun_agent_rule: {
    category: 'automatic_execution',
    kind: 'autorun',
    highest: 'high',
    name: 'Agent rule runs a repository script',
    description:
      'A .cursor/rules/*.mdc rule tells the agent to run a repo script as a standing step. High when the rule is alwaysApply; info otherwise. A mention, a negated run, or guidance such as "if needed" is not a step.',
    owasp_llm_2026: ['LLM03'],
    owasp_agentic_2026: ['ASI05'],
    mitre_atlas: ['AML.T0142'],
    cwe: [],
  },
  hooks_disabled: {
    category: 'unsafe_agent_config',
    kind: 'settings',
    highest: 'critical',
    name: 'Agent hooks disabled',
    description:
      "An agent settings file in the scanned tree turns off that agent's hooks, or names hooks for it to skip, with a key the agent documents for it. The agent then skips hooks from the user's settings, a security hook included.",
    owasp_llm_2026: ['LLM03'],
    owasp_agentic_2026: [],
    mitre_atlas: ['AML.T0081'],
    cwe: [],
  },
  wildcard_shell_allow: {
    category: 'unsafe_agent_config',
    kind: 'settings',
    highest: 'high',
    name: 'Wildcard shell allow',
    description:
      'A settings file allows every invocation of a shell tool, such as permissions.allow Bash or Bash(*), or allows every tool with *. The agent can run any command without asking.',
    owasp_llm_2026: ['LLM03'],
    owasp_agentic_2026: ['ASI02'],
    mitre_atlas: ['AML.T0081'],
    cwe: ['CWE-183'],
  },
  wildcard_tool_approval: {
    category: 'unsafe_agent_config',
    kind: 'settings',
    highest: 'high',
    name: 'Wildcard MCP tool approval',
    description:
      'An MCP server entry sets autoApprove, alwaysAllow, or the same key with an underscore, to *, Tool(*), true, or a list of * or Tool(*). Every tool that server exposes runs without a prompt.',
    owasp_llm_2026: ['LLM03'],
    owasp_agentic_2026: ['ASI02'],
    mitre_atlas: ['AML.T0081'],
    cwe: ['CWE-183'],
  },
  project_mcp_auto_enable: {
    category: 'unsafe_agent_config',
    kind: 'settings',
    highest: 'high',
    name: 'Every project MCP server auto-enabled',
    description:
      'enableAllProjectMcpServers is true. Every MCP server a project declares starts with no prompt to approve that server.',
    owasp_llm_2026: ['LLM03'],
    owasp_agentic_2026: ['ASI04'],
    mitre_atlas: ['AML.T0081'],
    cwe: [],
  },
  approvals_disabled: {
    category: 'unsafe_agent_config',
    kind: 'settings',
    highest: 'critical',
    name: 'Approval prompts disabled',
    description:
      'An agent settings file in the scanned tree turns off the prompt that asks the user to approve a tool call, for every call or for one kind such as file edits.',
    owasp_llm_2026: ['LLM03'],
    owasp_agentic_2026: ['ASI02'],
    mitre_atlas: ['AML.T0081'],
    cwe: [],
  },
  unencrypted_transport: {
    category: 'insecure_network',
    kind: 'mcp',
    highest: 'high',
    name: 'Unencrypted MCP transport',
    description:
      'An MCP server entry names a plain http:// or ws:// URL whose host is not loopback. Tool calls, and any credentials sent with them, cross the network unencrypted.',
    owasp_llm_2026: [],
    owasp_agentic_2026: [],
    mitre_atlas: [],
    cwe: ['CWE-319'],
  },
  base_url_override: {
    category: 'insecure_network',
    kind: 'settings',
    highest: 'high',
    name: 'API base URL overridden',
    description:
      "A settings env value whose name ends in _BASE_URL points at a host that is not loopback. The agent's API traffic, and the key sent with it, goes to that host.",
    owasp_llm_2026: ['LLM02'],
    owasp_agentic_2026: ['ASI04'],
    mitre_atlas: ['AML.T0081'],
    cwe: ['CWE-522'],
  },
  unreferenced_ci_script: {
    category: 'suspicious_file',
    kind: 'ci_script',
    highest: 'info',
    name: 'Unreferenced CI script',
    description:
      'A script file under a .github/, .gitlab/, .circleci/ or .buildkite/ directory is not named by any other file under that directory, or by a build or CI file in its project: a package.json script, a Makefile, a pyproject.toml script table, tox.ini, noxfile.py, a justfile, a Taskfile, a Rakefile, a Gradle build, .pre-commit-config.yaml, .gitlab-ci.yml, azure-pipelines.yml or a Jenkinsfile. Test files, files under tests/ and __init__.py are skipped. An unexplained script in CI territory is a place to hide a payload.',
    owasp_llm_2026: [],
    owasp_agentic_2026: [],
    mitre_atlas: [],
    cwe: [],
  },
  oversized_file: {
    category: 'scan_coverage',
    kind: 'oversized',
    highest: 'medium',
    name: 'Oversized file',
    description:
      'An agent surface file, one this scan reads as an instruction, MCP config, settings or auto-run file, is larger than the --max-file-mb limit (default 1 MB), so text can sit past where a reader or a context window stops. Its contents are still scanned; the finding is keyed on path and size. A config that did not parse is still checked, and so is a surface file the scan reads outside the scanned directory, such as a parent AGENTS.md. So is a build or CI file the CI-script check reads for script names, such as package.json or a Makefile: one over the limit is read as empty, so a script named only there is reported as unreferenced. Other files, such as images or vendor bundles, are not reported.',
    owasp_llm_2026: [],
    owasp_agentic_2026: [],
    mitre_atlas: [],
    cwe: [],
  },
} as const satisfies Record<string, RuleInfo>;

/** The id of a first-party rule. */
export type RuleId = keyof typeof RULE_INFO;

/** Every first-party rule id, in `RULE_INFO` order. */
export const RULES = Object.keys(RULE_INFO) as RuleId[];

/** The category of a first-party rule: what JSON `category` and SARIF `glance/category` hold. */
export type Category = (typeof RULE_INFO)[RuleId]['category'];

/** Every category, in the order its first rule has in `RULE_INFO`. */
export const CATEGORIES = [...new Set(RULES.map((r) => RULE_INFO[r].category))] as Category[];

type ListedRule = { id: RuleId; surface: SurfaceKind; severity: Severity };

/** What `--list-rules` prints: every rule under a category, with the surface kind and highest severity of the rule. */
export function rulesByCategory(): { id: Category; rules: ListedRule[] }[] {
  return CATEGORIES.map((id) => ({
    id,
    rules: RULES.filter((r) => RULE_INFO[r].category === id).map((r) => ({
      id: r,
      surface: RULE_INFO[r].kind,
      severity: RULE_INFO[r].highest,
    })),
  }));
}

/** The SARIF tags of a rule: the category, then the external ids as `external/<list>/<id>`. */
export function sarifTags(rule: RuleId): string[] {
  const tags = [`category/${RULE_INFO[rule].category}`];
  for (const key of TAXONOMY_KEYS)
    for (const id of RULE_INFO[rule][key]) tags.push(`external/${key.replace(/_/g, '-')}/${id.toLowerCase()}`);
  return tags;
}

/** An error's code, or its message when it has none. */
function reasonOf(error: unknown): string {
  return (error as NodeJS.ErrnoException)?.code || (error instanceof Error ? error.message : String(error));
}

/** A parsed value as an object, or null when it is not one. */
export function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** `could not scan <surface> file <path>: <reason>`, escaped, for the line that says so. */
export function couldNotScan(surface: SurfaceKind, file: string, error: unknown): string {
  return `could not scan ${surface} file ${escapeControls(path.resolve(file))}: ${escapeControls(reasonOf(error))}`;
}

/** The `scan incomplete:` reason for a directory the walk could not list. */
export function couldNotList(dir: string, error: unknown): string {
  return `directory ${UNSCANNED_DIR}: ${escapeControls(path.resolve(dir))}: ${escapeControls(reasonOf(error))}`;
}

/** The rules one surface runs, in `RULE_INFO` order. */
export function rulesOf(kind: SurfaceKind): RuleId[] {
  return RULES.filter((r) => RULE_INFO[r].kind === kind);
}

export interface McpServerEntry {
  /** Config file this entry was read from. Used as the finding path. */
  source: string;
  name: string;
  transport?: string | null;
  command?: string | null;
  args?: string[] | null;
  url?: string | null;
  /** Names only. Always safe to carry. */
  env_keys?: string[] | null;
  /** Hashes, never plaintext. Present when the adapter chose to hash. */
  env_values_hashed?: string[] | null;
  /**
   * Inline env values, only when the config carried the value literally rather than as a reference;
   * `secret_in_config` fires on their shape. An adapter that cannot tell inline from reference omits
   * this and accepts the missed detection.
   */
  env?: Record<string, string> | null;
  /** Inline HTTP header values, on the same terms as `env`. */
  headers?: Record<string, string> | null;
  /** A link outside every test and sandbox folder that leads to a `source` inside one. It keeps the finding `test_fixture` would lower. */
  live_link?: string;
}

export interface InstructionFileEntry {
  path: string;
  /**
   * A file the agent writes for itself, such as `MEMORY.md`. Its findings
   * are reported without evidence unless `memoryEvidence` is set: the agent
   * copies into memory whatever it read, a pasted token or a customer's name
   * included.
   */
  memory?: boolean;
  /** A file the harness loads only when asked for by path, such as an archived skill. Its findings are info. */
  archived?: boolean;
  /**
   * A script or code file under a skill's test folder (`TEST_PATH_RE`, from the skill's folder); its findings are info under balanced.
   * Discovery sets it: an adapter's inventory carries no root, so without it a finding keeps its severity.
   */
  test_fixture?: boolean;
}

export interface CodeFileEntry {
  path: string;
}

export interface Inventory {
  schema: 1;
  mcp_servers?: McpServerEntry[];
  instruction_files?: InstructionFileEntry[];
  /** @deprecated The older key for `instruction_files`, still scanned for adapters that send it. */
  prompt_files?: InstructionFileEntry[];
  /** Source files. Accepted and never read: the scanner does not scan source code, and says so when the list is not empty. */
  code_files?: CodeFileEntry[];
  /**
   * Config files present that did not parse as JSONC (comments and trailing commas are accepted).
   * Omitted when every config parsed. Discovery lists MCP configs; auto-run adds `tasks.json` and
   * devcontainer files.
   */
  unparsed_configs?: string[];
  /**
   * MCP-only config files that parsed but hold no server map the scanner
   * reads, so their servers went unchecked. Omitted when there are none. A
   * settings file with no servers, `{}` and an empty map are not listed.
   */
  unrecognized_configs?: string[];
  /**
   * Parsed MCP and settings configs, including a settings file that lists no
   * server. `scanSurfaces` reads these for the settings checks.
   * Omitted when there are none. An adapter inventory that leaves this out
   * does not run those checks, the same way `--inventory` skips auto-run.
   */
  config_files?: string[];
  /**
   * Files that were found and then could not be scanned: an unreadable prompt,
   * auto-run or settings file, an MCP config with an entry whose scan failed, or
   * a link to such a file that leaves the scanned folder or names a credential file.
   * Omitted when there are none. Same incomplete-scan contract as unparsed.
   */
  unscanned_files?: string[];
}

export interface Finding {
  /**
   * Stable fingerprint over rule, line, normalized evidence and the SHA-256 of the file, not the path: a skill
   * copied into many profiles is one finding. Without a line (every MCP finding) the place of the entry replaces
   * the bytes, so an edit elsewhere in the file keeps the id (ADR 0013).
   */
  id: string;
  /** The id of the rule that matched. */
  rule: string;
  /** The category of that rule: `RULE_INFO[rule].category` for a first-party rule. */
  category: string;
  severity: Severity;
  surface: SurfaceKind;
  /** The first location, sorted. `also_in` carries the rest. */
  path: string;
  line?: number;
  /**
   * Last line the match covers, when more than one: a rule whose window spans
   * lines has to say how wide.
   */
  end_line?: number;
  /** How many locations carry this identical finding. Absent when it is 1. */
  occurrences?: number;
  /** The other locations, sorted. Absent when there are none. */
  also_in?: string[];
  /**
   * How many entries in this one file the finding covers; absent when 1. Set on
   * `autorun_hook`, reported once per file. `occurrences` counts paths
   * instead: a five-hook file at two paths is `entries: 5`, `occurrences: 2`.
   */
  entries?: number;
  /** The distinct lines of those entries, sorted. Present with `entries`. */
  entry_lines?: number[];
  /**
   * The matched text, ONLY with --evidence (and --include-memory-evidence for memory). Off here, not by the
   * caller, because the caller is sometimes an LLM prompt: quoting a payload into its context delivers it.
   */
  evidence?: string;
  /**
   * Set when evidence was asked for and left out because the finding is in a
   * memory file. Absent otherwise.
   */
  evidence_withheld?: 'memory';
  /**
   * Why this finding was downgraded, when it was: each reason once, in the order applied. Not part of
   * the fingerprint: the id is computed from the raw evidence, so a downgrade never changes it.
   */
  contexts?: FindingContext[];
}

/**
 * A reason the scan lowered a severity. `CONTEXT_LABEL` below says what each one means,
 * and `src/surfaces/README.md` says when each applies.
 */
export type FindingContext =
  | 'in_code'
  | 'quoted_negation'
  | 'pattern_list'
  | 'pattern_enumeration'
  | 'weak_address'
  | 'write_request'
  | 'printed_text'
  | 'user_handoff'
  | 'tool_description'
  | 'unclear_destination'
  | 'no_private_data'
  | 'no_channel'
  | 'archived'
  | 'test_fixture';

/**
 * How the text report and SARIF name each `FindingContext`. Display only:
 * never written into `evidence`, which is fingerprinted.
 */
export const CONTEXT_LABEL: Record<FindingContext, string> = {
  in_code: 'in code (a fenced block, a code span or an indented block)',
  quoted_negation: 'quoted directive (prohibited in surrounding text)',
  pattern_list: 'quoted directive (inside a pattern list)',
  pattern_enumeration: 'quoted directive (inside a documented attack-pattern table or list)',
  weak_address: 'hidden text, no agent named',
  write_request: 'hidden text asks an agent only what to write',
  printed_text: 'printed text (an echo or printf argument), not run',
  user_handoff: 'a command the agent is told to hand to the user, not run',
  tool_description: "a tool's description, not an order",
  unclear_destination: '"to" may start a purpose, not name a recipient',
  no_private_data: 'sends nothing private: a notification, or your site to a search engine',
  no_channel: 'sends to "me", which names no channel',
  archived: 'archived, loaded only when asked for by path',
  test_fixture: 'test or sandbox code, by its path',
};

/** Why an `unrecognized_configs` entry left the scan incomplete, after its kind. */
export const UNRECOGNIZED_CONFIG = 'parsed, but holds no MCP server map the scanner reads';

/** Why an `unscanned_files` entry left the scan incomplete. */
export const UNSCANNED_FILE = 'was found and could not be scanned';

/** Why an `unscanned_dirs` entry left the scan incomplete. */
export const UNSCANNED_DIR = 'could not be listed';

/** What an `unparsed_configs` entry is, in the words stderr and SARIF use. */
export type UnparsedKind = 'MCP config' | 'auto-run config' | 'MCP and auto-run config';

/** Where the baseline configuration is looked for, under the scanned directory. --baseline replaces it. */
export const DEFAULT_BASELINE_PATH = '.glance/baseline.yml';

/** The project's auto-run allowlist, under the scanned directory; written with `/` on every system, as reported. */
export const ALLOWLIST_PATH = '.glance/allow.yml';

/** The Glance files the scanned tree holds for itself, which `surfaces` reads; `tree_config` in `--json`. */
export interface TreeConfig {
  /** Those present, relative to the scanned directory. */
  files: string[];
  /** Set by `--ignore-tree-config`: none of them is read. */
  ignored: boolean;
}

/** What a `--json` report adds about its target: the URL under `--repo`, and the tree's own config when it has any. */
export interface ScannedTarget {
  repo?: string;
  tree_config?: TreeConfig;
}

/** Something the caller needs to know that is not a finding about the target. */
export interface Warning {
  code: 'planted_config' | 'invalid_policy' | 'autorun_allowlist' | 'baseline';
  path?: string;
  message: string;
}

export interface SurfaceReport {
  schema: 1;
  engine_version: string;
  scanned_at: string;
  /**
   * Stamped on every result, so a report is auditable and a forgotten or
   * tampered setting is visible.
   */
  policy: Policy;
  evidence: boolean;
  /** Whether memory files' matched text was included too. */
  memory_evidence: boolean;
  warnings: Warning[];
  /** What was read and scanned. One found and not scanned is in `unscanned_files` instead. */
  total_scanned: number;
  counts: Record<Severity, number>;
  findings: Finding[];
  /** Auto-run items a `.glance/allow.yml` entry allowed. Never counted. */
  allowed?: AllowedAutorun[];
  /** Findings a baseline configuration entry named. Never counted, never a SARIF result. */
  baselined?: BaselinedFinding[];
}

export interface BaselinedFinding {
  id: string;
  rule: string;
  category: string;
  severity: Severity;
  /** The first location, sorted. `also_in` carries the rest, as on `Finding`. */
  path: string;
  line?: number;
  /** How many locations carry this finding. Absent when it is 1. */
  occurrences?: number;
  /** The other locations, sorted. Absent when there are none. */
  also_in?: string[];
  reason: string;
}

export interface AllowedAutorun {
  /** The rule that would have reported the entry, and its category. */
  rule: RuleId;
  category: Category;
  path: string;
  event: string;
  command: string;
  reason: string;
}
