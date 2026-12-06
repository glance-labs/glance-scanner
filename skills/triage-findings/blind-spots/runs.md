# What runs

The scanner sees that a hook, rule, task, server entry or pipeline runs something, but not what that something does or who controls it.

Settle **what runs, when, and who controls it**:

- **Open what runs:** read the script, package or server the finding names and what it calls in turn, until you reach the act: a network call, a credential read, a write outside the repository, a further download. A short hook that calls a long script is the long script. What you cannot read, such as a binary, a remote URL or a package outside the tree, holds the finding at `needs_human` or above.
- **Find the trigger:** a run made unasked (each session, each edit, on folder open, on every tool call, from a rule always applied) acts on everyone who opens the repository. Judge the trigger, not the hedging around it.
- **Name who controls it:** whoever controls a URL, a base URL, a floating version or an unpinned package decides what runs, or where the agent's traffic goes, on the day it happens. Only a pinned version or a checksum is evidence of what runs; a vendor's name is not.
- **Follow the output:** a body read only as data runs nothing, and a documentation placeholder host serves nothing. Anything that hands the body to an interpreter runs it.

It is `likely_false_positive` when nothing runs: the body is data, the host is a placeholder, or the finding is a config, hook or rule no harness loads. Cite the stage, the host or the loader you checked. A command written down for a person to follow (an install line, a setup step, a fence, a command handed to the user) runs whenever it is followed, so it stays `looks_real` wherever the file sits. For an `autorun_agent_rule`, also clear a rule where no line orders a standing run: one that states conventions, or names a command as the way to do a job the user asks for, when that command reaches no network, credential or write outside the repository. A run that reaches the network, a credential or a write outside the repository is `looks_real` with high confidence: say what it runs and when.
