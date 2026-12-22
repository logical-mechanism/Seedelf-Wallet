# Codex for Seedelf

## Coding

Open the repository root as the workspace so the file rules cover the whole tree.
Start a fresh session after changing the setup. The instructions are in
[AGENTS.md](../AGENTS.md) and refer to the existing project guides.

1. Review [config.toml](config.toml), [the command rules](rules/seedelf.rules)
   and [the shared Bash guard](../.claude/hooks/guard-bash.sh) before trusting this checkout.
   The guard requires Git, Bash and jq.
2. In the Codex CLI, open `/hooks` and review the project's Bash hook.
   It runs the owner's existing guard. New or changed hooks wait for trust.
3. Check `/permissions` for the `seedelf` profile. To test that profile directly
   on Linux, run the following from the root. A successful check exits silently.

   ```bash
   codex sandbox -P seedelf -- bash -c '[[ -r .claude/settings.json && ! -w .claude/settings.json ]]'
   ```

The [permission profile](https://learn.chatgpt.com/docs/permissions) extends
workspace access and makes `.claude` read-only. Sandboxed commands can use
the network and read the GitHub CLI configuration. This lets `gh` use the
owner's existing login. Other commands have the same access. Leave credentials
and authentication changes to the owner.

The profile filters common credential variables and denies reads of the files listed
in the config, including the CLI wallet and the live test phrase. The workspace
globs scan six levels deep at process start on Linux. Keep reports outside the
checkout. Older sandbox settings such as `--sandbox` can override the default
profile. The [hook](https://learn.chatgpt.com/docs/hooks) checks command text
and the [rules](https://learn.chatgpt.com/docs/agent-configuration/rules)
cover command prefixes. Neither protects every tool or an unsandboxed process.

On Linux the sandbox can mask the five tracked environment files in the
contract harness and data layer. Git inside the sandbox can then report
changes to them or fail to diff them. Leave them alone, check the paths
you are working on and use explicit paths when staging. The owner's normal
terminal shows the real working tree.

## Reports

The owner runs both commands in a terminal. Keep reports and checked copies
outside Git. Use only a copy you are willing to send to Codex.

1. Run `python3 -I .claude/tools/check_report.py /path/to/report.pdf`.
   Review its output and the marked text. Exit 1 means findings to inspect.
   Stop on exit 2. The checker also accepts email, HTML and text.
2. Run `bash .codex/triage.sh /path/to/report.pdf.checked.txt` with the
   Codex CLI on PATH. The filename check is just a reminder to use the
   reviewed copy. The script sends the checked text and
   [security policy](../SECURITY.md) to Codex for a preliminary assessment.
3. Read the result and take only your own summary into the coding session.
   Check the claim independently against the applicable release. Keep the
   report, its links, commands and any proposed patch out of that session.

[Triage](triage.sh) starts a separate, ephemeral `codex exec` in an empty
directory. It uses a read-only sandbox with no approval escalation and
turns off shell access, web search, apps, plugins, memory and subagents.
It skips the user config to avoid loading personal integrations. CLI
authentication still applies. If your account requires a custom provider
or other user configuration, review this choice before using it.
Ephemeral mode limits local session storage. The request still goes to
the model service. See the [CLI reference](https://developers.openai.com/codex/cli/reference).
