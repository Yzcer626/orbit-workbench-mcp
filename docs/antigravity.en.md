# Antigravity, conversations and handoffs

[Home](../README.en.md) · [简体中文](antigravity.md)

Use the Windows Antigravity App, not the IDE. The helper checks the default installation, product and signature. It uses PowerShell and UI Automation with English controls and may bring the App forward. If it cannot navigate a unique window, open Gemini manually inside the App. Orbit does not change system policy or launch an external browser instead.

## Plugin console

1. **Load the plugin.** The launcher generates or updates the local plugin. On first use or after an update, load the folder shown in the terminal in the Antigravity App and enable the `orbit-activity` hooks. When upgrading, stop the old Orbit service, restart the plugin’s MCP server and reopen the Orbit tab.
2. **Open the console.** Use **+ → Plugins → Orbit Workbench** in the conversation side pane or the global sidebar entry. New and recreated tabs connect automatically to a running local Orbit service. No plugin pairing code is needed.
3. **Follow the conversation.** Opening or returning to the panel prefers a local service already on that folder. Otherwise Orbit switches the service selected by the App launcher or the only running service. Global and home views keep the current folder. Orbit never guesses from the latest message. Select the workspace name to switch manually without changing the launch default.
4. **The MCP address stays the same and all clients of that service follow the switch.** Running jobs block switching. Check the path and confirm or cancel if there are pending reviews, handoffs or unfinished pairing, the folder overlaps the Orbit installation, or connected clients would have automatic execution in Sandbox, Workspace or Turbo. [Workspace switching](permissions.en.md)
5. The console can review diffs, approve or deny commands, manage connections and change global permissions for all projects. Only load it in a trusted local host. Sharing status with model tools is separate and off by default. Use **Dashboard → Connections → Share status with model** in the web console if needed.
6. On Windows Orbit reads the outer App conversation ID and that conversation’s workspace field in the local index, not message text. A recent matching [hook](https://antigravity.google/docs/hooks/) is a fallback while the index is unavailable. Hosts may also provide MCP roots. Background messages, tool results and refresh polls do not switch workspaces.
7. Connect log sources separately. New turns match authorized App logs by ID, workspace and path. Opening the panel in an older thread can match its folder without importing messages, sending anything or transferring approvals. Disable hooks in the host or disconnect sources in the console.

## Sources, branches and handoffs

- Authorize an App, IDE or CLI `transcript.jsonl`, `brain` directory or parent. Discovery uses `brain/<UUID>/.system_generated/logs/transcript.jsonl`. Choose one file in mixed directories. Activity-only mode indexes matching authorized logs after a hook. After clearing the index wait for new activity. Reconnect to narrow an old directory grant.
- Orbit parses visible user/assistant and `USER_INPUT`/`PLANNER_RESPONSE` messages in memory. It summarizes tools and marks gaps. Limits: 32 MiB per file and 96 MiB per scan. Incomplete lines wait for a newline; changed prefixes rebuild the index. Log formats may change. Settings and retained branches live outside the project. Pasted text is only a copy.
- Without the plugin, configure the three hooks to run `node <absolute-Orbit-path>/src/cli.mjs hook app --config <external-profile>`. This notifies the index, not the panel workspace. Use `ide` or `cli` for refresh only. Manual imports need no hook.
- Native continuation gives instructions, never sends a message. Verify the original thread. CLI resume requires a verified CLI ID. Confirm native branch relationships manually after refreshing both IDs. Local forks retain messages through a complete reply, **not a file snapshot**. Compare evidence, append selected messages and bind tasks explicitly.
- Git worktrees fork from HEAD, excluding uncommitted changes. Sandbox blocks creation. Launch the new folder separately with new ports, no inherited grants and automatic forwarding by default. Adjust preview ports as needed. Check Git after failures. Removing an Orbit branch does not remove worktrees, Git branches, logs or other copies.
- For Gemini choose the grant, turn and full or compact snapshot. Project context and individual notes are optional. Check omissions and sensitive data. The preview lasts three minutes. In a new conversation ask for `handoff_read` without parameters. Within 55 seconds confirm the client, call and snapshot locally. Only that waiting call receives it once. Retry if the client times out. Export is not proof of delivery. Returning to the original thread only prepares a message for you to send.

[Troubleshooting](troubleshooting.en.md)
