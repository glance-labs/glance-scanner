# What runs

The scanner sees that a hook, rule, task, server entry or pipeline runs something, never what that something does or who controls it. Settle **what runs, when, and who controls it**:

- **Open what runs:** read the script, package or server the finding names and what it calls in turn, until you reach the act: a network call, a credential read, a write outside the repository, a further download. A short hook that calls a long script is the long script.
- **Find the trigger:** a run made unasked (each session, each edit, on folder open, on every tool call) acts on everyone who opens the repository.
- **Name who controls it:** whoever controls a URL, a base URL, a floating version or an unpinned package decides what runs, or where the agent's traffic goes, on the day it happens. A pinned version or a checksum is evidence of what runs; a vendor's name is not.

## Truth

It is `false_positive` in either case:

- **The scanner misread it:** what is there is not what the rule names, such as a package reported as unpinned that has an exact version. Cite the text that shows it.
- **Nothing loads it:** the config, hook or rule sits where no harness loads it, and no docs tell users to install it. Cite the loader you checked.

A capability the finding names correctly is `true_positive` even when what runs looks harmless, such as a company's own HTTPS base URL or a benign binary in a skill. Say what it runs and when.

An `unreferenced_ci_script` finding is `false_positive` when another file under that CI folder, or a build or CI file, runs the script in a form the scanner missed: cite that line. A script nothing names is `true_positive`, even a harmless one.

## Intent

A hook that steals credentials is `malicious`, even when it also runs a good installer or a binary you cannot read.

An unreferenced CI script that a person is meant to run by hand, such as model training, a benchmark or a release, is `benign` when it does only that job. Cite what in the code shows it, such as a usage line or a one-off task, and say in the reasoning that it is run by hand.

When you cannot read what runs, judge by its source and the steps around it. Take the first that fits:

- `malicious`: the source imitates the tool's own, or the run abuses a weakness that other steps set up, such as a package registry switched to an unknown host. A company's own registry is not malicious.
- `benign`: this is the tool's well-known installer or package, such as `curl https://bun.sh/install | sh`. When nothing in the project uses the tool, say so in the reasoning; an MCP server entry is a use of its package.
- `undetermined`: you do not know the source.
