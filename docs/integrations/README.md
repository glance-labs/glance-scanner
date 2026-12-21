# Integrations

Short guides for running `glance-scanner scan` outside GitHub Actions and
sending its SARIF report to another platform. For GitHub, see
[Upload to GitHub code scanning](../../README.md#upload-to-github-code-scanning).

| Guide | What it covers |
| --- | --- |
| [Jenkins](jenkins.md) | A declarative pipeline stage, the report in the Warnings plugin, exit codes as build status |
| [GitLab CI/CD](gitlab.md) | A job that keeps the report as an artifact; SARIF ingestion on the Ultimate tier |
| [CircleCI](circleci.md) | A job that keeps the report as an artifact; CircleCI shows no SARIF findings |
| [SonarQube Server and SonarQube Cloud](sonarqube.md) | Importing the SARIF report as external issues |
| [JFrog Xray](jfrog-xray.md) | Xray has no SARIF import; what the JFrog Platform offers instead |

The same three facts hold in every guide:

- **The scan reads agent surfaces only:** skills, MCP configs, hooks and
  instruction files. It does not scan source code or dependencies.
- **`--sarif` writes the report to stdout:** redirect it to a file. The job
  log is stderr.
- **Exit codes:** 0 is a complete scan with nothing at or above `--fail-on`,
  1 is findings at or above it, 2 is an incomplete scan or an error. Treat a
  report from an exit 2 run as partial. See
  [Exit codes](../../README.md#exit-codes).

The commands need Node 22.5 or later and write `glance-scanner@<version>`:
replace it with a released version, so a new release cannot change a
pipeline's result unreviewed. Left as it is, the shell reads `<version>` as a
redirect and the command fails. `scan` is the command from 4.0.0; earlier
releases call it `surfaces`.

Each guide links the vendor page a statement comes from. Vendor behaviour
changes between versions, so check the linked page against the version you
run.
