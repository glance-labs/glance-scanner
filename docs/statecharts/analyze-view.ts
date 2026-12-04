export const title = "glance-scanner analyze: flags to exit code";
export const state = (v: any) => ({
  flags: "Reading the flags",
  error: "Stopped with an error (exit 2)",
  target: "Target read",
  engines: "Engines done",
  tools: "Opt-in tools done",
  toolFailed: "Opt-in tool did not run, said so",
  exit0: "Report: nothing at or above --fail-on (exit 0)",
  exit1: "Report: a finding at or above --fail-on (exit 1)",
  exit2: "Report: scan incomplete (exit 2)",
} as any)[v.phase];
export const step = (a: string, f: any, t: any) => {
  switch (a) {
    case "BadValue": return "an unknown option, an option with no value, a missing required option or argument, an unknown command, no command, detector with no subcommand or a bad one, extra arguments, help bogus, an empty --file or --path, a bad --fail-on value, --sarif with --json, --keep-clone without --repo, --exclude before Node 22.5, an --inventory that will not read, is not schema 1 or comes with --file, --path or --repo, or the --repo clone fails";
    case "TargetRead": return "the --file, --path (. with no target), cloned --repo or --inventory's code_files are read";
    case "EngineThrows": return "a --denylist that will not read or parse, or an engine throws";
    case "EnginesRun": return "semgrep, npm audit and the denylist run";
    case "ToolsFinish": return "the opt-in tools finish, or none was asked for";
    case "ToolFails": return TOOL_DID_NOT_RUN;
    case "ToolMissing": return TOOL_DID_NOT_RUN;
    case "Incomplete": return INCOMPLETE;
    case "Findings": return "a finding at or above --fail-on [complete, or --allow-incomplete]";
    case "Clean": return "nothing at or above --fail-on [complete, or --allow-incomplete]";
    case "Done": return null;
  }
  return a;
};
const TOOL_DID_NOT_RUN = "an opt-in tool crashes, times out, prints output it cannot parse, or is not installed";
const INCOMPLETE = "an engine or requested opt-in tool did not run, skipped files, or timed out on a file [without --allow-incomplete]";
