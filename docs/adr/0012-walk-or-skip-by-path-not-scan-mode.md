# Walk or skip a path by what it is, not by how the scan reached it

This was decided on 12 Nov 2026.

Whether the scanner walks or skips a path depends on that path's
classification, not on which scan mode reached it. The same path gets
the same treatment under `--scan-global-common-paths` and under `--dir`
or the current directory.

Nothing the global scan walks may go unwalked when that path sits inside
the scanned project. Anything classified as needing a skip is skipped in
both modes.

A scan started with `--scan-global-common-paths` and a scan of a project
with `--dir` must not disagree about the same path. If they do, the user
cannot tell whether a finding is missing because the path was skipped or
because nothing was found.

Classification lives in one place, and both scan modes use it. A new
skip class or a new walk target is added for both modes at the same
time. Tests assert that each class is treated the same way in both
modes, so a class added in only one mode fails the build.
