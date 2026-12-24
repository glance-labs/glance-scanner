# Jenkins

Run the scan as a pipeline stage, keep the SARIF report as a build artifact,
and show the findings with the
[Warnings plugin](https://plugins.jenkins.io/warnings-ng/).

## What you get

- A build that is unstable when the scan has findings at or above `--fail-on`,
  and failed when the scan is incomplete.
- `glance-scanner.sarif` archived on each build.
- An issues page and trend chart for the findings, by file and line.

## Prerequisites

- A Unix agent with Node 22.12 or later and npm on `PATH`.
- The Warnings plugin (`warnings-ng`), for the `recordIssues` step. Without
  it, delete that step; the rest still works.

## Jenkinsfile

```groovy
pipeline {
  agent any
  stages {
    stage('Glance scan') {
      steps {
        script {
          // Single quotes: Groovy interpolates nothing into the shell script.
          def code = sh(returnStatus: true, script: '''
            # Install outside the project, whose .npmrc and node_modules can change what npx runs.
            # A failed install exits 2, because 1 means findings, and leaves no old report to archive.
            # "|| :" keeps a failed rm from ending the script with 1.
            dir=$(mktemp -d) && trap 'rm -rf "$dir" || :' EXIT &&
              npm install --prefix "$dir" --cache "$dir/cache" --ignore-scripts glance-scanner@latest ||
              { rm -rf glance-scanner.sarif || :; exit 2; }
            code=0
            "$dir/node_modules/.bin/glance-scanner" scan . --sarif > "$dir/report.sarif" || code=$?
            # Only after the scan: removing or writing a file of that name first could hide a finding.
            rm -rf glance-scanner.sarif || exit 2
            # An empty report is a crash, such as on an old Node, even when the exit code is 1.
            [ -s "$dir/report.sarif" ] && mv -f "$dir/report.sarif" glance-scanner.sarif || exit 2
            exit "$code"
          ''')
          archiveArtifacts artifacts: 'glance-scanner.sarif', allowEmptyArchive: true
          if (code == 0 || code == 1) {
            recordIssues(
              tool: sarif(pattern: 'glance-scanner.sarif', id: 'glance-scanner', name: 'Glance scanner'),
              skipPublishingChecks: true
            )
          }
          if (code == 1) {
            unstable('glance-scanner: findings at or above --fail-on')
          } else if (code != 0) {
            error("glance-scanner: scan incomplete or failed (exit ${code})")
          }
        }
      }
    }
  }
}
```

Keep the script a single-quoted literal: do not build it from a branch name, a
pull request title or a build parameter. Run the stage before any stage that
runs project code, such as a build or a test: that code can change the
workspace and the agent. Variables from an `environment` block reach the stage,
so do not point `NODE_OPTIONS` or an `npm_config_*` variable at a file in the
project.

## Exit codes

| exit | Build | Report recorded |
| --- | --- | --- |
| 0 | success | yes |
| 1 | unstable | yes |
| 2 | failed | archived only, if the scan ran |

Exit 2 is an incomplete scan or a failed install. After an incomplete scan the
report is partial, so it is archived for reading and not recorded: against the
previous build, a partial report would count the findings in every skipped file
as fixed. To fail the build on findings,
replace `unstable(...)` with `error(...)`. To change which findings exit 1,
add `--fail-on medium` or another level to the `scan` command.

`recordIssues` can also set the status itself with
`qualityGates: [[threshold: 1, type: 'TOTAL_HIGH', criticality: 'UNSTABLE']]`.
The [step reference](https://www.jenkins.io/doc/pipeline/steps/warnings-ng/)
lists every `type` and `criticality`. The exit code already covers this, so
the stage above does not use one.

## Known limits

- **Three severities, not four:** the plugin's SARIF parser reads `error` as
  High, `warning` as Normal and `note` as Low. Critical and high findings are
  both `error`, so both show as High. This comes from the parser's source
  ([`SarifParser`](https://github.com/tomasbjerre/violations-lib/blob/master/violations-lib/src/main/java/se/bjurr/violations/lib/parsers/SarifParser.java),
  [`AbstractViolationAdapter`](https://github.com/jenkinsci/analysis-model/blob/main/src/main/java/edu/hm/hafner/analysis/parser/violations/AbstractViolationAdapter.java));
  the plugin's
  [documentation](https://github.com/jenkinsci/warnings-ng-plugin/blob/main/doc/Documentation.md)
  leaves the mapping to each parser.
- **No matched text:** the report names the rule, file and line. For the
  matched text, run `scan --evidence` on a checkout.
- **Baselined findings are not shown:** the report carries them as execution
  notifications, which the plugin's parser does not read.
- **A pull request can change the tree's own `.glance/` files:** when the
  pipeline builds branches you do not review first, add `--ignore-tree-config`
  and pass a baseline you control with `--baseline <path>`. If Jenkins takes
  the `Jenkinsfile` from the pull request, it can change this stage too.
- **`skipPublishingChecks: true`** stops the plugin from also posting the
  issues to the SCM host as a check. Remove it if you want that.
- **Not verified here:** the pipeline was not run on Jenkins. Its shell script
  was run in a local shell.
