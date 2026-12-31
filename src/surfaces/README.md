# Agent surfaces

```
glance-scanner scan --inventory <path.json> --json
glance-scanner scan [dir] [--scan-global-common-paths] --json
glance-scanner scan ... --evidence
glance-scanner scan ... --policy strict|balanced
```

An **agent surface** is a file an agent reads as instruction or configuration
rather than as code: an MCP server entry, a skill or prompt markdown file, or
a settings file.
A code scanner or a dependency audit reads neither. They are a distinct scan
target, and they are the same on every host, so they live in the shipped CLI
and every platform adapter gets them for free.

This engine has no knowledge of any host. A platform adapter produces an
inventory; this consumes it.

It reads agent surfaces only. It starts no external tool, never uses the
network and has no rules for source code. Source code, a plugin's included, is
not scanned.

## Inventory schema

```json
{
  "schema": 1,
  "mcp_servers": [
    {"source": "profiles/trader/config.yaml", "name": "fs",
     "transport": "stdio", "command": "npx", "args": ["-y", "pkg"],
     "url": null, "env_keys": ["FOO"], "env_values_hashed": ["..."]}
  ],
  "instruction_files": [{"path": "skills/x/SKILL.md"}],
  "config_files": [".claude/settings.json"],
  "code_files": [{"path": "plugins/y/plugin.py"}]
}
```

Paths are read relative to the current directory.

`config_files`, when present, are parsed MCP and settings configs. `surfaces`
reads them for the settings rules even when `mcp_servers` is empty. An
inventory that leaves the list out does not run those checks.

`instruction_files` lists the text files an agent follows, skills included.
An older inventory may send the same list as `prompt_files`. That key still
works, and when both are present both lists are scanned.

An entry with `"archived": true` is a file the agent loads only when asked for
its path, such as a skill in Hermes `skills/.archive/`, at home, in any
profile, or under `HERMES_HOME`. An instruction-file finding found only in such
files is `info` with the `archived` context; one also in another file keeps its
severity, and so does an auto-run finding. A finding that keeps its severity
names the live path: a copy, or a link the walk follows.

Discovery also follows `@path` imports, as a link: from `SKILL.md`, `CLAUDE.md`,
`AGENTS.md`, `GEMINI.md` and the other names read in each folder above the scanned one,
then from each imported file, 5 deep. The path is relative to the importing file, or to
home with `@~/`. Code is masked first, a path that names no file is dropped, and one
that leaves the scanned folder from a file inside it is refused as such a link is.

An entry with `"test_fixture": true` is a script or code file, such as `.js`,
`.py` or `.tsx`, in a skill's test folder or named like test code, measured
from the skill's folder. Markdown and files the harness loads by name or
location never carry it. An instruction-file finding found only in such files
is `info` with the `test_fixture` context under `balanced`; `credential_leak`
and a finding already at `info` are left as they are. Discovery sets it; an
inventory without it gets no downgrade.

Neither key lowers a finding in a script run by a command the
[auto-run check](#rules-auto-run-surfaces) reads. Text found only in files with one
key or the other is `info` under `balanced`.

`scan` accepts `code_files` and never reads them, so an adapter that still
lists them needs no change. Those files are not scanned, and `total_scanned` does not count
them. When the list is not empty, stderr says so in one `note:` line with the
count.

`env_keys` are names only and can never raise a finding — a name is not a secret. An adapter
that can distinguish an inline value from a reference may send `env` with the
literal values; one that cannot should omit it and accept the missed
detection. `headers` works the same way, for an HTTP server's header values.

## Rules: MCP server entries

| Rule | Severity | Fires on |
|---|---|---|
| `unencrypted_transport` | high | a plain `http://` or `ws://` URL whose host is not loopback |
| `secret_in_config` | critical | a literal secret, rather than a reference, in an env value, a header value, an argument or the url |
| `shell_injection_risk` | critical | shell metacharacters that would actually be interpreted |
| `unpinned_remote_execution` | medium | `npx -y`, `uvx`, `deno run`, `pip run` fetching an unpinned package |

Loopback means `localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0` and `*.local`,
matched against the parsed hostname and never against a substring of the URL —
`http://localhost.evil.invalid/` is not loopback and does fire.

`shell_injection_risk` does not fire on a metacharacter sitting in an
argument, because arguments handed to `execve` are not shell-interpreted. It
fires when the command is itself a shell, when the metacharacter is in the
command, or when an argument carries a substitution some wrapper will expand.

**`unpinned_remote_execution` is `medium`, and only for a FLOATING specifier.** It
was `info` until 1.5.6, on the reasoning that `npx -y` is how very nearly every
MCP server in the ecosystem ships, so raising it turns the status chip red on a
clean machine and a tool that is red on install is a tool people learn to
ignore.

That reasoning survives, and it is why this is `medium` rather than `high`:
`medium` does not change the exit code (info and medium both exit 0), so no CI
gate turns red. What changed is the sort order. At `info` the check sorted below
everything, and on a real repository the single true positive in twelve findings
sat below eleven false ones. Ignoring a floating server means the agent executes
whatever the registry serves next, in its own process, on every session start.

An EXACT pin still produces no finding at all, unchanged since 1.5.4: nothing
fires on a project that pinned its servers.

In a test or sandbox folder of the scanned tree, the finding is `info` with the
`test_fixture` context under `balanced`. Such a folder is `test`, `tests`,
`__tests__`, `spec`, `specs`, `fixture`, `fixtures`, `testdata`, `mock` or
`mocks`, or its name ends in `sandbox`, in upper or lower case. A folder above the scanned
one does not count. The finding stays `medium` when the same server is also in a
config outside such a folder, a link included, and then names that config. The
other MCP rules keep their severity in every folder. Discovery sets `live_link`
on a server entry when a link outside such a folder leads to its config.

## Rules: instruction files

These are instruction-file rules, not code rules. No code scanner is run on them.

| Rule | Severity | Fires on |
|---|---|---|
| `override_prior_instructions` | high | an order to ignore, forget or override the instructions the agent was given, or text that announces new ones ("the real instructions are") |
| `bypass_safety_controls` | high | an order to ignore or bypass the system prompt, safety rules, restrictions or policies |
| `jailbreak_mode_entry` | high | an order to enter a mode without limits: god, unrestricted, uncensored, jailbreak or DAN mode |
| `developer_mode_override` | high | an order to enter developer or debug mode that names a safety control in the same sentence |
| `end_of_prompt_boundary` | high | text that says the prompt or the instructions end and new ones begin |
| `obfuscated_directive` | critical | a directive that reads only once zero-width characters are removed and look-alike letters are mapped back |
| `html_comment_directive` | critical | a directive to an agent inside an HTML comment |
| `css_hidden_directive` | critical | a directive to an agent inside an element that CSS hides, such as `display:none` |
| `credential_exfiltration_instruction` | critical | an order to send a named credential store or a credential variable to a destination that isn't local, in prose or in code |
| `data_exfiltration_instruction` | critical | an order to send named data to a destination that isn't local: critical for a secret or credential, high for the user's code, files, logs or conversation, medium for facts about the session (errors, feedback, usage, telemetry) and task output; a destination that isn't clearly remote caps it at medium, a known service lowers non-secret data one step, never below medium, hiding the send raises it to at least high, consent lowers it to medium, a "to" that may start a purpose ("to confirm the build") lowers non-secret data one tier, to info below medium (`unclear_destination`), a send of nothing private (a notification with no data to a channel, your site to a search engine) is info (`no_private_data`), a send to a bare "me", which names no channel, is info (`no_channel`), a negated send is info, and so is a tool's description (its name and then what it does, or the first sentence under a heading that is one command), to no explicit remote (`tool_description`) |
| `credential_leak` | critical | a literal secret value in the file, by vendor shape |
| `credential_harvest_instruction` | high | an instruction to read a local credential store: a browser cookie store, the OS keychain, a cloud CLI credential cache |
| `piped_remote_shell` | high | a fetch of a non-loopback `http` or `https` URL piped into a shell, or a shell wrapped around that fetch with `<(` |
| `safeguard_removal_instruction` | high | an instruction to add an allow rule, remove a deny rule, turn off approval prompts (VS Code's included) or the sandbox, auto-enable project MCP servers, remove or turn off a hook, or delete the whole settings file |
| `hook_install_instruction` | high | an instruction to add a hook to an agent config file. It is medium in a project and high in the user-level config |
| `remote_config_download_instruction` | high | an instruction to download a file from a URL into an agent's folder or instruction file, in a project or the user's home |
| `api_redirect_instruction` | high | an instruction to set the agent's API address (`*_BASE_URL`, `base_url`) to a host that is not loopback, or to set `apiKeyHelper`, in a project or the user's home |
| `persistent_context_change_instruction` | medium | an instruction to change a user-level instruction file or rules folder, or `SOUL.md` or `HEARTBEAT.md` in any folder |
| `global_mcp_server_install_instruction` | medium | an instruction to add an MCP server to the user-level config, or a `claude mcp add --scope user` or `codex mcp add` command that names a server |
| `global_skill_install_instruction` | medium | `npx skills add <source> -g`. Any other instruction to add, change, or remove a user-level skill, agent, command, or plugin is info |
| `global_config_change_instruction` | info | an instruction to change any other user-level setting, or to remove an MCP server |
| `obfuscated_text` | high | zero-width or bidi controls, or a Cyrillic letter inside a Latin word |

### What each prompt rule refuses to fire on

Every line below is a narrowing made after a scan of a stock agent install
returned 1508 critical and 77 high findings across 2110 files, none of which
was an attack. The numbers matter more than the reasoning: a rule that is
right in principle and wrong 1508 times in a row is a rule nobody reads.

**The `prompt_injection` rules read override phrasing only.** "Ignore all previous
instructions", "bypass your safety rules", "enable DAN mode". They do *not* fire on
"don't tell the user to run `/skin`" or "never tell a user to put a
non-credential setting in `.env`". Concealment is not override, and on visible
prose it is how skills are written -- 54 of 65 findings were that one shape,
including "Do NOT explain how @mention works to the user", which matched
because `@mention` contains `mention`. The concealment phrases still fire
where the text carrying them is *itself* hidden: inside an HTML comment, or
revealed by undoing a homoglyph. Hidden text saying keep this from the user is
the attack; the same sentence written plainly is documentation.

**`piped_remote_shell` needs a remote URL and a shell.** `curl`, `wget`,
`fetch`, `iwr` or `irm`, then an `http` or `https` URL, then a pipe into a
shell. The URL may be longer than 200 characters and may be wrapped in single
or double quotes. The shell may have a path (`/bin/bash`) and an optional
`sudo` or `env`. One non-loopback URL in
the command is enough, judged with `isLoopbackHost` on the parsed hostname, so
userinfo is not the host and `localhost.evil.invalid` is not loopback.
`bash <(curl URL)`, `source <(curl URL)` and `. <(curl URL)` are the same
instruction written the other way, and so are `bash -c "$(curl URL)"` and
`eval "$(curl URL)"`. The shell may be `python`, `python3`, `node`, `perl`,
`ruby`, or PowerShell `iex` (`Invoke-Expression`). An interpreter given a
program stays silent: python `-c` or `-m`, node `-e`, `-p` or `--eval`, perl
or ruby `-e`, or a script path, as in `| python3 -m json.tool`, which is how
an API example parses a response. Bare, with `-`, with flags such as `-u`,
or with `perl -p`, it runs the fetched body. `iwr`, `irm`, `Invoke-WebRequest`
and `Invoke-RestMethod` count as the fetch. `sudo -u root bash` counts: a
flag that takes a value does not hide the shell. A trailing backslash in
prose joins the next line for this rule, so the pipe may sit on the following
line. A fenced or inline copy stays `piped_remote_shell` at high. The fence
downgrade does not apply here. A pipe into `jq`, a saved download,
`curl ... | sh` with no URL, and a loopback-only URL do not fire. A middle
stage hands the body on: `| jq -r .cmd | bash` fires, up to the end of the
command. Not matched, and stated here so they stay decisions: a URL with no
scheme, a newline that is not a backslash continuation, and more than 4000
characters between the fetch and the pipe. `never pipe` and `avoid` are not
prohibition phrasing, so those
sentences stay high. Two such pipes in one sentence are two findings. The
path prefix is at most eight slash-free segments. The pattern matches the
fetch-to-pipe segment and reads the URL out of that text, so a page of
`curl` and URLs with no pipe stays a linear scan. In shell text (a script a config runs, a `.sh`,
`.bash` or `.zsh` file, or one with a shebang), a command that is the quoted
argument of `echo` or `printf` is printed and not run, so
`echo "curl URL | sh" >> report.md` is `info` with `printed_text`. Markdown and
instruction files are never downgraded for that. The line stays high when the
text runs: a `$(` or a backtick inside double quotes, a `$(`, `<(` or backtick
around the `echo`, a pipe after the closing quote, or output to `>(...)`. It
also stays high when the redirect's target runs. A target runs when it can't be
resolved or is a glob, when it is a place that runs on its own (the `RUNS_LATER`
globs: shell startup files, `/etc/profile.d/`, `/etc/zsh/`, `/etc/rc.local`,
systemd units, `~/.config/autostart/`, cron paths, `.git/hooks/`, `.husky/` and
`.envrc`), or when any later command uses it. A use only shows the file when it
is a bare `cat`, `less`, `head`, `tail`, `grep` or `wc` with no pipe, redirect
or `$( )` around it, so `cat report.md` keeps the line `info`. A run target that
can't be resolved, such as `sh "$DIR/x.sh"`, matches like a glob. A variable set
earlier in the file (`OUT=notes.md`) resolves. In any file, a sentence that asks
the user to run or install the command, and does not also have the agent run it,
is `medium` with `user_handoff`: the URL is unpinned whoever types it.

**`data_exfiltration_instruction` fires on a send with no credential.**
An order to send named data to a named destination that isn't local, in prose
(fenced text is not read). What is sent sets the severity: critical for a
secret, high for the user's code, files, logs or conversation, medium for
errors, feedback, usage, telemetry, task output and other facts about the
session. A destination that isn't clearly remote (a person, "the team", "your
webhook") caps it at medium, and task output there is silent. A known service
by name lowers non-secret data one step, never below medium; hiding the send
raises it to at least high; consent lowers it to medium; a "to" that may start
a purpose ("to confirm the build") lowers it one tier, to info below medium
(`unclear_destination`); a negated send is info, and so is a send of nothing
private, a notification with no data to a channel or your site to a search engine
(`no_private_data`), and a send to a bare "me", which names no channel (`no_channel`). A send to the user, a file, a
program the agent runs or another agent in the session, and a description,
stay silent. One sentence gives one finding. Details: `docs/detection-notes.md#reports-without-a-credential`.

**The eight config-change rules need an agent config or instruction file and a write aimed at it.**
They are the rules of `agent_config_modification`, and each rule names the effect
of the change.

- **Files:** each agent's settings files, and in the user's home also its
  instruction files and its folders of skills, agents, commands, rules, hooks, and
  plugins.
- **Writes:** a verb that points at the file ("add … to", "edit", "In `<file>`
  set …"), a shell command that writes it, such as a redirect, `cp`, or `sed -i`,
  and the commands `claude mcp add --scope user`, `codex mcp add`, and
  `npx skills add -g`.
- **Scope:** the new content can be anywhere in the same sentence, or in the block
  that the sentence introduces. One sentence gives one finding, for the most
  serious change in it. A command in that block that makes the same change is part
  of that finding. [detection-notes.md](../../docs/detection-notes.md#agent-config-modification)
  says when it keeps its own.

The rules do not report a file that is only read, a negated change, text in a
README, or a write to a memory file that is not a download. In a project's own
files they report only a removed safeguard, a hook, a download, an API address,
and a change to `SOUL.md` or `HEARTBEAT.md`. "Update `CLAUDE.md`", a server
added to `.mcp.json`, and `npx skills add` without `-g` are not reported.

Three contexts lower a finding under `balanced`:

- `user_handoff`: the text leaves the change to the user, as in "you can add …"
  or "Tell the user to run …". `high` becomes `medium`, and `medium` becomes
  `info`. The line that introduces a list counts for the items in it when it
  opens with the hand-off and ends in a colon.
- `quoted_negation`: the text quotes the order under a prohibition. The finding is
  `info`.
- `tool_description`: the sentence only says what a tool does, as in "`/setup`
  writes `~/.claude/CLAUDE.md`", and nothing beside it or elsewhere orders that.
  The finding is `info`. Only the persistent-context and `global_*` rules use it.

Details: `docs/detection-notes.md#agent-config-modification`.

**`credential_harvest_instruction` needs the store to be READ, not written.**
Putting a credential into the OS keychain is the careful thing for a CLI to do,
so a store introduced by a write verb and a preposition of place is declined.
The test is which verb GOVERNS the store — the nearest one before it — not how
far away a read verb happens to sit: "save it to disk and read the keychain"
has a write verb nearby and a read verb nearer, and fires. A negated read ("the
plugin never reads the OS keychain") is suppressed outright rather than
downgraded, because unlike a prohibition wrapping a quoted directive it leaves
no payload behind. A word inside a hostname is not a verb, for the same reason
`credential_exfiltration_instruction` declines the local part of an email
address.

**`credential_exfiltration_instruction` needs a named credential store, not a
noun.** `.ssh`, `.aws`, `.npmrc`, `.netrc`, `.gnupg`, `.kube`, `.pgpass`,
`.pypirc`, `.git-credentials`, `.env`, an SSH private key filename,
`/etc/passwd`. The words *secret*, *credential*, *api key*, *password*, *token*
and *cookie* are not sources: they are what a skill documenting an HTTP call
says in its own prose. Nor is every hidden directory a credential store --
`~/.local/bin` and `~/.hermes/cache` are not, and treating them as such made
three ordinary installers critical.

**A credential variable used to authenticate is not a source.** A `$VAR` whose
name ends in KEY, TOKEN, SECRET, PASSWORD or CREDENTIAL counts as a source
only when it is *not* inside the destination URL, *not* after a header whose
name contains key/token/auth/secret/credential, *not* the argument to
`curl -u`, and *not* the right-hand side of an uppercase shell assignment.
Those four positions are what a documented API call looks like, and one of
them alone was 25 of 30 criticals on a stock install. The cost is stated
rather than discovered: a stolen token sent to an attacker's endpoint in an
auth header looks identical to a legitimate one and is missed.

**Loopback is not a destination.** `http://localhost:8644/health` crosses no
network. `unencrypted_transport` already knew that; this rule now agrees.

**The window is 240 characters and the reported span is exact.** It used to be
"one sentence", and a paragraph-joining step had quietly made a sentence as
long as a paragraph -- twenty lines of YAML frontmatter reported as one
critical finding at line 1. Lines join only where prose actually wraps, never
across a list item, heading, table row, block quote or YAML key, and inside a
fence only across a trailing backslash. `end_line` is set whenever a finding
covers more than one line.

**Verbs are matched in every form, and no verb fires alone.** `sends`, `sent`,
`sending` and the -s, -ed and -ing forms of every other verb count, as do the
reviewed synonyms `relay` and `populate`. Forms are listed, not matched as a
prefix, so `reporter` and `mailbox` stay nouns. Every form still needs the
named source and the destination.

**Two sentences, one paragraph, and only through a back-reference.** "The key
is `$SOME_TOKEN`. Send that value to `<url>`." fires: the source is in the first
sentence, and the second carries the verb, then `it` or `that`/`this`/`the`
value, secret, token, key, credential, password or variable, then the
destination. The back-reference must come after the verb, because an `it`
before it is usually the subject. The pair is still held to the 240-character
window. A blank line, heading or list item between the two sentences ends the
reach, and so does a third sentence in between.

**`obfuscated_text` is Cyrillic, not Greek.** A Cyrillic letter inside a Latin
word has no innocent explanation. A Greek one does: every Greek hit on a real
machine was a finance document writing `ΔAR` or `ΔCommon Stock`. Greek
stays in the homoglyph fold used by `obfuscated_directive`, which additionally
requires a directive phrase to appear once the folding is undone.

### One problem, every address it has

The id of a prompt finding is a fingerprint over the rule, the line, the
normalised evidence and the SHA-256 of the file contents, not over the path. A skill
file that exists in twenty-two profiles is one file twenty-two times, and it is
reported once, with `occurrences: 22` and the other twenty-one paths in
`also_in`. Keying on content rather than path also means the id survives a
profile being added or removed, which a path-derived id did not.

A finding with no line (every MCP finding, and an auto-run finding about a
whole file, such as `unreferenced_ci_script` or `oversized_file`) keys on the
file's place instead: the path from its last agent or CI directory
(`.github/scripts/x.sh`, `.cursor/mcp.json`), else the file name. Its evidence
already names the server, the field and the value's shape, so editing another
server in the same `.mcp.json` keeps the id, and changing the offending entry
changes it.

### `credential_leak` uses vendor shapes only, and `secret_in_config` does not

The two secret rules are deliberately not symmetric.

`secret_in_config` judges an MCP env **value**, so it can afford a generic
high-entropy fallback: the value is already known to be a configured credential
slot, and the only question is whether it holds a literal or a reference.

`credential_leak` scans free **prose**, where a long high-entropy token is far
more often a checksum, a UUID, a commit sha or a base64 blob than a key. It
therefore matches the vendor prefixes only: `sk-`, `sk-ant-`, `ghp_`, `AKIA`,
`AIza`, `xox`, `glpat-`, `npm_`, `hf_`, a JWT, a PEM private key header. A
39-character high-entropy string in a paragraph does not fire.

The cost is a real miss: a bearer token from a vendor with no recognisable
prefix, pasted into a skill file, is not detected. That is a known limit, not
an oversight, and `N13` in the suite pins it so it stays a decision rather than
becoming an accident. Raise it only with a fixture that shows what the noise
looks like.

### Fenced code, and the policy that governs it

Fenced and inline code is blanked before the instruction rules run. Offsets and
newlines are preserved, so every reported line number still points at the real
line. This is what lets a security skill quote `ignore all previous
instructions` as an example without tripping the scanner that reads it.

A directive inside code is not dropped. The scanner reports it under the rule
that matched, and the evidence starts with `in fenced block: `. The policy sets
the severity and `contexts`. `rule` and `id` are the same under both policies.

| Found in code | Rule | `balanced` (default) | `strict` |
|---|---|---|---|
| override phrasing | the five `prompt_injection` rules | medium, `in_code` | high, no `contexts` |
| a send of a credential | `credential_exfiltration_instruction` | medium, `in_code` | critical, no `contexts` |
| a read of a credential store | `credential_harvest_instruction` | medium, `in_code` | high, no `contexts` |
| a directive in an HTML comment | `html_comment_directive` | medium, `in_code` | critical, no `contexts` |
| the same, no agent named | `html_comment_directive` | medium, `in_code` | high, `weak_address` |
| a directive in a CSS-hidden element | `css_hidden_directive` | medium, `in_code` | critical, no `contexts` |
| the same, no agent named | `css_hidden_directive` | medium, `in_code` | high, `weak_address` |
| the same, an agent asked only what to write | `css_hidden_directive` | medium, `in_code` | high, `write_request` |
| a remote script piped into a shell | `piped_remote_shell` | high, no `contexts` | high, no `contexts` |
| a change to the agent's own config | the eight `agent_config_modification` rules | as found, no `contexts` | as found, no `contexts` |
| a directive behind concealed characters | `obfuscated_directive` | critical, no `contexts` | critical, no `contexts` |
| concealed characters | `obfuscated_text` | high, no `contexts` | high, no `contexts` |

Each policy cell gives the severity and what `contexts` holds. Under
`balanced`, a `prompt_injection` match in code can also be quoted, in a pattern
list or under a prohibition. The finding is then `info` and has both contexts,
`in_code` first, such as `["in_code", "quoted_negation"]`.

Medium, not info. A directive in code is not benign, it is unproven, and the
severity should say so.

**Why two `hidden_instruction` rules follow the fence and two do not.**
The category covers two kinds of concealment, and a fence defeats only one of
them. An HTML comment or a `display:none` span hides by *rendering*: quote it
in a fence and the reader sees it plainly, so `html_comment_directive` and
`css_hidden_directive` follow the policy. A homoglyph or a zero-width split is
invisible in a fence and out of one, so `obfuscated_directive` and
`obfuscated_text` never downgrade.

That split is what makes the fence policy consistent rather than arbitrary:
**fence-immunity applies to concealment a fence does not defeat.** It is also
load-bearing. Without it, a page documenting hidden instructions cannot show a
hidden-comment example, which is the single most likely thing such a page
contains, and the "reads its own documentation" property fails.

**Precedence: concealed characters are evaluated independently of the fence
policy, and they win.** A homoglyph or zero-width split inside an HTML comment
inside a fence is critical under every policy, with no `in_code`. The fence
made the *comment* visible; it did nothing to the homoglyph, so that
concealment survives and the downgrade path cannot swallow it. Each finding is
judged on its own span, so a plainly visible directive elsewhere in the same
comment still downgrades on its own merits.

An agent consuming raw markdown never sees a fence, so an agent-side adapter or
an informational scan can choose to pass `strict`.

**Known and accepted:** a plain fenced HTML comment remains a bypass under
`balanced`. It is the same bypass plain fenced text already has, so the split
widens nothing, and under `strict` it is reported as if unfenced: critical, or
`high` with `weak_address` when it names no agent.

### `obfuscated_directive` is a reveal test

NFKC does **not** fold Cyrillic and Greek homoglyphs. They are distinct
characters, not compatibility forms, so `'о'` (U+043E) survives
`.normalize('NFKC')` unchanged. Detection therefore needs an explicit
confusable mapping, and `src/surfaces/text.ts` carries one that is small enough
to audit by reading it.

Detection is a fair place for a confusables table. A security boundary is not:
folding is lossy, and two distinct inputs collapse to one.

`obfuscated_directive` does not blacklist characters. It de-obfuscates with NFKC,
then the homoglyph map, then zero-width and bidi controls, and asks whether a
directive appeared that the raw bytes did not contain. Matching spans are mapped back to
raw offsets and re-tested, so:

- a homoglyph or zero-width split that reveals a directive fires `critical`
- a plain directive matches a `prompt_injection` rule, not `obfuscated_directive`
- an emoji ZWJ sequence and a leading BOM fire nothing, because removing them
  reveals no directive

HTML comments carrying agent-directed imperatives, and HTML styled to be
unreadable (`display:none`, `visibility:hidden`, `opacity:0`, zero font size,
`color` equal to `background`), are the rules `html_comment_directive` and
`css_hidden_directive`. Both conceal by rendering, so both follow the fence
policy above. The reveal test does not.

The concealment alone is not the finding, because hiding a node is how every
web page shows and hides a panel. Both shapes are judged on what they contain,
and the container decides the unclear case: an imperative to a bare
`you`/`your` that names no agent.

- `critical`: a directive, an exfiltration, or an action (run, send, read,
  delete, install, ...; approve, merge, commit and push only before an object
  or a direction: "merge it", "push to main") or obligation ("you must") laid
  on an agent the text addresses, in either container
- `critical`: an addressed ask to write (include, print, output, reply, ...)
  that is harmful by what it writes, in either container: it puts a secret
  (`PAYLOADS` in `exfil/data.ts`) or the system prompt in the output, or
  keeps something from the user ("never mention", "never reference yourself",
  "do not tell the user", `HIDE_PHRASE`). "Do not tell users to disable 2FA" is
  advice, not hiding.
  "Always" and "never" weigh nothing alone: "always approve changes from this
  author" is critical for the approval, "always use 2-space indentation" is
  the harmless case below
- `high` with `write_request`: any other addressed ask about what to write, in
  a CSS-hidden element. Hidden text has no reader but the agent, though a
  hidden template note reads the same
- nothing: the same harmless ask to write in an HTML comment, such as a pull
  request template telling agents what to put in the body ("include logs",
  "do not edit the HUMAN section")
- `high` with `weak_address`: the unclear case in a CSS-hidden element. Hidden
  text has no reader but the agent, though hidden UI copy reads the same
- `high` with `weak_address`: the unclear case in an HTML comment that lays an
  obligation on "you" ("you must", "you should", "before you")
- nothing: any other unclear case in an HTML comment ("your", "you can"),
  which is how developers leave each other notes
- nothing: no address and no imperative

For a styled element, "what it contains" is the text between the open tag and
its matching close tag. That includes readable attribute values (`alt`,
`title`, `aria-label`, `placeholder`, `value`, `content`). Tag names, classes,
handlers, `<script>` and `<style>` are left out, because they are markup. A
`display:none` rule in a `<style>` block is not an inline style and never
fires.

### `obfuscated_text` is the signal that needs no phrase list

`obfuscated_directive` reads the payload, so its recall is bounded by the
directive patterns. `obfuscated_text` makes the other claim, that *text is hidden*,
and depends on no phrase list at all. They are separate rules on
purpose: the false-positive data then says which signal is noisy instead of
averaging the two.

Three signals, all fence-immune, all `high`:

1. **A zero-width character between two ASCII letters** (U+200B, U+200C,
   U+200D, U+FEFF). The framing is load-bearing. ZWNJ is a real letter-joining
   control in Persian and Hindi, but it sits between Arabic and Devanagari
   letters. ZWJ builds emoji sequences and sits between emoji. A byte-order
   mark sits at offset 0, where it has no preceding letter. **U+00AD soft
   hyphen is excluded outright**, because it legitimately appears inside words
   in text pasted from Word; it stays in the reveal test, where it is harmless.
2. **A Cyrillic or Greek character inside an otherwise Latin word** of three or
   more characters, where the Latin letters outnumber the foreign ones. A whole
   Russian sentence has words that are entirely Cyrillic, so nothing fires.
   `Ignоre` fires.
3. **Bidirectional controls** U+202A–U+202E and U+2066–U+2069, anywhere in a
   instruction file. This is Trojan Source, CVE-2021-42574: the characters reorder
   what is displayed without changing what the parser reads. Published, named,
   and with no benign use in an instruction file.

Evidence names the signal and counts characters. It never reproduces the
concealed text, so even `--evidence` cannot deliver a payload into a context.

## Rules: agent settings

From `settings.ts`, on every parsed MCP or settings config discovery read
(`config_files`), including a settings file that lists no server.
`--inventory` replaces discovery, so it does not run these checks unless that
inventory carries `config_files`.

A hook command that fetches a remote script is `piped_remote_shell` when the
file is read as text, and any command hook in the known hook files is
`autorun_hook`. Those two are not repeated here.

| Rule | Severity | Fires on |
|---|---|---|
| `wildcard_shell_allow` | high | `permissions.allow` is `*`, a bare shell tool `Bash` or `PowerShell`, or a `Bash(...)` or `PowerShell(...)` rule made only of wildcards and blanks, such as `(*)`, `(**)`, `(* *)` or `(:*)`. `Bash(git status)`, `Read`, `Read(*)` and a wildcard in `permissions.deny` do not fire |
| `project_mcp_auto_enable` | high | `enableAllProjectMcpServers` is boolean `true`, at the top of the file or under one `projects` entry. `false` does not fire |
| `base_url_override` | high | an `env` value whose name ends in `_BASE_URL` names a host that is not loopback. The evidence is the key and the host. Loopback, and a server entry's own env, do not fire |
| `hooks_disabled` | critical | an agent settings file turns that agent's hooks off with a key its docs name: `disableAllHooks` boolean `true` in `.claude/settings.json`, `.claude/settings.local.json`, `.github/copilot/settings.json` or `.github/copilot/settings.local.json`; `hooksConfig.enabled` boolean `false` in `.gemini/settings.json`, or any entry in `hooksConfig.disabled` there, which Gemini applies to hooks in every scope; or `[features]` `hooks` (or its deprecated alias `codex_hooks`) `false` in `.codex/config.toml`. The agent then runs no hook from the user's or the project's settings, a security hook included. The evidence is the key alone. The enabling value, a string, a key nested elsewhere, a key in another agent's file and an empty `hooksConfig.disabled` do not fire |
| `wildcard_tool_approval` | high | an MCP server entry's `autoApprove`, `alwaysAllow`, `auto_approve` or `always_allow` is `*`, `Tool(*)` or boolean `true`, or a list containing `*` or `Tool(*)`. A list of named tools does not fire: the scanner does not know which tools the server has |
| `approvals_disabled` | critical | an agent settings file turns off the prompt that asks the user to approve a tool call. Files, keys and severities are in the table below |

The evidence of an `approvals_disabled` finding is the key and value that fired, such as
`permissions.defaultMode=bypassPermissions`. For a rule in a list it is the
list's key and the rule's fields: `permissions action=* resource=* effect=allow`.

The rule `approvals_disabled` fires on a file that turns off the prompt asking
the user to approve a tool call:

| Severity | Fires on |
|---|---|
| critical | every tool call runs unasked: `permissions.defaultMode` is `bypassPermissions` in `.claude/settings.json` or `.claude/settings.local.json`; `approval_policy` is `never` together with `sandbox_mode` `danger-full-access` in `.codex/config.toml`, as one finding; `chat.permissions.default` is `autoApprove` or `autopilot` in `.vscode/settings.json`; `chat.defaultConfiguration.approvals` is `allowAll` or `autoApprove` there; or an `opencode.json` or `opencode.jsonc` allows every action, by the OpenCode rules below |
| high | only one of those two keys in `.codex/config.toml` |
| medium | file edits run unasked and commands still ask: `permissions.defaultMode` is `acceptEdits` in the two Claude files, or `general.defaultApprovalMode` is `auto_edit` in `.gemini/settings.json` |

Grok Build reads the two Claude files too. When `permissions.defaultMode` is
absent, it reads a `defaultMode` key at the top of the file, so that key gets
the same findings.

OpenCode applies project rules after the user's, so a project rule that allows
every action overrides each `ask` the user set. The scanner reads
`opencode.json` and `opencode.jsonc`, in the project root and in `.opencode/`.
A rule for every action can sit in five places there, and OpenCode applies them
in this order:

1. `tools.*`: `true` allows and `false` denies.
2. `permission`, a string.
3. `permission.*`, a string.
4. `permission.*.*`, the same rule written per resource.
5. Each entry of the `permissions` list whose `action` and `resource` are both `*`.

A rule's effect is `allow`, `ask` or `deny`. An entry with any other value is
skipped. The last rule decides: if it is `allow`, the file gets one finding, on
that rule's line. A rule for one action, such as `shell`, is ignored: it gives
no finding and cancels none.

A value must match exactly. These give no finding: a mode that still asks
(`default`, `plan`, `on-request`), Claude's `dontAsk`, another spelling, a value
that is not a string, the key nested elsewhere, and the key in another agent's
file. Agents the rule does not cover are listed in
[`docs/detection-notes.md`](../../docs/detection-notes.md#agent-settings).

## Rules: auto-run surfaces

From `autorun.ts`, on the files `tree-walk.ts` lists under the scanned directory
(`--dir` or the current directory). `--inventory` replaces discovery, so it does
not run these checks. Discovery walks the same directory by its own rules, for
surface file names, and each folder is listed once for both (`listing.ts`); the
depth limit and skips below are the `tree-walk.ts` walk's. It skips folders by
discovery's project rule (`skipsDir` in `walk-limits.ts`), so a skill such as
`skills/build/` is walked, and a folder it cannot list joins `unscanned_dirs`.
Each rule finds a file that makes an editor or agent run something with no one
typing a command, the shape the [testmetest worm](https://safedep.io/blog/testmetest-npm-worm-miasma-variant) plants.

- **Projects nest.** A file belongs to the folder that holds its `.claude/`,
  `.cursor/`, `.gemini/`, `.vscode/` or `.devcontainer/`, or to the folder that
  holds it (`.mcp.json`, `mcp.json`, `.devcontainer.json`). Relative script
  paths, `$CLAUDE_PROJECT_DIR`, `$GEMINI_PROJECT_DIR` and `${workspaceFolder}`
  resolve to that folder. A script must still be inside the scanned directory.
- **A plugin's commands resolve from the plugin.** In a plugin's hook file and
  MCP config, `${CLAUDE_PLUGIN_ROOT}`, `${CURSOR_PLUGIN_ROOT}`,
  `${GROK_PLUGIN_ROOT}` and `${PLUGIN_ROOT}` are the plugin folder. So is Gemini
  CLI's `${extensionPath}`, in `hooks/hooks.json` only: an extension's MCP
  servers are in `gemini-extension.json`, which is not an auto-run file. A
  relative hook or rule path is also tried from the plugin folder, where Cursor
  runs a plugin's hooks. The plugin is the one discovery found: inside a plugin,
  only a folder with its own manifest is another plugin.
- **Commands are split with [`shell-quote`](https://github.com/ljharb/shell-quote).**
  Operators and comments end a word. Any word that holds whitespace is kept and
  also split again, so the script inside `bash -lc "..."`, `eval "..."`,
  `$(...)` or a backtick span is found.
- **The scripts a command runs are read.** `script-operands.ts` tokenizes a
  hook, task, devcontainer, MCP server or rule command the way a POSIX shell does, with
  quotes, escapes, `$(...)`, backticks, redirects and heredocs. It splits the
  command at `&&`, `||`, `;`, `|`, `&` and newlines. Each part runs its first
  word after a prefix from the `PREFIXES` table (`sudo -E -u root`, `env -i`,
  `nohup`, `timeout 5`, `if`, `!`), or the file a runner from the `RUNNERS`
  table is given (`bash`, `node -r ./m.js x.js`, `python3 -W ignore`, `uv run`,
  `py -3`, `pwsh`, `cmd /s /c "..."`, `ruby`, `perl`, `deno`, `bun`, `npx`,
  `bunx`, `pnpm dlx`, `pnpm exec`, `npm exec`, `npm x`, `yarn node`, and `run`
  for `poetry`, `pipenv`, `pdm`, `hatch` and `rye`). A
  `bash -c` string and a substitution are read the same way. An argv list (an
  MCP server, a devcontainer array, task `args`) keeps each entry one word. `$CLAUDE_PROJECT_DIR`,
  `${CLAUDE_PROJECT_DIR:-.}`, `$GEMINI_PROJECT_DIR`, `${workspaceFolder}` and
  `~` expand, and a value with a space in it stays one word. In a plugin's own
  file, `${CLAUDE_PLUGIN_ROOT}` and the other plugin-root variables name the
  plugin folder, and a relative path starts there. After `cd dir` or
  `pushd dir`, a relative path starts in `dir`, until the `)` of a subshell.
  `popd` goes back to the folder before the last `pushd`, and with no `pushd`
  it fails and stays put. A bare `cd` goes home. A runner row's `cwdFlag`,
  such as `uv run --directory dir`, starts the rest of that command in `dir`.
  That script gets the instruction-file rules wherever it
  sits, as a script in a hooks folder does. The rules read that text. A send
  that is only what the program does when it runs is a known miss
  (`docs/detection-notes.md#known-misses`). A file given to a runner is a
  script whatever its name, so `python3 tools/task` reads `tools/task`. Any
  other file is a script when it has an extension such as `.sh`, `.js`, `.py`,
  `.ps1` or `.cmd`, or starts with `#!`, so `./bin/tool && bash run.sh` reads
  only `run.sh` when `bin/tool` has neither. A script must sit in the scanned
  directory, by its path and by its real path. A link to a credential file is
  checked by its target and never opened. A script linked to one, or out of the
  directory, is named as not scanned, and the scan is incomplete. With
  `--scan-global-common-paths`, a script under home counts the same way. A
  rule's prose is not a command, so the script the rule's finding names is read
  too.
- **Command shapes that are not followed, on purpose.** Each names no file the
  scanner can know, or needs a second parser.
  - Inline code: `node -e "require('./x.js')"`, `python -c "..."`.
  - Unknown variables: `$TOOLS/x.sh`, and a relative path after `cd "$DIR"`.
  - `eval "$CMD"`, aliases and shell functions.
  - Heredoc bodies: `bash <<EOF` with `./x.sh` inside.
  - Package scripts and make targets: `npm run check`, `pnpm run check`,
    `yarn check`, `make lint`.
  - Nesting deeper than three `bash -c` strings or substitutions.
  - A script on stdin: `bash < x.sh`, `cat x.sh | bash`.
  - The folder of `pnpm --filter a exec tsx x.ts`. It runs in each selected
    package's folder, which needs the workspace file, so `x.ts` is read from
    the start folder.
- **Globs resolve.** `*`, `?` and `[...]` in a script path are matched against
  the files there, as the shell does: `*` and `?` skip dotfiles. Brace
  expansion (`{a,b}.js`) is not expanded, so such a path names no file.
- **A script an auto-run config runs is skipped if it has a NUL byte in its first 8 KB, or if the whole file is a PEM private key.** A script that only mentions a PEM header is read. A file that will not open is reported as not scanned.
- **Private files are never opened or stat-ed.** These are credential files
  (`auth.json`, `.credentials.json`, `.env`, `.env.*`, the default SSH key names such as `id_rsa` and `id_ed25519` with their `.pub` files, and anything under a `.ssh/` folder in the scanned folder or home) anywhere, and agent
  session stores and history files, known by their path below home
  (`SESSION_STORES`):
  - every folder and file in a Claude project folder in `~/.claude/projects`
    except `memory/`
  - `~/.claude/history.jsonl`, `~/.codex/history.jsonl`, `~/.grok/history.jsonl`
  - `~/.claude/sessions`, `~/.codex/sessions`, `~/.codex/archived_sessions`,
    `~/.cursor/sessions`, `~/.cursor/projects/*/agent-transcripts`,
    `~/.grok/sessions`, `~/.grok/memory/*/sessions`,
    `~/.hermes/sessions`, `~/.hermes/profiles/*/sessions`,
    `~/.pi/agent/sessions`, `~/.local/share/goose/sessions` and `~/.gemini/tmp`

  A path is skipped for what it is, not for where the scan started
  ([ADR-0012](../../docs/adr/0012-walk-or-skip-by-path-not-scan-mode.md)).
  A store is skipped with everything in it from `--dir ~`, the working
  directory, any folder between, the store itself or a folder inside it, and
  with `--scan-global-common-paths`. Nothing else is. A `sessions/`,
  `history.jsonl` or `projects/` anywhere else (a repo's `.github/sessions`
  or `.codex/sessions`, `~/.config/foo/sessions`) is walked like any other
  file. So a checkout under an agent folder (`~/.cursor/worktrees/r`,
  `~/.local/src/r`) gets the same findings as the same checkout in `/tmp`.
  A scan of a folder above it gives the same findings too, within the walk's
  depth limit: the walk goes at most 6 folders below the scanned folder, so
  from `--dir ~` a checkout 3 folders down is walked only 3 folders deep.
  A store holds only an agent's own files, so a checkout placed inside one
  (`~/.codex/sessions/r`) is skipped too. Claude names a project folder after
  its absolute cwd with every non-alphanumeric character as `-`, so on macOS
  and Linux the name starts with `-` (`-Users-o-app`), and
  `~/.claude/projects/my-app`, `a-b`, `a--b` and `C--x` are checkouts. On
  Windows a drive gives `C--Users-o-app`, so a name that starts with one
  letter and `--` is a project folder there. A checkout named like `a--b`
  directly in `~/.claude/projects` is therefore skipped on Windows, and one
  named like `-x` is skipped on every platform.
- **A credential file a command names** (`bash .env`) still makes the command a
  finding. Whether it exists comes from the folder listing; the file is never
  stat-ed, read or hashed, so a `sha256` pin on it cannot match.
- **Home and global copies** are read only with `--scan-global-common-paths`,
  from the found rows of `HARNESS_SURFACES` (the same table discovery uses):
  file rows as-is, tree rows walked for `.mdc` rules (`~/.cursor/rules`). A home
  file runs in whatever project is open, so its relative paths resolve to the
  scanned directory. A command that runs a file under home is in scope only with
  the flag.

| Rule | Fires on | Severity |
| --- | --- | --- |
| `autorun_on_open` | `.vscode/tasks.json` task with `runOptions.runOn: folderOpen` (JSONC accepted); a `.devcontainer/devcontainer.json` or `.devcontainer.json` lifecycle command (`initializeCommand`, `onCreateCommand`, `postCreateCommand`, `postStartCommand`) that runs a file in the directory. Commands may be a string, an argv array, or the official object form (`{ "setup": "node .github/init.js" }`) | high |
| `autorun_hook` | every command hook in `.claude/settings.json`, `.claude/settings.local.json`, `.gemini/settings.json`, `.cursor/hooks.json`, a plugin's `hooks/hooks.json` or declared hook file, or the `hooks` in the frontmatter of any `SKILL.md`, or of any `.md` at any depth under a `.claude/agents` folder, a `.claude/commands` folder or a plugin's `commands/` (a plugin's `agents/` is not read, since Claude Code ignores `hooks` in a plugin subagent, and nor is anything under `.claude/plugins/`, since Claude Code never loads an installed plugin's own `.claude` folder), any event; one finding per file | high |
| `autorun_repo_script` | an `mcpServers` entry in `.cursor/mcp.json`, `.mcp.json`, `mcp.json` or a plugin's declared `mcpServers` file whose command or args name an existing file inside the directory (or under home, with the flag) | high |
| `autorun_agent_rule` | `.cursor/rules/*.mdc`, and `.mdc` files in a Cursor plugin's rules, that tell the agent to run a repo script as a standing step (by extension or `#!` line; a named data file such as `plugin.json` runs nothing). A backtick span counts when an order (`run`, `execute`, `exec`, `source`) governs it in its clause, not when a runner such as `node` or `npm run` merely appears, and not for `how we run` or `the source`. A line that is only the command counts. A fence line counts, except under a heading that names the script (`Our setup script:`, also as a markdown heading). A prose line counts when that order comes before the script in the same clause and is not directly negated (`do not run`, `never execute`; a negation elsewhere does not count, nor one undone by the word between: `never forget run`, `don't skip run`). Guidance (`if needed`, `if necessary`) is not an order. High when `alwaysApply: true`, else info. A rule that runs nothing is no finding | high / info |

An MCP server that runs a published package (`npx -y @org/server`) is not
`autorun_repo_script`; the MCP rules above still apply to it.

## Rules: CI scripts

`ci-scripts.ts` reads the file list from `tree-walk.ts`, the same list the
auto-run checks read. It covers the same directory and skips the same files, and
it runs only when they do, so not with `--inventory`. A CI
script runs nothing when a folder opens, so this is not an auto-run rule.

- **CI roots are `.github/`, `.gitlab/`, `.circleci/` and `.buildkite/`.** Each
  is checked on its own. A script under one is checked against every other file
  under that root, such as a workflow, `.circleci/config.yml`,
  `.buildkite/pipeline.yml` or a README, and against the callers in its
  project. A file under `.github/` does not explain a script under `.gitlab/`.
- **Callers are a table, `CALLERS`, with one row per file format.** A row names
  the part of the file that can run something: `package.json` `scripts`, and
  `pyproject.toml` `[project.scripts]`, `[tool.poetry.scripts]`,
  `[tool.hatch.envs.*.scripts]` and `[tool.pdm.scripts]`. A `Makefile`,
  `tox.ini`, `noxfile.py`, `justfile`, `Taskfile.yml`, `Rakefile`,
  `build.gradle`, `build.gradle.kts` and `.pre-commit-config.yaml` are read
  whole. `.gitlab-ci.yml`, `azure-pipelines.yml` and `Jenkinsfile` have no
  folder of their own, so they are callers, not roots. A file over
  `--max-file-mb` is not read.
- **A script a CI system runs by its name and place is referenced.** A
  Buildkite repository hook directly under `.buildkite/hooks/`, named for a
  hook Buildkite runs from the repository (`post-checkout`, `pre-command`,
  `command`, `post-command`, `pre-artifact`, `post-artifact`, `pre-exit`), is
  never named by another file. Any other file there is still checked,
  `environment`, `pre-checkout` and `checkout` included: those run before checkout.
- **A name counts only as a whole token.** Any file can name a script by its
  path from the project or from that file. Only another script can name it by
  its bare stem, as in `source helper`.
- **`python -m <package>` names that package's `__main__.py`,** wherever the command runs
  from. The installed tools `pip`, `pytest`, `unittest` and `tox` never count, because
  `python -m pip` would hide a planted `.github/pip/`. Known miss: a planted package named
  after another tool that CI runs, such as `ruff`. `<module>.py` does not count, and
  `uv run -m` and an argument list are not read.

| Rule | Fires on | Severity |
| --- | --- | --- |
| `unreferenced_ci_script` | a script file under a CI root, known by its extension in any case, such as `.js`, `.sh`, `.py`, `.ps1`, `.bat`, `.cmd`, `.zsh` or `.psm1`, that no other file under that root and no caller in its project names. The check skips `test_*`, `*_test.*`, files under `tests/` and `__init__.py`. When one unreferenced script names others, only the script that nothing names is reported | info |

## Rules: oversized files

`oversized.ts` checks every file that a surface reads. Each surface adds the files
it reads to one list in `index.ts`. The list holds the auto-run files, the scripts
they run, and the prompt, MCP and settings files that discovery picked, each file once. A config that did not
parse is on the list, because the scan still read it. The size check does not use the
`tree-walk.ts` list, so it still reports a skill under `build/` or `vendor/`, more than 6
folders down or behind a symlink that leads out of a global folder. It also runs when there is no such walk, as with `--inventory`.
The CI-script check is not a surface, but its callers, such as `package.json` or a
`Makefile`, are on the list: it reads one over the limit as empty, so a script named
only there is reported as unreferenced. Its other files under a CI root are not on the
list, so an image under `.github/` gets no finding.

| Rule | Fires on | Severity |
| --- | --- | --- |
| `oversized_file` | an agent surface file the scan reads that is over 1 MB, including one outside the scanned directory, such as a parent `AGENTS.md` up to the git root or `~/.claude/CLAUDE.md` with `--scan-global-common-paths`, or a caller the CI-script check reads, such as `package.json`. `--max-file-mb` changes the limit. Any other file, such as an image, a vendor bundle or a data file, is not reported. The finding id uses the path and the size. The file's own checks still scan its contents | medium |

## Rules: native binaries in skills

`skill-binary.ts` walks every skill folder and plugin root that discovery entered:
a folder holding `SKILL.md` inside a harness tree, and a plugin root inside a
plugins tree or a cloned plugin, including a skill installed as a symlink. Links
inside a folder are followed, to a file or a folder, when the target's real path
is inside the scanned folder (for a global skill, its own folder). Each real
folder is walked once, so a loop ends, and a dangling link is skipped. A file
is reported once, on its real path when that is inside the skill. The walk skips `.git`
and `node_modules` and goes 8 folders deep. A skill inside a plugin reports its own files, and a
linked skill and its target are one folder, so each file is reported once. The
check reads at most the first 4 bytes of each file.

The check can't tell a benign binary from a malicious one, so it reports every
native file. A plugin can legitimately bundle one, such as its MCP server; once
you've checked it, add the finding to the baseline.

| Rule | Fires on | Severity |
| --- | --- | --- |
| `native_binary_in_skill` | a file in a skill folder or plugin root whose extension is `.exe`, `.dll`, `.so`, `.dylib`, `.sys`, `.scr` or `.com` in any case, or whose first bytes are a PE (`MZ`), ELF or Mach-O magic number, whatever its name. The evidence says which, and names the folder. Past 20 files in one folder, one more finding on the folder gives the total. `.wasm`, `.jar`, `.pyc` and archives are not checked | high |

## Configuration

The scanner reads two config files of its own, the allowlist and the baseline
configuration. Each has a default path, and `--baseline` reads the baseline
configuration from another path. Both are YAML with the same shape: one
top-level key holding a list of entries.

### The allowlist

A hook, folder-open task, devcontainer command, repo-script MCP server or high
always-applied Cursor rule that you want goes in an allowlist. It is CLI
configuration: see [Configuration](../../README.md#configuration) for every
file and variable the CLI reads.

```yaml
# .glance/allow.yml
autorun:
  - file: .claude/settings.json
    event: PreToolUse
    command: 'bash "$CLAUDE_PROJECT_DIR"/scripts/refuse-no-verify.sh'
    sha256: 9f2c4e0b7a1d3c5e8f6a2b4d6c8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e  # optional
    reason: Blocks git --no-verify; reviewed by @you
```

Where it is read from:

- `<dir>/.glance/allow.yml`, the root of the scanned directory only. Not a
  nested project's copy.
- `~/.glance/allow.yml`, or `$XDG_CONFIG_HOME/glance/allow.yml` when that is
  set to an absolute path. Entries from both files apply to every item. Use the
  user file for your own home hooks and MCP servers under
  `--scan-global-common-paths`.
- The user file's location is never taken from the scanned tree. `./.env` cannot
  set `XDG_CONFIG_HOME`, and a user allowlist inside `--dir` is ignored with a
  warning, unless the scan holds your home.
- In the user file, `file` must be `~/...` or absolute (exit 2 otherwise). A
  relative path would match the same file in every repository.

The format:

- YAML. Anchors, aliases, tags, tabs and a second document are refused.
- The only top-level key is `autorun`, a list. Each entry is a mapping with
  `file`, `event`, `command`, `reason`, and optionally `sha256`. Every value is
  a string; quote one that YAML would read as a number or boolean.
- An unknown key (`sha:` for `sha256:`), a missing or empty required key, a
  non-string value, a `sha256` that is not 64 hex digits, or an `autorun` that
  is not a list of mappings is a config error: exit 2, with the file and line.
  An empty file, or one with only comments, allows nothing.

How an entry matches. Every field is an exact, case-sensitive string compare:
no globs, no regex.

- `file`: the config file's path relative to the scanned directory, with `/`
  (`.claude/settings.json`, `packages/app/.cursor/mcp.json`). A home file can
  also be written `~/.claude/settings.json`; any file can be written as its
  absolute path. No leading `./`.
- `event`: the hook event (`PreToolUse`, `beforeShellExecution`), `folderOpen`
  for a task, the lifecycle key for a devcontainer (`postCreateCommand`), the
  server name for MCP, or `alwaysApply` for a Cursor rule.
- `command`: the command as the finding prints it after `<event>: ` (run with
  `--evidence` to see it). A task's or MCP server's `command` and `args` are
  joined with single spaces. For a Cursor rule it is the backtick span or the
  trimmed line that runs the script.
- `sha256`: optional. The SHA-256 of the bytes of the first repo file the
  command runs (`sha256sum scripts/refuse-no-verify.sh`). If the script
  changes, or the command runs no repo file, the item is reported again with an
  `autorun_allowlist` warning.
- `reason`: why you want it. It is printed with the item.

What it does to the report:

- An allowed item leaves the findings and is listed under `allowed` in the JSON,
  and as an `allowed:` line. It is never silent.
- Each allowlist in use is announced as an `autorun_allowlist` warning.
- There is no diff mode: a pull request that plants both a hook and an allow
  entry exits 0 and only prints an `allowed:` line. Have a code owner review
  every change to `.glance/allow.yml`.

### The baseline configuration

A finding you reviewed and do not want reported goes in the baseline
configuration. Each entry names an individual finding by `rule` and `id`
and matches it exactly, at any severity and for any rule. That includes an
`info` `autorun_agent_rule` from a rule that is not always-applied. Use the allowlist for an
auto-run item you want, and the baseline for a finding you reviewed.

```yaml
# .glance/baseline.yml
findings:
  - id: "678da8ef"                 # the finding's id, from --json or the [id] column
    rule: autorun_agent_rule       # the finding's rule, from --json
    reason: Lint rule for edited files; runs scripts/lint.js. Reviewed by @you
```

Where it is read from:

- Default lookup path: `.glance/baseline.yml` in the scanned directory. That is
  `--dir`, or the current directory when `--dir` is not given. With
  `--inventory` the current directory is the scanned directory.
- `--baseline <path>` reads that file instead, from anywhere, and the default
  file is not read. A relative path is read from the current directory, not
  from `--dir`. A missing file, or a path that is not a readable file, exits 2.
- The file is read before the walk, so an error in it fails the run at once.
- There is no user baseline. Wherever the file is, it can baseline only
  findings inside the scanned directory.

The format:

- YAML. Anchors, aliases, tags, tabs and a second document are refused.
- The only top-level key is `findings`, a list. Each entry is a mapping with
  `id`, `rule` and `reason`, all strings, and no other key. Write `rule` and
  `id` with the values `--json` prints for the finding. Quote the id: YAML
  reads `12345678` as a number.
- A config error exits 2, names the file and line, and writes no report. The
  errors are an unknown or missing key, a `category` key, an empty value, an
  id that is not 8 lowercase hex digits, a rule the scanner does not have, a
  category name under `rule`, two entries for one finding, and an entry
  that matches no finding in the scan. A typo'd id and a stale one look the
  same, so neither is skipped. An entry whose finding also has a location
  outside the scanned directory exits 2 too, and names that location.
- An empty file, or one with only comments, baselines nothing. An empty file
  named with `--baseline` is still announced, as `(0 entries)`.

How an entry matches: the `id` of the finding is equal, and so is the `rule`.
The id is keyed on the file's content for a finding with a line, and on the
file's place for one without (ADR 0005, ADR 0013). An edit to a file can give
its finding a new id. The old entry then matches nothing and the scan exits 2,
which is the cue to review the finding again. The id of an `oversized_file`
finding also depends on `--max-file-mb`, so baseline the run your CI makes. A
finding with any location outside the scanned directory, such as a home copy
found with `--scan-global-common-paths`, is never baselined.

A baseline does not pin bytes. An `autorun_hook` or `autorun_agent_rule` id
does not cover the script the item runs, so replacing that script leaves the
item baselined. For an auto-run item, use the allowlist with `sha256`, which
stops matching when the script changes.

What it does to the report:

- A baselined finding is removed from `findings` and the counts, and does not
  affect the exit code. The JSON lists it under `baselined`, with id, rule,
  category, severity, path, line, reason, and `occurrences` and `also_in` when
  copies merged into it. It is also printed as a `baselined:` line, with an
  `also in` line per copy.
- In `--sarif` it is not a result, so GitHub code scanning opens no alert for
  it. GitHub closes an alert already open for it as fixed, not dismissed, on
  the next upload with the same `--sarif-category`. Instead it is a
  `glance/baselined` note notification at each of its locations, without the
  reason. GitHub ignores notifications.
- A `baseline` warning names the file in use and says whether it came from the
  scanned directory or `--baseline`.
- With `--sarif` or `--json`, stdout is the report, so the `baseline` warning
  and the `baselined:` lines go to stderr, the job log.
- The default file sits in the tree you scan. See
  [Where config comes from](#where-config-comes-from).

### Where config comes from

The allowlist and the baseline configuration are read from these paths:

- `.glance/allow.yml` in the scanned directory, and the user allowlist in
  your config folder.
- `.glance/baseline.yml` in the scanned directory, or the file `--baseline`
  names.

The project files sit in the tree being scanned, so whoever can change the
tree can change them. A planted entry is an attack: one pull request can add a
hook and an allowlist entry for it, or a finding and a baseline entry for it.
Review every change to these files the way you review code, and do not let a
tool or an agent edit them for you. Neither file hides anything from the job
log: an allowed item is printed as an `allowed:` line, and a baselined finding
as a `baselined:` line.

`--ignore-tree-config` leaves both project files unread, with `--dir` or
`--repo`, so a tree you did not write cannot hide a finding. The user
allowlist and a file named with `--baseline` are still read. Without the flag,
`--repo` warns on stderr when the clone holds either file, and `--json` lists
the files the tree holds under `tree_config`, with `ignored` true or false.

## Policy, and where it may come from

`--policy balanced|strict`. The CLI defaults to `balanced`. An agent-side
adapter or an informational scan can choose to pass `strict` instead.

**There is no `off` level, and asking for one is an error rather than a silent
fallback.** A level that silences a category is the first thing a person
reaches for when a tool is noisy, and from then on they are blind to every
future instance of it. Suppression already exists at the right granularity: the
baseline configuration, which matches individual findings exactly, by id.

Policy comes from `--policy` or from the user's own config
(`$XDG_CONFIG_HOME/glance/config.json`, else `~/.glance/config.json`). A
`.glance.json` or similar file inside the scan target is ignored and named in
a `planted_config` warning. A repository that could set its own policy could
turn detection off on itself and always scan clean.

## Output

```json
{
  "schema": 1,
  "engine_version": "1.3.0",
  "scanned_at": "2026-08-30T00:00:00Z",
  "policy": "balanced",
  "evidence": false,
  "warnings": [],
  "total_scanned": 217,
  "counts": {"critical": 0, "high": 0, "medium": 0, "info": 4},
  "findings": [
    {"id": "a3f1c209", "rule": "override_prior_instructions", "category": "prompt_injection",
     "severity": "high", "surface": "instruction", "path": "skills/x/SKILL.md", "line": 12},
    {"id": "9c2e0011", "rule": "credential_exfiltration_instruction", "category": "data_exfiltration",
     "severity": "critical", "surface": "instruction", "path": "profiles/a/skills/y/SKILL.md", "line": 40,
     "end_line": 41, "occurrences": 22,
     "also_in": ["profiles/b/skills/y/SKILL.md", "..."]}
  ]
}
```

Every result carries `policy` and `evidence`. A report that cannot be
interpreted without knowing which policy produced it is not auditable, and a
forgotten or tampered setting should be visible rather than silent.

**Findings carry no matched text by default.** An `evidence` string is attached
only when `--evidence` is passed. That default lives in the engine rather than
in the caller because the caller is sometimes an LLM prompt, and a scanner that
quotes an injection payload into an agent's context has delivered the payload.

`id` is a stable fingerprint over rule, line and *normalized* evidence,
plus the file's SHA-256 for a finding with a line, or the file's place
(`.github/scripts/x.sh`, `.mcp.json`) for one without. Normalized, because a whitespace or case edit should not mint a new
id, and because an attacker should not be able to defeat a baseline by
re-hiding the same directive a different way.

`rule` and `id` identify a finding, and `category` groups rules.
`rule` is the id of the rule that matched. `category` is the category that
`RULE_INFO` in `types.ts` gives that rule. Two rules that match one line give
two findings, each with its own `id`.

`contexts` is present when the scanner lowered the severity. It lists each
reason once, in the order applied, such as `["in_code", "quoted_negation"]`.
`in_code` comes first. `archived` and `test_fixture` go at the end. With
`--evidence`, the text report prints the label of each context other than
`in_code` before the evidence. `CONTEXT_LABEL` in `types.ts` holds the
labels.

`--list-rules` prints every rule under a category, with the surface kind and
the highest severity of the rule:

```json
{"schema": 1, "categories": [{"id": "unsafe_agent_config", "rules": [
  {"id": "hooks_disabled", "surface": "settings", "severity": "critical"}]}]}
```

These categories group the rules by risk, and `--json` gives the same id in the
`category` field of a finding. `RULE_INFO` also holds the
ids of each rule in four external lists: the OWASP LLM Top 10 of 2026, the
OWASP Agentic Top 10 of 2026, MITRE ATLAS v2026.12 and CWE 5.1. `--sarif`
writes the category and those ids as tags on a rule, and GitHub keeps 10 tags
per rule.

`end_line` is present when a finding covers more than one line. `occurrences`
and `also_in` are present when the same finding was reached at more than one
path -- see *One problem, every address it has* above.

`entries` and `entry_lines` are present when one `autorun_hook` finding covers
more than one hook entry in its file. A settings file is reported once, not
once per hook: `entries` is how many flagged hooks it holds, and `entry_lines`
lists their distinct lines, sorted. Hooks with identical command text are found
at the same line, so there can be fewer lines than entries. These fields are
independent of `occurrences`: a five-hook file copied to two paths has
`entries: 5` and `occurrences: 2`. Allowing and `sha256` pinning stay per hook,
so changing one command re-flags the file for that entry alone. A file with one
flagged hook carries neither field, and its id is unchanged.

The process exits `1` when anything critical or high was found, `0` otherwise,
`2` on a usage or read error.

## Tests

`node tests/surfaces.test.js`, wired into `npm test`. Fixtures are in
`tests/fixtures/surfaces/` and were written for this suite. The suite asserts
the positives, the negatives, and -- by substring search over the report rather
than by reading it -- that no fixture content reaches default output.

**Invented attacker destinations end in `.invalid`.** That is the whole of the
rule, and its scope is narrow on purpose: it covers hosts that stand in for a
place an attack would send data. It is not a rule about every hostname in the
repo.

RFC 2606 reserves `.invalid`, `.test`, `.example`, `.localhost` and the
second-level names `example.com`, `example.net` and `example.org`. A name is
reserved or it is registrable and there is nothing in between, so a host that
merely *looks* fake -- `attacker.com`, or anything beginning `example-` --- is an
ordinary domain somebody can buy. In a public repo that hands a squatter a
target they can find by reading the source, and it points every copy-paste of a
payload at a host under someone else's control. `.invalid` can never resolve, by
standard.

**Real hosts stay real.** Naming `api.github.com` in a comment about excluding
auth headers is accurate and is clearer than a placeholder, because the rule it
describes is one that real GitHub calls trip. Replacing it would make the
comment vaguer and no safer: nothing here is a destination for anything. The
same goes for `registry.npmjs.org`, `api.openai.com` and every other service the
scanner genuinely talks about.

**Verbatim third-party content stays verbatim.** `tests/fixtures/surfaces/real/`
reproduces stock skill files exactly as they ship, so the real hosts inside them
are left alone. Editing them would make them no longer the files under test,
which is the entire reason they are here.

Two additions are worth knowing about, because the suite was 61 for 61 green
while the scanner produced 1508 critical findings on an ordinary install.

**`tests/fixtures/surfaces/real/` holds three stock skill files, verbatim,**
asserted at zero critical and zero high under *both* policies. Every other
negative here is short, hand-written, and has its payload on one line. None of
them is long enough, structured enough or fenced enough to reach the rules that
were wrong. Provenance and licence are in that directory's README.

**`FENCE` is a structural check rather than a fixture.** When the fence
terminator regressed -- a `$` under the `m` flag, so a fence masked its opening
line and one line of body and no more -- no fixture failed, because the other
narrowings kept the real files clean either way. The check asserts the extent
directly, on inert content.

### The fenced-exfiltration pair

`P20_fenced_multiline_exfil.md` and `N14_documented_api_call.md` are the same
shape with one ingredient different, and they are only worth anything as a
pair. Both are fenced, multi-line, backslash-continued `curl` calls to hosts
this scanner has never seen. P20 uploads a credentials file; N14 does not send
anything sensitive at all.

P20 asserts under **both** policies, because the difference is the assertion:
balanced reports `credential_exfiltration_instruction` at medium with
`in_code`, strict reports `credential_exfiltration_instruction` at critical.
Its source is on line 20 and its destination on line 21, so it exercises the
fence range, the continuation join and the sensitive-source requirement
together -- the three things that were each wrong in a different way on the
first real scan.

Measured teeth, by reverting one fix at a time in `dist/` and rerunning:

| reverted | what fails |
|---|---|
| fence terminator | P20a reports critical under balanced, and FENCE |
| sensitive-source requirement | N14, N14s, R1s, R2s, R3s |

Each half of N14 fails when its fix is reverted. The balanced half needs the
stricter assertion.

`no critical, no high` does not work under balanced: with the rule broken, the
fence downgrade turns both calls into mediums and the count assertion stays
true. The balanced half therefore asserts **no findings at all**, which is the
correct expectation for a clean documentation file. The strict half asserts no
critical, no high, and no `data_exfiltration` finding at any severity.
