# JFrog Xray

**Xray has no documented way to import a SARIF report from another tool.**
Therefore, this guide has no recipe that makes scanner findings appear as Xray
violations. In JFrog's tools SARIF is an output format: `jf scan` can print it.

What Xray does take in, and why neither fits:

- **[SBOM import](https://docs.jfrog.com/security/docs/sbom-import):**
  CycloneDX and SPDX files, which list components. Scanner findings are about
  files in a repository, not components.
- **[Custom issues](https://docs.jfrog.com/security/reference/create-issue-event)**
  (`POST /api/v1/events`): a vulnerability on a component id and its
  versions. A finding in an `AGENTS.md` or an MCP config has no component id
  or version, so do not map findings onto it.

## What we can do: attach the report as evidence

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
- Node 22.12 or later and npm for the scan.

### Commands

```bash
# Install outside the project, whose .npmrc and node_modules can change what npx runs.
# A failed install exits 2, because 1 means findings. "|| :" keeps a failed rm from exiting 1.
dir=$(mktemp -d) || exit 2
trap 'rm -rf "$dir" || :' EXIT
npm install --prefix "$dir" --cache "$dir/cache" --ignore-scripts glance-scanner@latest || exit 2
code=0
"$dir/node_modules/.bin/glance-scanner" scan . --json > "$dir/glance-scanner.json" || code=$?
# 2 = incomplete scan, and an empty report is a crash: attest neither.
[ "$code" -le 1 ] && [ -s "$dir/glance-scanner.json" ] || exit 2

jf evd create \
  --predicate "$dir/glance-scanner.json" \
  --predicate-type https://github.com/glance-labs/glance-scanner/report/v1 \
  --build-name "$JFROG_CLI_BUILD_NAME" \
  --build-number "$JFROG_CLI_BUILD_NUMBER" \
  --key "$EVIDENCE_KEY_PATH" \
  --provider-id glance-scanner || exit 2
exit "$code"
```

The report stays outside the project, so the attested file is never one that the
project committed.

The predicate is the scanner's own JSON report: JFrog takes any JSON file and
reads none of it, so SARIF gains nothing here. The JSON report also records
the scanner version, the policy, the scan time and the findings a baseline
allowed. The predicate type is a URL-style name for the kind of evidence. JFrog lists
sample types and none for this report, and its
[REST example](https://docs.jfrog.com/governance/docs/create-evidence-using-rest-apis)
uses a custom one. The URL above follows in-toto's
[TypeURI](https://github.com/in-toto/attestation/blob/main/spec/v1/field_types.md)
rules: a name under a namespace its owner controls, with a version, which need
not resolve to a page. The `1` is the report's `schema` field. For an
artifact, replace the two build flags with `--subject-repo-path <repo/path>`.
Flags are from
[Create Evidence CLI](https://docs.jfrog.com/governance/docs/create-evidence-cli).

## Exit codes

| exit | Do |
| --- | --- |
| 0 | attach the report |
| 1 | attach the report, then fail the job if findings should block |
| 2 | attach nothing; fail the job. In the script, also a failed install or a failed `jf` |

## Known limits

- **No findings in Xray:** no violations, no watches, no Xray reports. To
  triage findings in a UI, send a `--sarif` report to a platform that
  imports it, such as [SonarQube](sonarqube.md), [Jenkins](jenkins.md) or
  [GitHub code scanning](../../README.md#upload-to-github-code-scanning).
- **Not verified here:** the commands follow JFrog's pages and were not run
  against a JFrog instance. The script was run in a local shell with a stand-in
  for `jf`. JFrog's pages do not say how a custom
  predicate type is shown, or that one is refused.
- **No matched text:** the report names the rule, file and line only.
