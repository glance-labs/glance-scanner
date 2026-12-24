# GitLab CI/CD

Run the scan as a job and keep the SARIF report as a job artifact. On
GitLab.com, include the [component](#use-the-component). On a self-managed
instance, or to keep the whole job in your own file,
[copy the job](#copy-the-job).

On the Ultimate tier, GitLab 19.2 or later can also ingest the report as
vulnerabilities, through
[`artifacts:reports:sarif`](https://docs.gitlab.com/ci/yaml/artifacts_reports/).
The findings then show in the pipeline Security tab, the vulnerability report
and the merge request security widget. Setting this up takes the Maintainer or
Owner role ([SARIF reports](https://docs.gitlab.com/user/application_security/detect/sarif/)).

## Use the component

Add this to `.gitlab-ci.yml`:

```yaml
include:
  - component: gitlab.com/glance-labs/glance-scanner-component/scan@~latest
```

It adds a `glance-scan` job that prints the report, keeps
`glance-scanner.sarif` as an artifact, and fails on a high or critical finding
or an incomplete scan. The inputs are on its
[CI/CD Catalog page](https://gitlab.com/explore/catalog/glance-labs/glance-scanner-component).
Its [README](https://github.com/glance-labs/glance-scanner-component#readme)
covers merge request pipelines, ingestion on Ultimate, version pinning and
exit codes.

## Copy the job

A pipeline can only include components from its own GitLab instance. On a
self-managed instance, copy this job. On Premium or Ultimate you can
[mirror the component](https://docs.gitlab.com/ci/components/#use-a-gitlabcom-component-on-gitlab-self-managed)
instead. The job needs a runner that can pull `node:22`, or another image with
Node 22.12 or later, npm and a shell.

```yaml
glance-scan:
  image: node:22
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  # A before_script, cache or global variable from the pipeline could run project code here.
  # Submodule settings stay, because empty submodules go unscanned.
  inherit:
    default: [interruptible, retry, tags]
    variables:
      - GIT_SUBMODULE_STRATEGY
      - GIT_SUBMODULE_DEPTH
      - GIT_SUBMODULE_PATHS
      - GIT_SUBMODULE_UPDATE_FLAGS
      - GIT_SUBMODULE_FORCE_HTTPS
  # Start at once, without the artifacts of earlier jobs.
  needs: []
  script:
    - |
      # Install outside the project, whose .npmrc and node_modules can change what npx runs.
      # A failed install exits 2, because 1 means findings.
      dir=$(mktemp -d) || exit 2
      npm install --prefix "$dir" --cache "$dir/cache" --ignore-scripts glance-scanner@latest || exit 2
      code=0
      "$dir/node_modules/.bin/glance-scanner" scan . --sarif > "$dir/report.sarif" || code=$?
      # Only after the scan: removing or writing a file of that name first could hide a finding.
      rm -rf glance-scanner.sarif || exit 2
      mv -f "$dir/report.sarif" glance-scanner.sarif || exit 2
      exit "$code"
  allow_failure:
    exit_codes: 1
  artifacts:
    when: always
    paths:
      - glance-scanner.sarif
    expire_in: 1 week
```

`artifacts:when: always` keeps the report when the job fails; the default
uploads on success only. Keywords are from the
[CI/CD YAML reference](https://docs.gitlab.com/ci/yaml/). The job ignores the
pipeline's global `variables:` except the submodule ones, so set an npm registry
or proxy on the job or in the project's CI/CD settings.

### Ultimate: ingest the findings

GitLab ingests a SARIF report only when its job succeeds. `allow_failure` does
not change that: the job is still recorded as failed. So in the job above:

1. Delete `allow_failure`.
2. Replace the last script line, `exit "$code"`, with
   `[ "$code" -eq 1 ] || exit "$code"`, so findings pass and an incomplete
   scan still fails.
3. Add the report to `artifacts`:

   ```yaml
       reports:
         sarif: glance-scanner.sarif
   ```

### Exit codes

| exit | Copied job | Copied job, Ultimate variant |
| --- | --- | --- |
| 0 | passed | passed, report ingested |
| 1 | failed with a warning; the pipeline passes | passed, report ingested |
| 2 | failed; the pipeline fails | failed, report not ingested |

To fail the pipeline on findings in the copied job, delete `allow_failure`.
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
- **A merge request can hide its own finding:** it can change the project's
  `.glance/` files. When the pipeline builds branches you do not review first,
  set the component's `ignore-tree-config: true`, or add `--ignore-tree-config`
  to the copied job. The copied job can also take a baseline you control, with
  `--baseline <path>`.
- **No SARIF import below Ultimate,** and no conversion recipe here.
- **What was run on GitLab:** the component, in its own project's pipelines on
  GitLab.com, with a clean scan, findings, an incomplete scan,
  `ignore-tree-config` and `import-findings`, up to the report upload.
- **Not verified:** including the component from another project, and findings
  showing in GitLab's security pages, which needs Ultimate. The copied job was
  not run on a GitLab instance; its script was run in a local shell. GitLab's
  page lists security policies among the places findings appear; blocking a
  merge request that way is not covered.
