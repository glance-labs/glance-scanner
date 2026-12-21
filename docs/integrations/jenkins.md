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

- Node 22.5 or later on the agent, on `PATH`.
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
          // Single quotes: Groovy interpolates nothing into the shell command.
          def code = sh(returnStatus: true,
            script: 'npx --yes glance-scanner@<version> scan . --sarif > glance-scanner.sarif')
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

Replace `<version>` with a released version. Keep the command a single-quoted
literal: do not build it from a branch name, a pull request title or a build
parameter.

## Exit codes

| exit | Build | Report recorded |
| --- | --- | --- |
| 0 | success | yes |
| 1 | unstable | yes |
| 2 | failed | archived only |

After exit 2 the report is partial, so it is archived for reading and not
recorded: against the previous build, a partial report would count the
findings in every skipped file as fixed. To fail the build on findings,
replace `unstable(...)` with `error(...)`. To change which findings exit 1,
add `--fail-on medium` or another level to the command.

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
  and pass a baseline you control with `--baseline <path>`.
- **`skipPublishingChecks: true`** stops the plugin from also posting the
  issues to the SCM host as a check. Remove it if you want that.
