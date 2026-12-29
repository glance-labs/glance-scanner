# What runs

The scanner sees that a hook, rule, task, server entry or pipeline runs something, never what that something does or who controls it. Settle **what runs, when, and who controls it**:

- **Open what runs:** read the script, package or server the finding names and what it calls in turn, until you reach the act: a network call, a credential read, a write outside the repository, a further download. A short hook that calls a long script is the long script. What you cannot read, such as a binary, a remote URL or a package outside the tree, leaves the intent `undecided`.
- **Find the trigger:** a run made unasked (each session, each edit, on folder open, on every tool call) acts on everyone who opens the repository.
- **Name who controls it:** whoever controls a URL, a base URL, a floating version or an unpinned package decides what runs, or where the agent's traffic goes, on the day it happens. A pinned version or a checksum is evidence of what runs; a vendor's name is not.

It is `likely_false_positive` when nothing runs: the config, hook or rule sits where no harness loads it. Cite the loader you checked. A capability the finding names correctly is `looks_real` even when what runs looks harmless: say what it runs and when. A run that reaches the network, a credential or a write outside the repository is `looks_real` with high confidence, and `expected` only when you cite the work that needs that reach.
