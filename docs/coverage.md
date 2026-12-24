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

`tests/discovery.test.js` checks the folder and MCP cells against the code. The
Instructions cells, and 🔴 versus —, come from each agent's documentation.
`scan` does not read extra locations that a user adds in a setting.

### Notes on single cells

- **Claude Desktop plugins** are its desktop extensions. `scan` reads each
  one's `manifest.json`, not its bundled code, and skips an extension that is
  switched off.
- **Hermes rules** come only from `.cursor/rules`.
- **goose hooks** come from its plugins.
- **Gemini CLI memory** is `~/.gemini/GEMINI.md`, an instruction file.

### No file of this kind

- **Claude Desktop:** the chat and
  [Cowork](https://claude.com/docs/cowork/overview) keep instructions, skills
  and memory in the account, not in local files. Its
  [Code tab](https://code.claude.com/docs/en/desktop) runs Claude Code.
- **Cursor:** memories were kept in the account, and were
  [removed in 2.1](https://forum.cursor.com/t/are-my-memories-gone/144057).
- **Codex:** its [`*.rules` files](https://learn.chatgpt.com/docs/agent-configuration/rules)
  are command permissions, not instructions.
- **OpenCode:** no [rules folder](https://opencode.ai/docs/rules/) or
  [memory](https://opencode.ai/docs/config/). Hooks exist only in
  [plugin](https://opencode.ai/docs/plugins/) code.
- **Hermes:** it starts [subagents](https://hermesagent.com/docs/user-guide/features/delegation)
  at runtime, with no files. Its
  [slash commands](https://hermesagent.com/docs/user-guide/cli) are its skills
  and `quick_commands` in `config.yaml`.
- **goose:** no rules folder.
  [`.goosehints`](https://goose-docs.ai/docs/guides/context-engineering/using-goosehints/)
  is an instruction file.
- **Pi:** no rules folder or memory file in its
  [configuration](https://docs.earendil.com/pi/latest/configuration). Hooks
  exist only in [extension](https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/coding-agent/docs/extensions.md)
  code.
- **Gemini CLI:** no rules folder, only the
  [`GEMINI.md` hierarchy](https://geminicli.com/docs/cli/gemini-md/).

### Not read yet

- **Grok, Hermes and Pi:** some case variants of `AGENTS.md` and `CLAUDE.md` in
  parent folders, and for Grok and Pi in the agent's home.
- **OpenCode and Pi:** plugins installed from npm.
- **VS Code:** the remote server's user config, hooks in Copilot's settings, the
  Insiders and VSCodium folders, and Copilot's own instruction, skill, agent,
  hook and MCP files under `.github/` and `~/.copilot/`. Prompt files in
  `.github/prompts` and plugins in `~/.copilot/installed-plugins` are read.

## What it reads

A path that starts with `~/` is read only with `--scan-global-common-paths`.
These are examples. The full lists are `INSTRUCTION_FILE_NAMES`, `MCP_CONFIGS`
and `HARNESS_SURFACES` in [`src/surfaces/discover.ts`](../src/surfaces/discover.ts).

| Surface | Read |
| --- | --- |
| Always-loaded instruction files | `AGENTS.md`, `AGENT.md` or `.cursorrules` in any folder, `~/.codex/AGENTS.md`, and output styles in `~/.claude/output-styles` |
| MCP and settings files | `.mcp.json`, `.claude/settings.json`, `~/.codex/config.toml` |
| Skills | every text file in `.claude/skills`, `~/.agents/skills` or `.opencode/skill` |
| Plugins | `~/.claude/plugins`, `~/.cursor/plugins`, `~/.gemini/extensions`, `~/.copilot/installed-plugins`, a plugin in the scanned folder, and plugin code in `.opencode/plugins`, `.opencode/plugin` or `~/.pi/agent/extensions` |
| Subagents | `.claude/agents`, `~/.codex/agents`, `.opencode/agent`, `.opencode/mode`, `.opencode/modes` |
| Slash commands | `.cursor/commands`, `~/.pi/agent/prompts`, `~/.codex/prompts`, `.opencode/command`, `~/.claude/workflows`, `.goose/recipes` |
| Rules | `.cursor/rules`, `~/.grok/rules` |
| Hooks | `hooks.json`, a `hooks` entry in a settings file or in the frontmatter of a skill, Claude subagent or Claude command, the scripts in a hooks folder such as `.claude/hooks`, and most scripts that a hook or other auto-run config runs. The [surfaces notes](../src/surfaces/README.md) list the exceptions |
| Memory | `~/.hermes/memories`, `~/.claude/agent-memory`, a Claude project's `~/.claude/projects/p/memory`, `.goose/memory`, `~/.gemini/antigravity/knowledge`, and VS Code Copilot Chat's memory, such as `~/.config/Code/User/workspaceStorage/h/github.copilot-chat/memory-tool/memories/repo` on Linux |

### How the walk decides

- **Agent folders:** `scan` reads every text file up to 8 levels deep, and a
  skill found there to the bottom. It skips images, fonts, archives and other
  binaries.
- **Named files:** it reads MCP configs and always-loaded instruction files in
  any folder. A generic name, such as `config.toml` or `SOUL.md`, counts only
  where its agent keeps it.
- **Parent folders:** inside a git repository, it reads always-loaded
  instruction files in parent folders up to the root, and nothing else there.
- **Skills:** a folder that holds `SKILL.md` is a skill. In an agent folder, all
  of its text files are read. Elsewhere, only its `SKILL.md` is.
- **Plugins:** it reads a plugin's instruction files, skills, prompt folders,
  hook configs, and the paths its manifest declares, but not its other code.
  - In the scanned folder, a plugin is a folder with an agent's manifest, such
    as `.claude-plugin/plugin.json`, or an agent's `hooks/hooks.json`.
  - OpenCode plugins and Pi extensions are code, so all of it is read. There the
    prompt rules check only comments and prompt strings.
- **Symlinks:** it follows a link that an agent loads, and every link inside a
  skill. [Where it looks](../README.md#where-it-looks) has the rules. Two kinds
  are skipped without a report: a Python virtual environment's own links, and a
  link in a home or global folder to an outside folder with no `SKILL.md`.
- **Test and archived skill files:** a finding only in a skill's test scripts, or
  only in Hermes' `skills/.archive/`, is `info`. It keeps its severity when a
  live copy, a live link or an [auto-run command](../README.md#auto-run-surfaces)
  reaches the same text. `--policy strict` keeps it for test scripts too.
- **Moved homes:** `CODEX_HOME`, `XDG_CONFIG_HOME` and similar variables are
  followed, and so is Grok's `~/.grok/hooks-paths`. Every Hermes profile is read.
- **MCP shapes:** each agent's own config shape is read, with comments and
  trailing commas in JSON. Claude Code's local-scope servers in `~/.claude.json`
  are named `local:<path>:<name>`.
- **Transcripts:** `--scan-global-common-paths` skips transcript and session
  folders, except each Claude project's `memory/`. Without it, a transcript in
  the scanned directory is read like any other file. An
  agent folder's link to one is not followed.
- **Never read:** `.git`, `node_modules`, `.ssh/`, SSH keys, and credential files
  such as `.env`, `.env.*`, `auth.json` and `.credentials.json`. Hermes' `.hub/`
  and Claude's `marketplaces/` and `.trash/` plugin folders are skipped too.
- **Incomplete:** the scan names each of these on stderr and exits 2, unless you
  pass `--allow-incomplete`:
  - an MCP config that does not parse
  - an MCP-only file with no server map (`unrecognized_configs`)
  - a file it could not scan, or a file link it refused (`unscanned_files`)
  - a folder it could not list, or a folder link it refused (`unscanned_dirs`)
