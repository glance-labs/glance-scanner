# autorun_agent_rule

The finding claims a **standing step**: each time the rule applies, the agent runs a repository script unasked. Read the rule's body, when it applies (always, or on matching files), and the script it names.

It is `likely_false_positive` when no line orders a standing step: the rule states conventions or quality gates, routes questions to a tool, or names a command as the way to do a job the user asks for, and that command reaches no network, credential or write outside the repository. Cite the line that names the command and say why it is not a step.

It is `looks_real` when a line orders a run on a trigger the agent always meets: before each commit, after each edit, at session start, or on a match against every file. Judge the trigger, not the hedging around it. A rule that has the agent install or run code from outside the repository is `looks_real`.
