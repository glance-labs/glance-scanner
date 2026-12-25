# Baseline configuration mechanics

The scanner never writes a baseline. Run it once and read the findings. If,
after you investigate one, you decide it should not be reported, add an entry
for it to the baseline file by hand.

Without a baseline, an `info` finding is still a SARIF result, and so is an
accepted finding of any other severity. Each one stays an open alert in GitHub
code scanning and in any SIEM fed from it.

## Where the file is

- By default, `surfaces` reads `.glance/baseline.yml` in the scanned
  directory: `--dir`, or the current directory when `--dir` is not given. With
  `--inventory` there is no walk, and the current directory is the scanned
  directory.
- `--baseline <path>` reads that file instead, wherever it is. A relative path
  is read from the current directory, not from `--dir`. The default file is
  then not read. A missing file, or an empty value, exits 2.
- The file is read before the walk, so an error in it fails the run before any
  scanning.
- Either way the file must have the structure below, and entries match only
  findings inside the scanned directory. The file's own location does not
  widen that.

## The file

A mapping with one key, `findings`: a list of entries with `id`, `rule` and
`reason`, all strings, and no other key. `category` is not a key, and the
scanner refuses an entry that has it or that gives a category name under
`rule`. Write `rule` and `id` with the values `--json` prints for the finding.
The file is read with `js-yaml`, as `.glance/allow.yml` is (ADR 0002), and
anchors, aliases, tags and a second document are refused. `rule` and `id` are
the identity ADR 0013 makes public. `reason` says why the finding was accepted.

## Decisions

- **One finding per entry.** Never a rule, a category, a path or a glob. That
  keeps the "no `off` policy" rule: a new instance of a rule still alerts.
- **Separate from the allowlist.** `.glance/allow.yml` says an auto-run item is
  ours, matches what it runs, and keeps it visible. The baseline says we
  reviewed this exact finding, and covers every rule and severity.
- **Every entry must match.** A shape error, an unknown rule, a repeat, or
  an entry that matches no finding in the scan exits 2 and writes no report. A
  typo'd id cannot be told from a stale one, and neither may miss in silence.
- **Visible, not a result.** A baselined finding is removed from `findings` and
  the counts, and does not affect the exit code. It is listed under `baselined`
  and as a `baselined:` line, at every location an identical copy has. The
  `baselined:` lines and the `baseline` warning, which names the file and where
  it came from, go to stderr in `--sarif` and `--json` runs, so the CI log has
  them. In SARIF it is a `glance/baselined` note notification per location.
  GitHub makes an alert from each `result` and ignores notifications and the
  SARIF `suppressions` property, so a result marked suppressed would still be
  an alert. Leaving the result out also closes an alert opened by an earlier
  upload with the same `--sarif-category`, as fixed rather than dismissed.
- **Only the scanned directory.** A finding with a location outside the
  scanned directory is never baselined. An entry for one that is also in the
  directory exits 2, saying it matched and naming the outside location.
- **Ids, not bytes.** The baseline does not pin the script an auto-run item
  runs. The allowlist's `sha256` does, so auto-run items belong there.

## Consequences

- The default file sits in the tree being scanned, like `.glance/allow.yml`.
  Whoever can change the tree can change it, and a planted entry is an attack:
  one pull request can add a finding and its entry together. The user reviews
  every change to the file and does not let a tool edit it. The `baselined:`
  line keeps a planted entry visible. A file passed with `--baseline` can live
  outside the tree.
- An edit that changes a finding's id makes its entry stale, and the scan exits
  2 until someone reviews the finding again.
- A finding has the same `rule` and `id` under `balanced` and `strict`, so one
  baseline fits both policies.
- `--max-file-mb` decides which files the scanner reads, and the evidence of
  an `oversized_file` finding names the limit, so a baseline fits one value of
  it.
