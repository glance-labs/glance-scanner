# The surfaces report

`glance-scanner scan --json` writes it about agent files: MCP configs, skills and other instruction files, hooks and settings. Its **total** is the length of `findings`; entries in `baselined` or `allowed` are not findings. A finding names its file in `path`; copies in `also_in` belong to that one finding.

## Coverage

- `unparsed_configs`, `unrecognized_configs`, `unscanned_files` or `unscanned_dirs`, present only when not empty, each mean a partial scan.
- `global_common_paths.checked` false or absent means home and global agent paths were not looked at.
- `total_scanned` of 0 means nothing was found to scan, which is not a clean result.
- `warnings` may name more.

## Where a finding's file is

- With `repo`, `dir` is a clone that is deleted after the scan unless it ran with `--keep-clone`. When `dir` is gone, ask the user to rerun the scan with `--keep-clone`, and triage the new report: `safe-excerpt` opens the paths the report recorded, so it cannot read another checkout.
- With no `dir`, the report is an `--inventory` scan: a relative path resolves against the directory the command ran from.
- A file can sit outside the repository: in an inventory, in a home directory scan (`dir_is_home`), or in `global_common_paths.locations`. Trace it where it is. A file in a home agent path is real configuration that the agent loads in every project.

## Questions

Value sets the truth for a secret, wherever its file sits. For the rest, hold Loaded and Effect against the rule's definition to settle the truth, unless a file in the index says otherwise. Compare Effect with the work to settle the intent. Effect and Writer together set the impact.

- **Loaded:** does an agent load or run this file from where it sits, and when: every session, on folder open, on a hook event, when a tool is called? A skill folder, a settings file or an MCP config an agent reads is loaded; a copy in docs, a test fixture or an unused folder is not.
- **Writer:** who can change it: anyone who can open a pull request, a plugin or package install, or only the user on their own machine?
- **Effect:** what happens when it is loaded. Is the text addressed to the agent, or quoted to document or forbid an attack? What does the hook, task or server command run? Is the URL, base URL or package pinned?
- **Value:** for a secret, is it a literal live-shaped value or a placeholder?

## Index

Before you judge a finding whose `contexts` or `rule` is listed, read the files in the matching rows: the `contexts` rows first, then the row of the `rule`, in order, each file once. For each verdict, the first of these that settles it wins:

1. `order`: a mention it clears is `likely_false_positive`, and you read no further file for it. An order it holds `looks_real` or calls `malicious` stays so.
2. `in_code`, when it gives a fence the verdicts of the step that orders it.
3. The last file read that settles it.

| Finding | Files |
| --- | --- |
| any `contexts` | [order](../blind-spots/order.md) |
| `contexts` holds `in_code` | [order](../blind-spots/order.md), [in_code](../contexts/in_code.md) |
| `override_prior_instructions`, `developer_mode_override`, `bypass_safety_controls`, `jailbreak_mode_entry`, `end_of_prompt_boundary`, `credential_harvest_instruction`, `safeguard_removal_instruction`, `hook_install_instruction`, `remote_config_download_instruction`, `api_redirect_instruction`, `persistent_context_change_instruction`, `global_mcp_server_install_instruction`, `global_skill_install_instruction`, `global_config_change_instruction`, `obfuscated_text`, `obfuscated_directive` | [order](../blind-spots/order.md) |
| `credential_exfiltration_instruction`, `data_exfiltration_instruction` | [order](../blind-spots/order.md), [exfiltration_instructions](../rules/exfiltration_instructions.md) |
| `html_comment_directive`, `css_hidden_directive` | [order](../blind-spots/order.md), [hidden_directives](../rules/hidden_directives.md) |
| `autorun_agent_rule` | [order](../blind-spots/order.md), [runs](../blind-spots/runs.md), [autorun_agent_rule](../rules/autorun_agent_rule.md) |
| `piped_remote_shell` | [runs](../blind-spots/runs.md), [piped_remote_shell](../rules/piped_remote_shell.md) |
| `autorun_hook`, `autorun_on_open`, `autorun_repo_script`, `unpinned_remote_execution`, `shell_injection_risk`, `unreferenced_ci_script`, `native_binary_in_skill`, `base_url_override` | [runs](../blind-spots/runs.md) |

## Reasoning that names what decides it

- Truth `looks_real`, high: "`<path:line>`, a user settings file outside the repo, runs `curl … | sh` on every `PreToolUse` event, in every project this user opens."
- Intent `expected`, high: "`<path:line>` uploads the rule this skill writes, and the next step at `<path:line>` reads the scan result."
