---- MODULE Surfaces ----
\* glance-scanner `surfaces`, from flags to exit code.
\* src/cli.ts (surfaces action), src/surfaces/discover.ts, src/surfaces/index.ts.
VARIABLES phase, unread, unscanned, unparsed, empty, finding, allow, cut
vars == <<phase, unread, unscanned, unparsed, empty, finding, allow, cut>>

Scanned == {"checked", "exit0", "exit0empty", "exit1", "exit2"}
Ends == {"error", "listed", "exit0", "exit0empty", "exit1", "exit2"}

Init == /\ phase = "flags"
        /\ unread = FALSE /\ unscanned = FALSE /\ unparsed = FALSE /\ empty = FALSE
        /\ finding = FALSE /\ cut = FALSE
        /\ allow \in BOOLEAN   \* --allow-incomplete

\* commander rejects an unknown option or an option with no value (exitOverride
\* maps it to 2). Inside the action's try: parseFailOn, resolvePolicy, empty --dir/--inventory,
\* --inventory with --dir, unreadable or non-JSON inventory, schema != 1,
\* --dir not a directory, --repo with --dir or --inventory, a clone that fails,
\* a bad baseline or --sarif-category. The catch exits 2.
BadValue == phase = "flags" /\ phase' = "error"
            /\ UNCHANGED <<unread, unscanned, unparsed, empty, finding, allow, cut>>
ListCategories == phase = "flags" /\ phase' = "listed"
            /\ UNCHANGED <<unread, unscanned, unparsed, empty, finding, allow, cut>>
\* --inventory read, or discoverSurfaces walks the --repo clone or --dir
\* (default cwd) plus globals.
Collect == phase = "flags" /\ phase' = "collected"
            /\ UNCHANGED <<unread, unscanned, unparsed, empty, finding, allow, cut>>

\* Scan outcomes. unparsed: parseMcpConfig unparsed, or a tasks.json /
\* devcontainer file that is not JSONC -> unparsed_configs; or parseMcpConfig
\* unrecognized -> unrecognized_configs.
\* unscanned: readFileSync catch on a prompt, auto-run or settings
\* file (a file that will not open in a harness tree is listed,
\* not taken for binary), or a scanMcpServer catch -> unscanned_files, each
\* named on stderr as it fails.
\* That file is out of total_scanned, but it was found, so the run is not empty.
\* So is a file discovery does not open because it links out of the scanned
\* folder or to a credential file (discovery unscanned_files).
\* A walk() readdirSync catch -> unscanned_dirs, named on stderr, is the same.
\* unread: a surface found and never named. No action sets it; the
\* variable stays so the rule below still states it. code_files are never read.
AllRead == phase = "collected" /\ phase' = "checked"
           /\ finding' \in BOOLEAN /\ UNCHANGED <<unread, unscanned, unparsed, empty, allow, cut>>
ConfigUnparsed == phase = "collected" /\ phase' = "checked" /\ unparsed' = TRUE
           /\ finding' \in BOOLEAN /\ UNCHANGED <<unread, unscanned, empty, allow, cut>>
SurfaceUnscanned == phase = "collected" /\ phase' = "checked" /\ unscanned' = TRUE
           /\ unparsed' \in BOOLEAN /\ finding' \in BOOLEAN /\ UNCHANGED <<unread, empty, allow, cut>>
\* writeSarif: more results than GitHub's 25,000 cap, so the log is cut. Only
\* a scan with findings can reach the cap; the other holes may come with it.
ResultCap == phase = "collected" /\ phase' = "checked" /\ cut' = TRUE /\ finding' = TRUE
           /\ unparsed' \in BOOLEAN /\ unscanned' \in BOOLEAN /\ UNCHANGED <<unread, empty, allow>>
\* Walk found nothing (total_scanned = 0) and listed every directory.
NothingFound == phase = "collected" /\ phase' = "checked" /\ empty' = TRUE
           /\ UNCHANGED <<unread, unscanned, unparsed, finding, allow, cut>>

\* What exitCodeFor counts as incomplete (`incomplete || cut`): said on stderr,
\* and in the report.
Holes == unparsed \/ unscanned \/ cut

\* exitCodeFor: incomplete wins unless --allow-incomplete.
Incomplete == phase = "checked" /\ Holes /\ ~allow /\ phase' = "exit2"
           /\ UNCHANGED <<unread, unscanned, unparsed, empty, finding, allow, cut>>
Findings == phase = "checked" /\ (~Holes \/ allow) /\ finding /\ phase' = "exit1"
           /\ UNCHANGED <<unread, unscanned, unparsed, empty, finding, allow, cut>>
Clean == phase = "checked" /\ (~Holes \/ allow) /\ ~finding
           /\ phase' = (IF empty THEN "exit0empty" ELSE "exit0")
           /\ UNCHANGED <<unread, unscanned, unparsed, empty, finding, allow, cut>>
Done == phase \in Ends /\ UNCHANGED vars

Next == BadValue \/ ListCategories \/ Collect \/ AllRead \/ ConfigUnparsed
        \/ SurfaceUnscanned \/ ResultCap \/ NothingFound \/ Incomplete \/ Findings \/ Clean \/ Done

\* The reader's rules.
\* Every surface the scan found and did not read is named in the report.
UnreadSurfacesAreNamed == phase \in Scanned => ~unread
\* Exit 0 or 1 means the scan was complete, unless --allow-incomplete was given.
ZeroOrOneMeansComplete == phase \in {"exit0", "exit0empty", "exit1"} => (~Holes \/ allow)
\* Exit 1 means a finding at or above --fail-on (README, Exit codes).
OneMeansFinding == phase \in {"exit1"} => finding
====
