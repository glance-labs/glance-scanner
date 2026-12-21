# SonarQube Server and SonarQube Cloud

Both products import a SARIF 2.1.0 report as external issues, through the
`sonar.sarifReportPaths` analysis parameter. SonarQube Cloud was called
SonarCloud. Vendor pages:
[Server](https://docs.sonarsource.com/sonarqube-server/analyzing-source-code/importing-external-issues/importing-issues-from-sarif-reports),
[Cloud](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/importing-external-issues/importing-issues-from-sarif-reports).

## What you get

Each finding becomes an issue in the project, on its file and line, under the
Security software quality. The issue carries the rule id, such as
`surfaces/prompt_injection`, and the scanner's message for that rule, never
the matched text.

## Prerequisites

- A project already analysed by a SonarScanner in CI. SonarQube Cloud imports
  external reports in CI-based analysis only, not in automatic analysis
  ([Cloud: external analyzer reports](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/importing-external-issues/external-analyzer-reports)).
- Node 22.5 or later in the job that runs the scan.
- The Server page names no edition. It was read for SonarQube Server 2026.6;
  check the page for your version.

## Configuration

Run the scan before the scanner, from the project's base directory, so the
paths in the report are relative to it:

```bash
npx --yes glance-scanner@<version> scan . --sarif > glance-scanner.sarif
code=$?
# 2 = incomplete scan: stop here, so a partial report is not imported.
[ "$code" -le 1 ] || exit "$code"
sonar-scanner -Dsonar.sarifReportPaths=glance-scanner.sarif
# Fail the job on findings after the import, not before it.
exit "$code"
```

Or set it in `sonar-project.properties` and keep the scanner step as it is:

```properties
sonar.sarifReportPaths=glance-scanner.sarif
```

The parameter takes a comma-delimited list of paths. With another SonarScanner,
such as the one for Maven or Gradle, pass it the way that scanner takes
analysis parameters.

## Exit codes

| exit | Do |
| --- | --- |
| 0 | import the report |
| 1 | import the report, then fail the job if findings should block |
| 2 | do not import; fail the job |

Whether the job fails on exit 1 is your choice: the Sonar quality gate can
decide instead. In that case end the script with `exit 0` after the scanner.

## Severity

| Finding | SARIF `level` | Server, Standard Experience | Server MQR mode, and Cloud |
| --- | --- | --- | --- |
| critical, high | `error` | Critical | High |
| medium | `warning` | Major | Medium |
| info | `note` | Minor | Low |

- **Server in Standard Experience** reads each result's own `level`.
- **Server in MQR mode, and Cloud,** ignore the result's `level` and read the
  rule's. The scanner sets a rule's level to the highest severity among its
  results in that run, so every finding of one rule shows at that severity.

## Known limits

- **Rules are not managed in Sonar:** they are not on the Rules page or in a
  quality profile. To drop a finding, use the scanner's own
  [baseline](../../README.md#baseline-configuration).
- **Resolving an issue in Sonar does not reach the scanner:** Cloud lets you
  resolve an external issue like any other, and says it has no effect on the
  external tool. The scan still reports the finding and still exits 1.
- **One location per issue:** Sonar uses the first location of a result. The
  scanner writes one result per location, so nothing is lost.
- **A report missing a mandatory field is ignored,** with a line in the
  scanner log. The scanner's report has every mandatory field.
- **Not verified here:** what Sonar does with a finding in a file its analysis
  does not index, such as a file outside `sonar.sources` or one matched by an
  exclusion. The vendor pages do not say. Agent files are often dotfiles, so
  after the first import compare the issue count with the report, and read
  the scanner log.
- **Not verified here:** an import into a running SonarQube instance. This
  guide follows the vendor pages and the report the scanner writes.
