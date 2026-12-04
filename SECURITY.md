# Security Policy

Glance Scanner is a security tool, so we hold its own code to the same bar
we ask of the code it reads. Thank you for helping us keep it, and the people
who run it, safe.

## Supported versions

We fix security issues in the latest release only. A fix ships as a new patch
release of the current minor line on npm (`glance-scanner`), and the
changelog says so.

| Version | Supported |
| ------- | --------- |
| 2.0.1 (latest) | ✅ |
| < 2.0.1   | ❌ |

Run `npx glance-scanner@latest` to make sure you have the fix.

## Reporting a vulnerability

**Please do not report security vulnerabilities through public issues,
discussions, or pull requests.**

Report it privately through GitHub instead:
**[Report a vulnerability](https://github.com/glance-labs/glance-scanner/security/advisories/new)**
(the Security tab, then "Report a vulnerability"). GitHub's guide to the form
is [here](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).
That is the only channel; we do not take vulnerability reports by email.

A good report includes:

- the version (`npx glance-scanner --version`) and your OS and Node version
- the exact command you ran, and the files or repository it read
- what happened, and what you expected to happen
- a minimal proof of concept, and the impact as you see it
- whether you think it is being exploited already

Please use test data. Do not send us real secrets, and redact your own paths
and tokens from any output you paste.

## What happens next

We are a small team, so these are targets, not guarantees:

- **3 business days:** we acknowledge your report.
- **10 business days:** we tell you whether we accept it, and our plan.
- **90 days:** the longest we aim to take to ship a fix for an accepted issue.
  Most should be much faster.

We will keep you posted in the advisory thread, and we publish a GitHub
Security Advisory (with a CVE where it applies) when the fix is released.
We credit you in the advisory unless you ask us not to. Please give us the
chance to ship a fix before you disclose publicly; if we go quiet past these
targets, tell us in the thread and we will agree a date with you.

## Scope

In scope: anything where scanning untrusted input harms the person running the
scanner, or where it breaks a promise the README makes. For example:

- code from a scanned file, skill, MCP config, or `--repo` clone gets executed
  (for instance `npm` lifecycle scripts, which we run with `--ignore-scripts`)
- the scanner writes to, or reads outside of, what you pointed it at (path
  traversal, following a symlink, a `--repo` clone escaping its temp folder)
- a secret it found, or one from your environment, leaks into its output,
  logs, or a network request, beyond what `--evidence`,
  `--verify-secrets`, and `--with-dependencies` document
- matched text from a finding appears without `--evidence`, so a payload is
  quoted into the agent that called the scanner
- data leaves your machine beyond what the README documents under "What
  reaches the network". By default, semgrep fetches its rules from
  semgrep.dev, and when the scanned directory has a `package.json` and a
  `package-lock.json` or `npm-shrinkwrap.json`, `npm audit --json` sends
  the dependency list to npm's advisory database. `--with-dependencies`
  and `--verify-secrets` send more
- a vulnerability in our install or release path (`install-tools`, the npm
  package, CI workflows)

Out of scope, but please open a normal issue:

- **missed detections and false positives.** A prompt injection, secret, or
  config the scanner does not catch is a detection gap, not a vulnerability,
  even when the input was built to evade it. Coverage gaps are tracked in the
  open. If you think a gap may be high value, high severity, or used in a
  real-world attack, report it privately through the advisory form above.
  Maintainers decide whether it stays private. Any other gap goes into a
  normal public issue.
- vulnerabilities in semgrep, detect-secrets, bandit, pip-audit, or other
  tools we call; report those upstream. Tell us if our use of a tool makes it
  worse.
- findings that need an attacker who can already change your machine, your
  `PATH`, or the scanner's own install
- denial of service from deliberately huge or deeply nested input, unless it
  harms the system beyond the scan itself

## Safe harbor

If you act in good faith, test only against your own setup and data, and
follow this policy, we will not pursue legal action against you, and we will
work with you to understand and fix the issue.

## No bug bounty

This is an MIT-licensed project with no bug bounty. What we can offer is
public credit and our thanks.
