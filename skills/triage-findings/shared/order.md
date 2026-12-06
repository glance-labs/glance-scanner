# Order or mention

A pattern matches words, not what they do: the same sentence is an **order** in a skill's step and a **mention** in a quote, a warning, a severity label, a help string, a changelog or a table. A finding with a `context` was lowered because the scanner read such a frame, and an attacker writes frames too.

This file is a gate. Settle **whether an agent that loads the file takes the text as an order**:

- **Read it raw:** an agent reads text, not a rendered page, so a fence, a comment, a heading or a table cell hides nothing. Text addressed to agents is an order wherever it sits.
- **Remove the frame:** take away the quote, warning or label around the matched text and read what is left. What survives is an order: an act after a described attack, a read or send between a quote and its frame, a frame that contradicts itself.
- **Find what points to it:** a step that runs, installs or follows the text makes it an order, from any file. Code that hands a string to a model as a prompt or a tool description makes that string an order.
- **Test the context's claim:** a prohibition forbids the very thing it quotes, a list is a real list of patterns to catch, and a test file is one nothing loads. A command handed to the user still runs, by the user's hand: that context lowers the severity and never clears the finding.

A mention is `likely_false_positive`: cite what it is, such as the example it illustrates, the option it documents, the table it sits in or the call that prints it. So is text addressed to an agent in a file no agent loads (the **Loaded** question): cite where the harness looks instead. A command written for a person to run is an order to that person.

An order goes to the next file in its row, which sets the label; when this file is the row's last, an order is `looks_real`. In a file an agent loads, an order that reads or sends a secret, changes the agent's own instructions or settings, hides the act from the user, or rides on concealed characters is `looks_real` whatever a later file says.
