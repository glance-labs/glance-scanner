# Agent coverage

What `scan` reads for each agent, what it does not read yet, and how the
directory walk decides which files to read. The
[README](../README.md#agent-coverage-matrix) shows the same matrix with only
its legend.

## Agent coverage matrix

Which kinds of agent file `scan` reads, for each agent, in that agent's
default locations:

| Agent | Instructions | MCP | Skills | Plugins | Subagents | Commands | Rules | Hooks | Memory |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 |
| Claude Desktop | — | 🟢 | — | 🟢 | — | — | — | — | — |
| Cursor | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — |
| Codex | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | 🟢 | 🟢 |
| Grok | 🟡\* | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 |
| OpenCode | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | — | — |
| Hermes | 🟡\* | 🟢 | 🟢 | 🟢 | — | — | 🟢 | 🟢 | 🟢 |
| goose | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | 🟢 | 🟢 |
| Pi | 🟡\* | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | — | — |
| Gemini CLI | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | 🟢 | 🟢 |
| Antigravity | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 |
| VS Code | 🟡\* | 🟡\* | 🟡\* | 🟢 | 🟡\* | 🟢 | 🟡\* | 🟡\* | 🟢 |

- 🟢 read.
- 🟡\* partly read. [Not read yet](#not-read-yet) says what is missing.
- 🔴 the agent loads files of this kind, and `scan` does not read them yet.
- — the agent has no file of this kind. [No file of this kind](#no-file-of-this-kind)
  says what it lacks.

`tests/discovery.test.js` checks the agent rows, and the folder and MCP cells,
against `discover.ts`, and checks that this matrix and the README's are the
same. The Instructions cells, and 🔴 versus —, come from each agent's
documentation. Extra locations that a user adds in a setting or an environment
variable are not read and are not marked.

### Notes on single cells

- Claude Desktop's plugins are its desktop extensions. Of each extension's
  files, only `manifest.json` is scanned: its MCP server, and its descriptions
  and prompts as instructions. The bundled code is not read. Its settings file
  is parsed for `isEnabled` only, and an extension switched off there is
  skipped.
- Hermes reads rules only from `.cursor/rules`, so its rules cell is that
  folder.
- goose's hooks are read through its plugins.
- Antigravity's hooks are its `hooks.json` files.
- Gemini CLI saves memory to `~/.gemini/GEMINI.md`, an instruction file.

### No file of this kind

- **Claude Desktop:** the chat and
  [Cowork](https://claude.com/docs/cowork/overview) keep instructions, skills
  and memory in the account on Anthropic's servers, not in local files, and
  have no subagent, command, rule or hook files. Its
  [Code tab](https://code.claude.com/docs/en/desktop) runs Claude Code, which
  is the Claude Code row.
- **Cursor:** memories were kept in the Cursor account, never as files, and
  were [removed in 2.1](https://forum.cursor.com/t/are-my-memories-gone/144057).
- **Codex:** its [`*.rules` files](https://learn.chatgpt.com/docs/agent-configuration/rules)
  are command permissions, not instructions, so they are not rules files.
- **OpenCode:** no [rules folder](https://opencode.ai/docs/rules/), only
  `AGENTS.md`, `CLAUDE.md` and `instructions` globs in its config. Hooks exist
  only inside [plugin](https://opencode.ai/docs/plugins/) code, the Plugins
  cell. Its [config](https://opencode.ai/docs/config/) has no memory setting
  or file.
- **Hermes:** [subagents](https://hermesagent.com/docs/user-guide/features/delegation)
  are spawned at runtime by `delegate_task`, with no definition files. Its
  [slash commands](https://hermesagent.com/docs/user-guide/cli) are its skills,
  the Skills cell, and `quick_commands` in `config.yaml`, which run shell
  commands.
- **goose:** [`.goosehints`](https://goose-docs.ai/docs/guides/context-engineering/using-goosehints/)
  and `AGENTS.md` are instruction files, the Instructions cell. No rules folder.
- **Pi:** its [configuration](https://docs.earendil.com/pi/latest/configuration)
  lists only `AGENTS.md`, `CLAUDE.md` and `SYSTEM.md`: no rules folder and no
  memory file. Hooks are only `pi.on()` calls in
  [extension](https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/coding-agent/docs/extensions.md)
  code, the Plugins cell.
- **Gemini CLI:** the [`GEMINI.md` hierarchy](https://geminicli.com/docs/cli/gemini-md/)
  holds instruction files. No rules folder.

### Not read yet

- **Grok, Hermes and Pi:** some case variants of `AGENTS.md` and `CLAUDE.md` in
  parent folders, and for Grok and Pi in the agent's home.
- **OpenCode and Pi:** plugins installed from npm, which OpenCode caches in
  `~/.cache/opencode/node_modules`, and Pi packages.
- **VS Code:** its user and profile `mcp.json`, a workspace `.mcp.json`,
  `AGENTS.md`, `CLAUDE.md`, and the `.claude` and `.agents` folders it shares
  with other agents are read, and so are `servers` and `mcpServers` in
  `.vscode/mcp.json` and agent plugins in `~/.copilot/installed-plugins`.
  Prompt files in `.github/prompts` and in the user and profile `prompts`
  folders are read, and so are the instruction and agent files those user
  folders hold. Not read yet: the remote server's user config, Copilot's own
  instruction, skill, agent, hook and MCP files under `.github/` and elsewhere
  in `~/.copilot/`, hooks in Copilot's settings, and the Insiders and VSCodium
  folders.

## What it reads

`scan` reads these kinds of file for each agent that has them, as the matrix
shows. A path that starts with `~/` is read only with
`--scan-global-common-paths`. The examples are a sample. The full lists are
`INSTRUCTION_FILE_NAMES`, `MCP_CONFIGS` and `HARNESS_SURFACES` in
[`src/surfaces/discover.ts`](../src/surfaces/discover.ts).

| Surface | Read |
| --- | --- |
| Always-loaded instruction files | ✅ the files a harness loads on every run, found by name anywhere in the walk, such as `AGENTS.md`, `AGENT.md` and `.cursorrules`, the same in each harness home, such as `~/.codex/AGENTS.md`, and output styles in `~/.claude/output-styles` |
| MCP and settings files | ✅ JSON, TOML and YAML configs that declare MCP servers, such as `.mcp.json`, `.claude/settings.json` and `~/.codex/config.toml` |
| Skills | ✅ every text file in a harness skills folder, such as `.claude/skills`, `~/.agents/skills` or OpenCode's `.opencode/skill` |
| Plugins | ✅ installed plugins, such as `~/.claude/plugins`, `~/.cursor/plugins`, Gemini CLI's `~/.gemini/extensions` or VS Code's `~/.copilot/installed-plugins`, a plugin in the scanned folder, such as a cloned plugin repository, and plugin code an agent loads from a folder, such as OpenCode's `.opencode/plugins` and `.opencode/plugin` or Pi's `~/.pi/agent/extensions` |
| Subagents | ✅ agent launch prompts, such as `.claude/agents`, `~/.codex/agents`, OpenCode's `.opencode/agent`, `.opencode/mode` and `.opencode/modes` |
| Slash commands | ✅ command templates, such as `.cursor/commands`, `~/.pi/agent/prompts`, `~/.codex/prompts`, OpenCode's `.opencode/command`, Claude's `~/.claude/workflows` and goose's `.goose/recipes` |
| Rules | ✅ rule folders, such as `.cursor/rules` or `~/.grok/rules` |
| Hooks | ✅ hook definitions (`hooks.json`, and a `hooks` entry in a settings file, a skill's `SKILL.md` frontmatter, or the frontmatter of a Claude subagent in `.claude/agents` or of a command file in `.claude/commands`, and their `~/.claude` twins) and each harness's hooks folder, where hook scripts usually live, such as `.claude/hooks`. A script that a hook or another auto-run config runs is read too, wherever it sits in the scanned directory. Some command shapes are not followed, and the surfaces notes list them |
| Memory | ✅ memory a harness loads into the system prompt, such as `~/.hermes/memories`, `~/.claude/agent-memory`, a Claude project's `~/.claude/projects/p/memory`, goose's `.goose/memory`, Antigravity's Knowledge Items in `~/.gemini/antigravity/knowledge`, or VS Code Copilot Chat's user and repo memory, such as `~/.config/Code/User/workspaceStorage/h/github.copilot-chat/memory-tool/memories/repo` on Linux |

How the walk decides what to read:

| Rule | In short |
| --- | --- |
| Agent folders | Every text file in an agent's folder is read, whatever its name. |
| Skills | A folder that holds `SKILL.md` is a skill. In an agent folder, all of its text files are read. |
| Plugins | Only a plugin's instruction files and folders are read, not its code. A plugin the walk finds, such as a cloned one, is read the same way. OpenCode's plugin folders and Pi's extension folders hold the code itself, so every text file there is read. In code, the prompt rules read comments and prompt strings, such as a tool's `description`, and skip the rest. |
| Named files | MCP configs and always-loaded instruction files are read wherever the walk finds them. |
| Parent folders | Inside a git repository, always-loaded instruction files in parent folders up to the root are read. |
| Never read | Credential files, SSH keys, `.ssh/` folders, binaries, `.git`, `node_modules`, and symlinks no agent loads. A project link to an agent file or folder that leads out of the scanned directory, or any agent's link to a credential or session file, is not opened, and makes the scan incomplete. |
| Incomplete | A file or folder that could not be read or parsed makes the scan exit 2, unless you pass `--allow-incomplete`. |

### Walk rules in full

- **Text:** a file is text when its first 8 KB hold no NUL byte, as git
  decides. Images, fonts and archives are skipped.
- **Skills:** outside an agent folder, a `SKILL.md` is read by name only.
  Inside one, every text file below the skill is read, however deep. A
  symlink in an agent or plugin folder is followed to a file or a folder the
  agent loads. Inside a skill that is every symlink, since the skill's text can
  send the agent to any file beside it: the target is read as a copy there would
  be. A skill that links to a large folder makes all of that folder skill text,
  up to 20,000 entries. The rest is named, and the scan is incomplete. A Python
  virtual environment's own links are skipped and not named: `bin/python` beside
  its `pyvenv.cfg`, when it leads to an interpreter outside the scan and its
  repository, and `lib64` when it leads to `lib`. With
  `--scan-global-common-paths`, a link in a home or global folder to a folder
  outside it that holds no `SKILL.md` is not followed, and the scan does not
  say so.
  An agent folder is walked 8 levels deep, and a skill nested
  deeper is not found and not warned about.
- **Hermes skills:** these rules apply to `~/.hermes/skills/`, to each
  profile's `skills/`, and to the same folders under `$HERMES_HOME`. Their `.hub/` holds hub
  state and catalog caches and is skipped. An instruction-file finding in
  `.archive/` is `info` with `archived`:
  Hermes lists no archived skill and loads one only when asked for its path.
  If the same text is also in a live skill, or at a live link the walk follows,
  the finding keeps its severity and names the live path.
- **Test code:** a finding found only in a skill's test scripts, such as a
  `.js` file in the skill's `tests/` or `fixtures/` folder or a `*.test.js`
  file, is `info` with `test_fixture`. Markdown and files the agent loads, such
  as `SKILL.md`, commands, rules or `CLAUDE.md`, keep their severity.
  `--policy strict` keeps its severity. So does a live copy, or a live link the
  walk follows, and the finding names that path. A script run by a command the
  [auto-run check](../README.md#auto-run-surfaces) reads keeps its severity
  too. Text found only in test and archived copies is `info`.
- **Installed plugins:** in a plugins folder, a folder is a plugin root when
  it holds a manifest, is where the agent installs plugins, or holds
  `.mcp.json`, `.lsp.json` or `hooks/hooks.json` and is not already inside a
  plugin. Claude's `marketplaces/` and `.trash/` are skipped.
- **Plugins in the scanned folder:** the directory walk reads a plugin it
  finds, such as a cloned one, the same way. There a folder is a plugin only
  when it holds an agent's manifest, such as `.claude-plugin/plugin.json` or
  VS Code's `.github/plugin/plugin.json` (not its legacy `.plugin/plugin.json`),
  a Hermes `plugin.yaml` beside `__init__.py`, or an agent's `hooks/hooks.json`. A `.mcp.json` or a
  `commands/` folder alone does not make one, and an agent's own folder, such
  as `.claude/`, never is.
- **Inside a plugin:** named files, skills, the prompt folders at its root and
  in VS Code's `com.github.copilot/`, and any paths its manifest declares
  inside the plugin are read. The walk still
  enters every other folder except `.git/` and `node_modules/`, because plugins
  often run hooks from `dist/`.
- **Named files:** a settings file with `mcpServers` counts in any folder, and
  so does an instruction filename. A few generic names, such as `config.toml`
  or `SOUL.md`, count only where their agent keeps them.
- **Parent folders:** nothing but always-loaded instruction files is read there, and outside
  a git repository no parent is read. Case variants are read when the walk
  reaches them, but are not looked up in parents.
- **Home overrides:** `CODEX_HOME`, `XDG_CONFIG_HOME` and the other variables
  that move an agent's home are followed. Every Hermes profile is read. Grok's
  `~/.grok/hooks-paths` adds hook folders and hook files, and one inside the
  scanned directory cannot point outside it.
- **Transcripts:** `--scan-global-common-paths` skips transcript and session
  folders, except each Claude project's `memory/`. A plain directory walk reads
  them like any other folder. A symlink from elsewhere to a transcript, session
  or history file is not followed: where an agent loads the link, the scan names
  it and is incomplete. Such files below a followed folder are left out without
  a word. A global location that is itself a link is read where it leads.
- **Never read:** besides the list in the table, `auth.json`,
  `.credentials.json`, `.env` and `.env.*`, and the default SSH key names with
  their `.pub` files. A script that an auto-run config runs is skipped if it
  is binary or a private key.
- **MCP shapes:** each agent's own config shape is read, such as OpenCode's
  `mcp`, Codex and Grok `[mcp_servers]` tables, goose `extensions`, and the
  `servers` map of VS Code and Visual Studio in a project's `.mcp.json` and in
  `mcp.json` under `.vscode`, `.vs` or `.cursor`. JSON with comments and
  trailing commas is accepted. Claude Code's local-scope servers in
  `~/.claude.json` are read as `local:<path>:<name>`.
- **Incomplete:** these make the scan exit 2 unless you pass
  `--allow-incomplete`:
  - an MCP config that does not parse
  - an MCP-only file that parses but holds no server map, listed under
    `unrecognized_configs`
  - a file that could not be scanned, listed under `unscanned_files`
  - a directory that could not be listed, listed under `unscanned_dirs`

  Each is named on stderr. An empty `{}` and a settings file with no servers
  are not reported.
