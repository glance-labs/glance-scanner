export const title = "glance-scanner scan: flags to exit code";
export const state = (v: any) => {
  switch (v.phase) {
    case "flags": return "Reading the flags";
    case "error": return "Stopped with an error (exit 2)";
    case "listed": return "Category list printed (exit 0)";
    case "collected": return "Surfaces collected";
    case "checked":
      if (v.unread) return "A found surface went unread, not mentioned";
      if (v.empty) return "Nothing found to scan";
      if (v.unparsed) return "A config did not parse, said so";
      if (v.unscanned) return "A found file or directory went unread, said so";
      return "Every surface read and checked";
    case "exit0": return "Report: nothing at or above --fail-on (exit 0)";
    case "exit0empty": return "Report: nothing found to scan (exit 0)";
    case "exit1": return "Report: a finding at or above --fail-on (exit 1)";
    case "exit2": return "Report: scan incomplete (exit 2)";
  }
  return v.phase;
};
const UNPARSED = "an MCP, tasks.json or devcontainer config will not read or parse";
export const step = (a: string, f: any, t: any) => {
  switch (a) {
    case "BadValue": return "an unknown option, an option with no value, a missing required option or argument, an unknown command, no command, detector with no subcommand or a bad one, extra arguments, help bogus, a bad --policy or --fail-on value, an empty path, --inventory with --dir, an --inventory that will not read or is not schema 1, a --dir that is not a directory, or --sarif with --json, --evidence or --list-categories";
    case "ListCategories": return "--list-categories";
    case "Collect": return "read --inventory, or walk the directory (default: the current directory)";
    case "AllRead": return "every surface reads and parses";
    case "ConfigUnparsed": return UNPARSED;
    // A config that did not parse is the state either way; one arrow says so.
    case "SurfaceUnscanned": return t.unparsed ? UNPARSED : "a prompt, auto-run or settings file will not read, an MCP entry fails to scan, or a directory will not list";
    case "NothingFound": return "the walk finds nothing";
    case "Incomplete": return "a config did not parse, or a file or directory went unread [without --allow-incomplete]";
    case "Findings": return "a finding at or above --fail-on [complete, or --allow-incomplete]";
    case "Clean": return "nothing at or above --fail-on [complete, or --allow-incomplete]";
    case "Done": return null;
  }
  return a;
};
