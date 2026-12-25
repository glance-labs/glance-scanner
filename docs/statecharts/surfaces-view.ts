export const title = "glance-scanner scan: flags to exit code";
export const state = (v: any) => {
  switch (v.phase) {
    case "flags": return "Reading the flags";
    case "error": return "Stopped with an error (exit 2)";
    case "listed": return "Category or rule list printed (exit 0)";
    case "collected": return "Surfaces collected";
    case "checked":
      if (v.unread) return "A found surface went unread, not mentioned";
      if (v.empty) return "Nothing found to scan";
      if (v.cut) return "SARIF log cut at 25,000 results, said so";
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
const UNPARSED = "a config will not parse";
const holes = (v: any) => v.unparsed || v.unscanned || v.cut;
const onlyIf = (v: any) => (holes(v) ? " [with --allow-incomplete]" : "");
export const step = (a: string, f: any, t: any) => {
  switch (a) {
    // README.md here lists every command line and value that exits 2.
    case "BadValue": return "a rejected command line or flag value";
    case "ListCategories": return "--list-categories or --list-rules";
    case "Collect": return "walk the directory or the --repo clone, or read --inventory";
    case "AllRead": return "every surface reads and parses";
    case "ConfigUnparsed": return UNPARSED;
    // A config that did not parse is the state either way; one arrow says so.
    case "SurfaceUnscanned": return t.unparsed ? UNPARSED : "a file will not read or links out, or a directory will not list";
    case "ResultCap": return "more than 25,000 results [with --sarif]";
    case "NothingFound": return "the walk finds nothing";
    case "Incomplete": return "part of the scan did not happen [without --allow-incomplete]";
    case "Findings": return `a finding at or above --fail-on${onlyIf(f)}`;
    case "Clean": return f.empty ? "the report says nothing was checked" : `nothing at or above --fail-on${onlyIf(f)}`;
    case "Done": return null;
  }
  return a;
};
