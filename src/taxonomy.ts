export const RISK_TAXONOMY = [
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
    id: 'hardcoded_secrets',
    name: 'Hardcoded Secrets',
    description: 'API keys, passwords, tokens visible in code.',
  },
  {
    id: 'xxe_attack',
    name: 'XXE Attack',
    description: 'XML External Entity vulnerabilities.',
  },
  {
    id: 'xss',
    name: 'Cross-Site Scripting (XSS)',
    description: 'Unescaped user input rendered in HTML.',
  },
  {
    id: 'csrf',
    name: 'CSRF',
    description: 'Missing CSRF token validation.',
  },
  {
    id: 'insecure_deserialization',
    name: 'Insecure Deserialization',
    description:
      'Untrusted bytes, such as a downloaded model or dataset, reach a deserializer that can run code or build arbitrary objects.',
  },
  {
    id: 'weak_crypto',
    name: 'Weak Cryptography',
    description: 'Use of weak or deprecated crypto algorithms.',
  },
  {
    id: 'missing_auth',
    name: 'Missing Authentication',
    description:
      'A sensitive endpoint, tool handler or MCP server over HTTP runs without the auth check its peers have.',
  },
  {
    id: 'hardcoded_config',
    name: 'Hardcoded Configuration',
    description: 'Database credentials or config hardcoded.',
  },
  {
    id: 'unvalidated_redirect',
    name: 'Unvalidated Redirect',
    description: 'Open redirects using user-supplied URLs.',
  },
  {
    id: 'information_disclosure',
    name: 'Information Disclosure',
    description:
      'Secrets or personal data reach a model provider, a log, a transcript or an error message that a wider audience reads.',
  },
  {
    id: 'insecure_random',
    name: 'Insecure Random',
    description: 'Weak random number generation for security purposes.',
  },
  {
    id: 'ssrf',
    name: 'Server-Side Request Forgery',
    description:
      'A server-side request goes to a URL or host that input or a model chose, with no block on internal or metadata addresses.',
  },
  {
    id: 'vulnerable_dependency',
    name: 'Vulnerable Dependency',
    description: 'A declared dependency has a published security advisory.',
  },
];
