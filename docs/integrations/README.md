# Integrations

Short guides for running `glance-scanner scan` outside GitHub Actions and
sending its SARIF report to another platform. For GitHub, see
[Upload to GitHub code scanning](../../README.md#upload-to-github-code-scanning).

| Guide | What it covers |
| --- | --- |
| [Jenkins](jenkins.md) | A declarative pipeline stage, the report in the Warnings plugin, exit codes as build status |
| [GitLab CI/CD](gitlab.md) | The CI/CD Catalog component, or a job to copy; SARIF ingestion on the Ultimate tier |
| [CircleCI](circleci.md) | A job that keeps the report as an artifact; CircleCI shows no SARIF findings |
| [SonarQube Server and SonarQube Cloud](sonarqube.md) | Importing the SARIF report as external issues |
| [JFrog Xray](jfrog-xray.md) | Xray has no SARIF import; what the JFrog Platform offers instead |

The same three facts hold in every guide:

- **The scan reads agent surfaces only:** skills, MCP configs, hooks and
  instruction files. It does not scan source code or dependencies.
- **`--sarif` writes the report to stdout:** redirect it to a file outside the
  project, because the project can hold a symlink at the path you write to. The
  job log is stderr.
- **Exit codes:** 0 is a complete scan with nothing at or above `--fail-on`,
  1 is findings at or above it, 2 is an incomplete scan or an error. Treat a
  report from an exit 2 run as partial. See
  [Exit codes](../../README.md#exit-codes).

The commands need Node 22.12 or later. They run `glance-scanner@latest`, so
they work as written and pick up each release. A new detection can fail a
pipeline that passed the day before, and a major release can change the
command line. To review each release first, replace `latest` with an exact
version.

Where a job can run `docker run`, the
[container image](../guides/docker.md) needs no Node at all.

Each guide links the vendor page a statement comes from. Vendor behaviour
changes between versions, so check the linked page against the version you
run.
