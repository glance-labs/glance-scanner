# JFrog Xray

**Xray has no documented way to import a SARIF report from another tool.** We
found no upload endpoint, CLI command or UI for it in JFrog's documentation,
so this guide has no recipe that makes scanner findings appear as Xray
violations. In JFrog's tools SARIF is an output format: `jf scan` can print it.

What Xray does take in, and why neither fits:

- **[SBOM import](https://docs.jfrog.com/security/docs/sbom-import):**
  CycloneDX and SPDX files, which list components. Scanner findings are about
  files in a repository, not components.
- **[Custom issues](https://docs.jfrog.com/security/reference/create-issue-event)**
  (`POST /api/v1/events`): a vulnerability on a component id and its
  versions. A finding in an `AGENTS.md` or an MCP config has no component id
  or version, so do not map findings onto it.

## The nearest option: attach the report as evidence

The JFrog Platform can store a signed attestation on a build or an artifact,
with [Evidence](https://docs.jfrog.com/governance/docs/evidence-management).
This is Artifactory, not Xray: the report is kept with the build and can be
queried by its type. It does not create Xray violations, and JFrog's pages do
not describe Xray reading evidence that came from another tool.

### Prerequisites

- An Enterprise+ subscription, which JFrog requires for evidence from an
  external source, and Artifactory 7.104.2 or later.
- JFrog CLI, configured with an access token. Basic authentication is not
  supported for evidence.
- A signing key (`rsa`, `ed25519` or `ecdsa`), given with `--key` or
  `JFROG_CLI_SIGNING_KEY`.
- A build already published to Artifactory as build info, or an artifact
  path, to attach the evidence to.
- Node 22.5 or later for the scan.

### Commands

```bash
npx --yes glance-scanner@<version> scan . --sarif > glance-scanner.sarif
code=$?
# 2 = incomplete scan: do not attest a partial report.
[ "$code" -le 1 ] || exit "$code"

jf evd create \
  --predicate glance-scanner.sarif \
  --predicate-type https://docs.oasis-open.org/sarif/sarif/v2.1.0/ \
  --build-name "$JFROG_CLI_BUILD_NAME" \
  --build-number "$JFROG_CLI_BUILD_NUMBER" \
  --key "$EVIDENCE_KEY_PATH" \
  --provider-id glance-scanner
exit "$code"
```

The predicate is the SARIF report itself: JFrog takes any JSON file. The
predicate type is a URL-style name for the kind of evidence. JFrog's pages
give examples and do not list a type for SARIF, so the URL above is our
choice; use one your organisation agrees on and keep it stable. For an
artifact, replace the two build flags with `--subject-repo-path <repo/path>`.
Flags are from
[Create Evidence CLI](https://docs.jfrog.com/governance/docs/create-evidence-cli).

## Exit codes

| exit | Do |
| --- | --- |
| 0 | attach the report |
| 1 | attach the report, then fail the job if findings should block |
| 2 | attach nothing; fail the job |

## Known limits

- **No findings in Xray:** no violations, no watches, no Xray reports. To
  triage findings in a UI, send the same SARIF file to a platform that
  imports it, such as [SonarQube](sonarqube.md), [Jenkins](jenkins.md) or
  [GitHub code scanning](../../README.md#upload-to-github-code-scanning).
- **Not verified here:** the commands follow JFrog's pages and were not run
  against a JFrog instance. Whether a custom predicate type is restricted is
  not stated on those pages.
- **No matched text:** the report names the rule, file and line only.
