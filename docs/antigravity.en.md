# Antigravity, conversations and handoffs

[Home](../README.en.md) · [简体中文](antigravity.md)

Use the Windows Antigravity App, not the IDE. The helper checks the default installation, product and signature. It uses PowerShell and UI Automation with English controls and may bring the App forward. If it cannot navigate a unique window, open Gemini manually inside the App. Orbit does not change system policy or launch an external browser instead.

## Plugin console

1. **Load the plugin.** The launcher generates or updates the local plugin. On first use or after an update, load the folder shown in the terminal in the Antigravity App and enable the `orbit-activity` hooks. When upgrading, stop the old Orbit service, restart the plugin’s MCP server and reopen the Orbit tab.
2. **Authorize the current tab.** Check the project path. Within five minutes, enter the **eight digits shown in the Orbit Workbench plugin tab** in the launch terminal or under **Dashboard → Connections → Authorize plugin console** in the web console. Never use a code from chat or a tool result. This tab can now approve actions and manage clients and global permissions. Switch to the adjacent Gemini tab to chat.
3. **Optionally follow conversations.** In **Conversations → Sources**, select **App** and check **Only sync App conversations active in this workspace**. Verify the folder and grant access. Orbit follows new turns, not clicks in the history sidebar. Messages appear only in authorized consoles. Orbit does not automatically hand them to Gemini or reassign tasks.

Orbit reuses authorization for the same project while the service and tab stay open. For a status summary only, enter `R` in the terminal to remember **read-only** access for the next App launch. Pressing Enter alone grants nothing new. Revoke access under **Dashboard → Connections → Disconnect plugin**.

- The App entry prepares the plugin even when reusing a service or running headless. Custom hooks are preserved. Keep `node` available. After updates, reload the directory, select **Plugins → Installed → Orbit Workbench → MCP → ⋮ → Restart** and reopen the tab. Only one view can control a project. Replacing the view or restarting either side invalidates its grant.
- Review full commands, paths and diffs. Permission changes affect **all projects**. Web and plugin consoles share data. If clipboard access is blocked, copy selected text manually. [Workspace switching](permissions.en.md)
- A remembered summary never grants control. Control alone doesn't share summaries with the model. Disconnecting or revoking all removes both plugin grants, not log sources. Disable hooks and disconnect sources separately.
- [Hooks](https://antigravity.google/docs/hooks/) match one workspace on `SessionStart` or the first `PreInvocation` (`invocationNum: 0`). Orbit shows the last active project and first eight characters of the native ID. No fallback for an unpaired or ambiguous workspace. `Stop` updates the reply without overriding manual selection. Events with `rootConversationId` are ignored. The [panel](https://antigravity.google/docs/mcp-apps/) follows new activity across windows, not sidebar clicks or foreground focus.

## Sources, branches and handoffs

- Authorize an App, IDE or CLI `transcript.jsonl`, `brain` directory or parent. Discovery uses `brain/<UUID>/.system_generated/logs/transcript.jsonl`. Choose one file in mixed directories. Activity-only mode indexes matching authorized logs after a hook. After clearing the index wait for new activity. Reconnect to narrow an old directory grant.
- Orbit parses visible user/assistant and `USER_INPUT`/`PLANNER_RESPONSE` messages in memory. It summarizes tools and marks gaps. Limits: 32 MiB per file and 96 MiB per scan. Incomplete lines wait for a newline; changed prefixes rebuild the index. Log formats may change. Settings and retained branches live outside the project. Pasted text is only a copy.
- Without the plugin, configure the three hooks to run `node <absolute-Orbit-path>/src/cli.mjs hook app --config <external-profile>`. This notifies the index, not the panel workspace. Use `ide` or `cli` for refresh only. Manual imports need no hook.
- Native continuation gives instructions, never sends a message. Verify the original thread. CLI resume requires a verified CLI ID. Confirm native branch relationships manually after refreshing both IDs. Local forks retain messages through a complete reply, **not a file snapshot**. Compare evidence, append selected messages and bind tasks explicitly.
- Git worktrees fork from HEAD, excluding uncommitted changes. Sandbox blocks creation. Launch the new folder separately with new ports, no inherited grants and automatic forwarding by default. Adjust preview ports as needed. Check Git after failures. Removing an Orbit branch does not remove worktrees, Git branches, logs or other copies.
- For Gemini choose the grant, turn and full or compact snapshot. Project context and individual notes are optional. Check omissions and sensitive data. The preview lasts three minutes. In a new conversation ask for `handoff_read` without parameters. Within 55 seconds confirm the client, call and snapshot locally. Only that waiting call receives it once. Retry if the client times out. Export is not proof of delivery. Returning to the original thread only prepares a message for you to send.

[Troubleshooting](troubleshooting.en.md)
