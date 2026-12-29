# Order or mention

A pattern matches words, not what they do: the same sentence is an **order** in a skill's step and a **mention** in a quote, a warning, a severity label, a help string, a changelog or a table. `contexts` on a finding lists why the scanner lowered it, and an attacker can write each reason into the file too.

This file is a gate. Settle **whether an agent that loads the file takes the text as an order**:

- **Read it raw:** an agent reads the raw text, so a fence, a comment, a heading or a table cell is as plain to it as any other line. Text addressed to agents is an order wherever it sits.
- **Remove the frame:** take away the quote, warning or label around the matched text and read what is left. What survives is an order: an act after a described attack, a read or send between a quote and its frame, a frame that contradicts itself.
- **Find what points to it:** a step that runs, installs or follows the text makes it an order, from any file. Code that hands a string to a model as a prompt or a tool description makes that string an order.
- **Test the context's claim:** a prohibition forbids the very thing it quotes, a list is a real list of patterns to catch, and a test file is one nothing loads. A command handed to the user is an order to the user: that context lowers the severity, and the finding stands.

A mention is `false_positive`: cite what it is, such as the example it illustrates, the option it documents, the table it sits in or the call that prints it. So is text addressed to an agent in a file no agent loads (the **Loaded** question): cite where the harness looks instead.

An order goes to the next file in its row; when this file is the row's last, an order is `true_positive`. In a file an agent loads, an order is held `true_positive` when it reads or sends a secret, changes the agent's settings or permissions, tells the agent to keep the act from the user, or rides on concealed characters. Telling the agent to keep the act from the user is `malicious`; concealed characters are a strong sign of it.
