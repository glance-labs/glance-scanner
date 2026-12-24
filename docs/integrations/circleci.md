# CircleCI

Run the scan as a job and keep the SARIF report as a job artifact.

**CircleCI has no documented way to show SARIF findings.** Its test results
view reads JUnit XML only
([Collect test data](https://circleci.com/docs/guides/test/collect-test-data/)).
The report is a file to download, or to send on to a platform that imports
it, such as [SonarQube](sonarqube.md).

## What you get

- A job that fails when the scan has findings at or above `--fail-on`, or is
  incomplete.
- `glance-scanner.sarif` on the job's Artifacts tab
  ([Store build artifacts](https://circleci.com/docs/guides/optimize/artifacts/)).

## Prerequisites

- An executor with Node 22.12 or later. The config uses `cimg/node`, whose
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
          command: |
            # Work outside the project, whose .npmrc, node_modules and symlinks can change what
            # npx runs and where the report goes. A failed install exits 2, because 1 means findings.
            dir=/tmp/glance-scan
            rm -rf "$dir" && mkdir "$dir" || exit 2
            npm install --prefix "$dir" --cache "$dir/cache" --ignore-scripts glance-scanner@latest || exit 2
            code=0
            "$dir/node_modules/.bin/glance-scanner" scan . --sarif > "$dir/glance-scanner.sarif" || code=$?
            # An empty report is a crash, such as on an old Node, even when the exit code is 1.
            [ -s "$dir/glance-scanner.sarif" ] || exit 2
            exit "$code"
      - store_artifacts:
          path: /tmp/glance-scan/glance-scanner.sarif
          destination: glance-scanner.sarif

workflows:
  scan:
    jobs:
      - glance-scan
```

The report stays outside the project, so the stored file is never one that the
project committed. The script deletes the directory first, so on an executor
that keeps `/tmp` between jobs, an earlier job's report is not stored as this
one's. The config uses a fresh container. If jobs share one `/tmp` at the same
time or as different users, give each its own path.

`store_artifacts` always runs, even after a failed step, so the report is kept
when the scan step fails, and the job still ends with the scan's result
([configuration reference](https://circleci.com/docs/reference/configuration-reference/)).

## Exit codes

| exit | Job | Report stored |
| --- | --- | --- |
| 0 | success | yes |
| 1 | failed | yes |
| 2 | failed | yes, partial; none if the install failed |

CircleCI has no status between success and failed, so findings either fail
the job or they do not. To pass on findings and fail only on an incomplete
scan or a failed install, replace the last line of the `command`,
`exit "$code"`:

```yaml
            # 1 = findings: pass. 2 = incomplete scan: fail.
            [ "$code" -le 1 ] || exit "$code"
```

## Known limits

- **Exit 1 and exit 2 look the same in the UI:** both are a failed job. Read
  the step log to tell findings from an incomplete scan or a failed install.
- **Artifacts expire:** 30 days is the default and the longest storage period
  CircleCI allows.
- **A pull request can change the tree's own `.glance/` files:** when the
  pipeline builds branches you do not review first, such as forked pull
  requests, add `--ignore-tree-config` and pass a baseline you control with
  `--baseline <path>`. The config file is in the project too, so a pull request
  can also change this job.
- **Variables reach the job:** do not point `NODE_OPTIONS` or an `npm_config_*`
  variable at a file in the project, whether in `environment`, a context or the
  project settings. Keep steps that run project code out of this job: they can
  set variables for later steps through
  [`BASH_ENV`](https://circleci.com/docs/guides/security/env-vars/).
- **Not verified here:** this config was not run on CircleCI. It was checked for
  YAML syntax, and its script was run in a local shell.
