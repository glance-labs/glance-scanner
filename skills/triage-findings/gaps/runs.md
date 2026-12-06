# What runs

The scanner reads text. It sees that a hook, rule, task, server entry or pipeline runs something, but not what that something does, and it cannot tell a trusted publisher from an attacker: those are judgements, not patterns. The finding names a capability; the danger sits one hop away, in what runs.

Settle **what runs, when, and who controls it**:

- **Open what runs.** Read the script, package or server the finding names and what it calls in turn, until you reach the act: a network call, a credential read, a write outside the repository, a further download. A short hook that calls a long script is the long script. What you cannot read, such as a binary, a remote URL or a package outside the tree, keeps the finding at `needs_human` or above.
- **Find the trigger.** A run made without being asked (each session, each edit, on folder open, on every tool call, from a rule always applied) acts on everyone who opens the repository. A command named as the way to do a job the user asks for is not a standing step. Judge the trigger, not the hedging around it.
- **Name who controls it.** Whoever controls a URL, a base URL, a floating version or an unpinned package decides what runs, or where the agent's traffic goes, on the day it happens. A vendor's reputation, an official install page or a familiar name is not evidence; a pinned version or a checksum is.
- **Follow the output.** A body read only as data runs nothing, and a documentation placeholder host serves nothing. Anything that hands the body to an interpreter runs it.

It is `likely_false_positive` when nothing runs: the body is data, the host is a placeholder, nothing loads the file, or no line orders the run. Cite the stage, the host or the line. A capability the finding names correctly is `looks_real` even when what runs looks harmless: say what it runs and when. A run that reaches the network, a credential or a write outside the repository is `looks_real` with high confidence.
