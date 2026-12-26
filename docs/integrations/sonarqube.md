# SonarQube Server and SonarQube Cloud

Both products import a SARIF 2.1.0 report as external issues, through the
`sonar.sarifReportPaths` analysis parameter. SonarQube Cloud was called
SonarCloud. Vendor pages:
[Server](https://docs.sonarsource.com/sonarqube-server/analyzing-source-code/importing-external-issues/importing-issues-from-sarif-reports),
[Cloud](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/importing-external-issues/importing-issues-from-sarif-reports).

## What you get

Each finding becomes an issue in the project, on its file and line, under the
Security software quality. The issue carries the rule id, such as
`surfaces/override_prior_instructions`, and the scanner's message for that rule, never
the matched text.

## Prerequisites

- A project already analysed by a SonarScanner in CI. SonarQube Cloud imports
  external reports in CI-based analysis only, not in automatic analysis
  ([Cloud: external analyzer reports](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/importing-external-issues/external-analyzer-reports)).
- Node 22.12 or later and npm in the job that runs the scan.
- The Server page names no edition. It was read for SonarQube Server 2026.6;
  check the page for your version.

## Configuration

Run the scan before the scanner, from the project's base directory, so the
paths in the report are relative to it. Run it before any step that runs
project code, such as a build or a test, or in a job of its own:

```bash
# Install outside the project, whose .npmrc and node_modules can change what npx runs.
# A failed install exits 2, because 1 means findings. "|| :" keeps a failed rm from exiting 1.
dir=$(mktemp -d) || exit 2
trap 'rm -rf "$dir" || :' EXIT
npm install --prefix "$dir" --cache "$dir/cache" --ignore-scripts glance-scanner@latest || exit 2
code=0
"$dir/node_modules/.bin/glance-scanner" scan . --sarif > "$dir/report.sarif" || code=$?
# 2 = incomplete scan, and an empty report is a crash: stop here, so neither is imported.
[ "$code" -le 1 ] && [ -s "$dir/report.sarif" ] || exit 2
# Only after the scan: removing or writing a file of that name first could hide a finding.
rm -rf glance-scanner.sarif && mv -f "$dir/report.sarif" glance-scanner.sarif || exit 2
sonar-scanner -Dsonar.sarifReportPaths="$PWD/glance-scanner.sarif" || exit 2
# Fail the job on findings after the import, not before it.
exit "$code"
```

Pass the parameter on the command line, not in `sonar-project.properties`. That
file is in the project, so a pull request could name a report of its own, and a
command-line argument
[overrides it](https://docs.sonarsource.com/sonarqube-server/analyzing-source-code/analysis-parameters/configuration-overview).
The path is absolute because the file can also move the base directory that a
relative path starts from.

The parameter takes a comma-delimited list of paths. With another SonarScanner,
such as the one for Maven or Gradle, pass it the way that scanner takes
command-line arguments. If your SonarScanner is a separate step, leave its line
out of the script, and run that step only when the script exits 0 or 1,
with the report's absolute path as that step sees it.

## Exit codes

| exit | Do |
| --- | --- |
| 0 | import the report |
| 1 | import the report, then fail the job if findings should block |
| 2 | do not import; fail the job. In the script, also a failed install or a failed SonarScanner |

Whether the job fails on exit 1 is your choice: the Sonar quality gate can
decide instead. In that case end the script with `exit 0` after the
SonarScanner.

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

- **A pull request can change the project's own files:** `.glance/` configures
  the scan, and `sonar-project.properties` configures the import, its base
  directory and exclusions included. When the job runs on branches you do not
  review first, add `--ignore-tree-config`, pass a baseline you control with
  `--baseline <path>`, and let the exit code fail the job, not only the quality
  gate.
- **Variables reach the scan:** do not point `NODE_OPTIONS` or an `npm_config_*`
  variable at a file in the project.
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
  guide follows the vendor pages and the report the scanner writes. The script
  was run in a local shell with a stand-in for `sonar-scanner`.
