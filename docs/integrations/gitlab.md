# GitLab CI/CD

Run the scan as a job and keep the SARIF report as a job artifact. On the
Ultimate tier, GitLab 19.2 or later can also ingest the report as
vulnerabilities, through
[`artifacts:reports:sarif`](https://docs.gitlab.com/ci/yaml/artifacts_reports/).

## What you get

- A job that passes with a warning when the scan has findings at or above
  `--fail-on`, and fails when the scan is incomplete.
- `glance-scanner.sarif` to download from the job, on every tier.
- On Ultimate, with the variant below: findings in the pipeline Security tab,
  the vulnerability report and the merge request security widget.

## Prerequisites

- A runner that can pull `node:22`, or any image with Node 22.5 or later.
- For ingestion: Ultimate, GitLab 19.2 or later, and the Maintainer or Owner
  role ([SARIF reports](https://docs.gitlab.com/user/application_security/detect/sarif/)).

## .gitlab-ci.yml

```yaml
glance-scan:
  image: node:22
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - npx --yes glance-scanner@<version> scan . --sarif > glance-scanner.sarif
  allow_failure:
    exit_codes: 1
  artifacts:
    when: always
    paths:
      - glance-scanner.sarif
    expire_in: 1 week
```

Replace `<version>` with a released version. `artifacts:when: always` keeps
the report when the job fails; the default uploads on success only. Keywords
are from the [CI/CD YAML reference](https://docs.gitlab.com/ci/yaml/).

### Ultimate: ingest the findings

GitLab ingests a SARIF report only when its job succeeds. `allow_failure` does
not change that: the job is still recorded as failed. So the script takes the
exit code itself, as GitLab's page shows. Replace `script` and `artifacts`
above, and delete `allow_failure`:

```yaml
  script:
    - npx --yes glance-scanner@<version> scan . --sarif > glance-scanner.sarif || code=$?
    # 2 = incomplete scan: fail the job, so a partial report is not ingested.
    - if [ "${code:-0}" -ge 2 ]; then exit "$code"; fi
  artifacts:
    when: always
    paths:
      - glance-scanner.sarif
    reports:
      sarif: glance-scanner.sarif
```

## Exit codes

| exit | Job, first config | Job, Ultimate variant |
| --- | --- | --- |
| 0 | passed | passed, report ingested |
| 1 | failed with a warning; the pipeline passes | passed, report ingested |
| 2 | failed; the pipeline fails | failed, report not ingested |

To fail the pipeline on findings in the first config, delete `allow_failure`.
In the variant a job that fails on findings ingests nothing, so findings cannot
fail it. To change which findings exit 1, add `--fail-on medium`.

## Known limits

- **Severity comes from the rule:** GitLab reads the rule's `security-severity`
  before a result's `level`. The scanner sets it to the highest severity among
  the rule's results in that run, so every finding of one rule shows at that
  severity: Critical, High, Medium or Low. Info findings show as Low.
- **Findings are listed as SAST:** GitLab picks the report type from CVE and
  CWE identifiers, and the report has neither.
- **A finding with no line can be dropped:** GitLab keeps one result per rule
  and file when results have no region, and discards the rest without a
  warning. Compare the count with the report after the first import.
- **A pull request can change the tree's own `.glance/` files:** when the
  pipeline builds branches you do not review first, add `--ignore-tree-config`
  and pass a baseline you control with `--baseline <path>`.
- **No SARIF import below Ultimate,** and no conversion recipe here.
- **Not verified here:** neither config was run on a GitLab instance, and
  ingestion was not tested. GitLab's page lists security policies among the
  places findings appear; blocking a merge request that way is not covered.
