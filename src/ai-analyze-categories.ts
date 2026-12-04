// Data only: the SARIF rule catalogue and the ai-analyze-check command both read it.
import { RISK_TAXONOMY } from './taxonomy';

/** The `tools` entry of every ai_analyze finding; SARIF picks its rules by it. */
export const AI_ANALYZE_TOOL = 'ai_analyze';

/** The classic categories, shared with analyze: one id, name and description for both, so triage can merge them. */
export const AI_ANALYZE_SHARED_IDS = [
  'sql_injection',
  'command_injection',
  'path_traversal',
  'insecure_deserialization',
  'missing_auth',
  'information_disclosure',
  'ssrf',
];

/**
 * The categories the skill asks about, agent-specific first;
 * `skills/scanner-ai-analyze/categories/<id>.md` defines each.
 */
export const AI_ANALYZE_CATEGORIES: ReadonlyArray<{
  id: string;
  name: string;
  description: string;
}> = [
  {
    id: 'excessive_agency',
    name: 'Excessive Agency',
    description:
      'A tool, credential or approval setting in code grants an agent more than its task needs, or runs destructive actions unconfirmed.',
  },
  {
    id: 'indirect_prompt_injection',
    name: 'Indirect Prompt Injection',
    description:
      'Tool output, fetched pages, files or retrieved documents enter a prompt without being marked as untrusted data.',
  },
  {
    id: 'unsafe_output_handling',
    name: 'Unsafe Output Handling',
    description: 'Model output reaches eval, a shell, SQL, a file path or rendered HTML or Markdown without a check.',
  },
  {
    id: 'mcp_tool_poisoning',
    name: 'MCP Tool Poisoning',
    description:
      "An MCP server's tool descriptions or schemas carry instructions for the model, or are fetched or rebuilt at runtime.",
  },
  {
    id: 'memory_poisoning',
    name: 'Memory Poisoning',
    description:
      'The agent writes untrusted content into persistent memory, a vector store or a context file that later loads as instructions.',
  },
  {
    id: 'prompt_as_security_control',
    name: 'Prompt as Security Control',
    description:
      'A system prompt built in code holds a credential, or states an access rule that the code never enforces.',
  },
  {
    id: 'cross_agent_trust',
    name: 'Cross-Agent Trust',
    description:
      'Messages from another agent or an A2A endpoint are treated as trusted instructions, with no authentication.',
  },
  ...AI_ANALYZE_SHARED_IDS.map((id) => {
    const t = RISK_TAXONOMY.find((r) => r.id === id);
    if (!t) throw new Error(`${id} is not in RISK_TAXONOMY`);
    return t;
  }),
];
