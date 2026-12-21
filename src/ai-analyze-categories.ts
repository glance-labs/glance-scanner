// Data only: the SARIF rule catalogue and the ai-analyze-check command both read it.

/** The `tools` entry of every ai_analyze finding; SARIF picks its rules by it. */
export const AI_ANALYZE_TOOL = 'ai_analyze';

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
  {
    id: 'sql_injection',
    name: 'SQL Injection',
    description: 'Input an attacker controls reaches a SQL query without a bound parameter or a checked allowlist.',
  },
  {
    id: 'command_injection',
    name: 'Command Injection',
    description: 'Input an attacker controls reaches a shell or process command line without quoting or an allowlist.',
  },
  {
    id: 'path_traversal',
    name: 'Path Traversal',
    description:
      'A file path built from input reaches a read, write or delete without being confined to a base directory.',
  },
  {
    id: 'insecure_deserialization',
    name: 'Insecure Deserialization',
    description:
      'Untrusted bytes, such as a downloaded model or dataset, reach a deserializer that can run code or build arbitrary objects.',
  },
  {
    id: 'missing_auth',
    name: 'Missing Authentication',
    description:
      'A sensitive endpoint, tool handler or MCP server over HTTP runs without the auth check its peers have.',
  },
  {
    id: 'information_disclosure',
    name: 'Information Disclosure',
    description:
      'Secrets or personal data reach a model provider, a log, a transcript or an error message that a wider audience reads.',
  },
  {
    id: 'ssrf',
    name: 'Server-Side Request Forgery',
    description:
      'A server-side request goes to a URL or host that input or a model chose, with no block on internal or metadata addresses.',
  },
];
