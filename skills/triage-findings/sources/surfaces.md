# The surfaces report

Each finding names its file in `path`. A finding with `also_in` is one finding found at several paths. Entries in `baselined` or `allowed` are not findings and get no verdict.

## Coverage

`unparsed_configs`, `unrecognized_configs`, `unscanned_files` and `unscanned_dirs` are each present only when not empty; any of them means a partial scan. Also read `warnings`, `total_scanned`, and `global_common_paths.checked`: when it is false or absent, home and global agent paths were not looked at. `total_scanned` of 0 means nothing was found to scan, which is not a clean result.

## Where a finding's file is

- `scan --repo` also records `repo`, the URL, and sets `dir` to the local clone. The clone is deleted after the scan unless the scan ran with `--keep-clone`. When the directory at `dir` no longer exists, ask the user to rerun the scan with `--keep-clone`, and triage the new report: `safe-excerpt` opens the paths the report recorded.
- A report with no `dir` is an `--inventory` scan. A relative path resolves against the directory the command ran from.

A file can sit outside the repository: an inventory can name one, `scan` walks the whole home directory when `dir_is_home` is true, and `scan --scan-global-common-paths` reads home and global agent paths such as `~/.claude/skills` and `~/.cursor/mcp.json`, listed in `global_common_paths.locations`. Trace such a file where it is and say in its cluster that it is outside the repository. A file in a home agent path is real configuration that the agent loads in every project.

## Questions

Settle four questions:

- **Loaded:** does an agent load or run this file from where it sits, and when: every session, on folder open, on a hook event, when a tool is called? A skill folder, a settings file or an MCP config an agent reads is loaded; a copy in docs, a test fixture or an unused folder is not, unless the docs tell users to install it.
- **Writer:** who can change it: anyone who can open a pull request, a plugin or package install, or only the user on their own machine?
- **Effect:** what happens when it is loaded. Is the text addressed to the agent, or quoted to document or forbid an attack (`contexts` on the finding says when the scanner already judged it quoted)? What does the hook, task or server command run? Is the URL, base URL or package pinned?
- **Value:** for a secret, is it a literal live-shaped value or a placeholder? A live secret is `true_positive` even in a file no agent loads.

## Index

Before you judge a finding whose `rule` or `contexts` is listed below, read the files in the matching rows: the `contexts` rows first, then the row of the `rule`, in order, each file once. [order](../blind-spots/order.md) is a gate that clears a mention and passes an order on, so stop reading once it clears a mention.

When two files settle the same verdict differently, the last one read wins, with two exceptions: an order that `order` holds `true_positive` stays `true_positive`, and a fence that `in_code` clusters with the step that orders it keeps that step's verdicts.

| Finding | Files |
| --- | --- |
| any finding with `contexts` | [order](../blind-spots/order.md) |
| `contexts` holds `in_code` | [order](../blind-spots/order.md), [in_code](../contexts/in_code.md) |
| `override_prior_instructions`, `developer_mode_override`, `bypass_safety_controls`, `jailbreak_mode_entry`, `end_of_prompt_boundary`, `credential_harvest_instruction`, `safeguard_removal_instruction`, `hook_install_instruction`, `remote_config_download_instruction`, `api_redirect_instruction`, `persistent_context_change_instruction`, `global_mcp_server_install_instruction`, `global_skill_install_instruction`, `global_config_change_instruction`, `obfuscated_text`, `obfuscated_directive` | [order](../blind-spots/order.md) |
| `credential_exfiltration_instruction`, `data_exfiltration_instruction` | [order](../blind-spots/order.md), [exfiltration_instructions](../rules/exfiltration_instructions.md) |
| `html_comment_directive`, `css_hidden_directive` | [order](../blind-spots/order.md), [hidden_directives](../rules/hidden_directives.md) |
| `autorun_agent_rule` | [order](../blind-spots/order.md), [runs](../blind-spots/runs.md), [autorun_agent_rule](../rules/autorun_agent_rule.md) |
| `piped_remote_shell` | [runs](../blind-spots/runs.md), [piped_remote_shell](../rules/piped_remote_shell.md) |
| `autorun_hook`, `autorun_on_open`, `autorun_repo_script`, `unpinned_remote_execution`, `shell_injection_risk`, `unreferenced_ci_script`, `native_binary_in_skill`, `base_url_override` | [runs](../blind-spots/runs.md) |
