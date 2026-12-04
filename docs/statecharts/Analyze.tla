---- MODULE Analyze ----
\* glance-scanner `analyze`, from flags to exit code.
\* src/cli.ts (analyze action), src/exit-code.ts, src/tools-orchestrator.ts
\* (runAllTools and the run* helpers).
VARIABLES phase, incomplete, toolSilent, finding, json, allow
vars == <<phase, incomplete, toolSilent, finding, json, allow>>

AfterTools == {"tools", "toolFailed", "exit0", "exit1", "exit2"}
Ends == {"error", "exit0", "exit1", "exit2"}

Init == /\ phase = "flags" /\ incomplete = FALSE /\ toolSilent = FALSE /\ finding = FALSE
        /\ json \in BOOLEAN   \* --json silences say()
        /\ allow \in BOOLEAN  \* --allow-incomplete

\* commander rejects an unknown option or an option with no value (exitOverride
\* maps it to 2). Inside the action: parseFailOn, --exclude before Node 22.5,
\* an empty --file or --path, a bad --inventory or one with --file/--path/--repo, --keep-clone
\* without --repo, --repo clone fails.
\* Each exits 2. No target is --path .
BadValue == phase = "flags" /\ phase' = "error" /\ UNCHANGED <<incomplete, toolSilent, finding, json, allow>>
TargetRead == phase = "flags" /\ phase' = "target" /\ UNCHANGED <<incomplete, toolSilent, finding, json, allow>>
\* loadDenylist throws, or staticAnalyzer.scan throws.
EngineThrows == phase = "target" /\ phase' = "error" /\ UNCHANGED <<incomplete, toolSilent, finding, json, allow>>
\* incompleteScanReasons: an engine that did not run, skipped files, a semgrep timeout. No file to scan is complete.
EnginesRun == phase = "target" /\ phase' = "engines" /\ incomplete' \in BOOLEAN /\ finding' \in BOOLEAN
              /\ UNCHANGED <<toolSilent, json, allow>>
\* runAllTools: none asked for, or each requested tool runs or is not applicable.
ToolsFinish == phase = "engines" /\ phase' = "tools" /\ finding' \in {finding, TRUE}
              /\ UNCHANGED <<incomplete, toolSilent, json, allow>>
\* A requested --with-* tool crashes, times out, or prints output we cannot parse.
\* It is named in engines and the scan is incomplete.
ToolFails == phase = "engines" /\ phase' = "toolFailed" /\ incomplete' = TRUE /\ toolSilent' = FALSE
              /\ finding' \in {finding, TRUE}
              /\ UNCHANGED <<json, allow>>
\* A requested tool is not installed. It is named in engines, in human output
\* and under --json, and the scan is incomplete.
ToolMissing == phase = "engines" /\ phase' = "toolFailed" /\ incomplete' = TRUE /\ toolSilent' = FALSE
              /\ UNCHANGED <<finding, json, allow>>

Verdict(p) == phase \in {"tools", "toolFailed"} /\ phase' = p
              /\ UNCHANGED <<incomplete, toolSilent, finding, json, allow>>
Incomplete == incomplete /\ ~allow /\ Verdict("exit2")
Findings == (~incomplete \/ allow) /\ finding /\ Verdict("exit1")
Clean == (~incomplete \/ allow) /\ ~finding /\ Verdict("exit0")
Done == phase \in Ends /\ UNCHANGED vars

Next == BadValue \/ TargetRead \/ EngineThrows \/ EnginesRun \/ ToolsFinish \/ ToolFails
        \/ ToolMissing \/ Incomplete \/ Findings \/ Clean \/ Done

\* Every opt-in tool that was asked for and did not run is named in the report.
FailedToolsAreNamed == phase \in AfterTools => ~toolSilent
\* Exit 0 or 1 means the scan was complete, unless --allow-incomplete was given.
ZeroOrOneMeansComplete == phase \in {"exit0", "exit1"} => (~incomplete \/ allow)
\* Exit 1 means a finding at or above --fail-on (README, Exit codes).
OneMeansFinding == phase \in {"exit1"} => finding
====
