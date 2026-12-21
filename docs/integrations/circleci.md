# CircleCI

Run the scan as a job and keep the SARIF report as a job artifact.

**CircleCI has no documented way to show SARIF findings.** Its test results
view reads JUnit XML only
([Collect test data](https://circleci.com/docs/guides/test/collect-test-data/)),
and we found no SARIF import in its documentation. The report is a file to
download, or to send on to a platform that imports it, such as
[SonarQube](sonarqube.md).

## What you get

- A job that fails when the scan has findings at or above `--fail-on`, or is
  incomplete.
- `glance-scanner.sarif` on the job's Artifacts tab
  ([Store build artifacts](https://circleci.com/docs/guides/optimize/artifacts/)).

## Prerequisites

- An executor with Node 22.5 or later. The config uses `cimg/node`, whose
  tags are a Node version; a minor tag such as `22.24` follows its patch
  releases ([image page](https://circleci.com/developer/images/image/cimg/node),
  [tags](https://hub.docker.com/r/cimg/node/tags)).

## .circleci/config.yml

```yaml
version: 2.1

jobs:
  glance-scan:
    docker:
      - image: cimg/node:22.24
    steps:
      - checkout
      - run:
          name: Glance scan
          command: npx --yes glance-scanner@<version> scan . --sarif > glance-scanner.sarif
      - store_artifacts:
          path: glance-scanner.sarif
          when: always

workflows:
  scan:
    jobs:
      - glance-scan
```

Replace `<version>` with a released version. After a step fails, no further
steps run unless they set `when: always` or `when: on_fail`; the default is
`on_success`. So `when: always` on `store_artifacts` keeps the report when the
scan step fails, and the job still ends with the scan's result. Step keys are
from the
[configuration reference](https://circleci.com/docs/reference/configuration-reference/).

## Exit codes

| exit | Job | Report stored |
| --- | --- | --- |
| 0 | success | yes |
| 1 | failed | yes |
| 2 | failed | yes, partial |

CircleCI has no status between success and failed, so findings either fail
the job or they do not. To pass on findings and fail only on an incomplete
scan, replace the `command`:

```yaml
          command: |
            code=0
            npx --yes glance-scanner@<version> scan . --sarif > glance-scanner.sarif || code=$?
            # 1 = findings: pass. 2 = incomplete scan: fail.
            [ "$code" -le 1 ] || exit "$code"
```

## Known limits

- **Exit 1 and exit 2 look the same in the UI:** both are a failed job. Read
  the step log to tell findings from an incomplete scan; after exit 2 the
  stored report is partial.
- **Artifacts expire:** 30 days is the default and the longest storage period
  CircleCI allows.
- **A pull request can change the tree's own `.glance/` files:** when the
  pipeline builds branches you do not review first, such as forked pull
  requests, add `--ignore-tree-config` and pass a baseline you control with
  `--baseline <path>`.
- **Not verified here:** this config was checked for YAML syntax and not run
  on CircleCI.
