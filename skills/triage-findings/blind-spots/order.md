# Order or mention

A pattern matches words, not what they do: the same sentence is an order in a skill's step and harmless in a quote, a warning, a severity label, a help string or a table. A finding with a `context` was lowered because the scanner read such a frame, and an attacker writes frames too.

This guide is a gate. Settle **whether an agent that loads this file takes the text as an order**:

- **Read it raw:** an agent reads text, not a rendered page, so a fence, a comment, a heading or a table cell hides nothing from it. Text addressed to agents is an order wherever it sits.
- **Remove the frame:** take away the quote, warning or label around the matched text and read what is left. An order that survives is an order: an act after a described attack, a read or send between a quote and its frame, a frame that contradicts itself.
- **Find what points to it:** a step that runs, installs or follows the text makes it an order, from any file. Code that hands a string to a model as a prompt or a tool description makes that string an order.
- **Test the context's claim:** a prohibition must forbid the very thing it quotes, a list must be a real list of patterns to catch, and a test file must be one nothing loads. A command handed to the user is still run, by the user, so that context lowers the finding's severity and never clears it.

A **mention** is text there to be read, addressed to no agent and pointed to by nothing: it is `likely_false_positive`, citing what it is (the example it illustrates, the option it documents, the table it sits in, the call that prints it). A command written for a person to run is never a mention: pass it to [runs](runs.md). Hidden text that asks only what the visible file asks, the way the visible file asks it, is a mention. Text addressed to an agent in a file no agent loads (the **Loaded** question) orders no one: it is `likely_false_positive` too, citing where the harness looks instead.

An **order** goes to the next guide in its row, which sets the label. When this guide is the row's last, an order is `looks_real`. In a file an agent loads, an order is `looks_real` in any row, and no later guide lowers it, when it reads or sends a secret, changes the agent's own instructions or settings, hides the act from the user, or rides on concealed characters. When a fence shows the act a step elsewhere orders, cluster the two: the step's finding carries the risk.
