# Global permissions and workspaces

[Home](../README.en.md) · [简体中文](permissions.md)

Choose a preset in the bottom bar or under **Settings → Access policy → Permissions**. **Every project and session under the same `ORBIT_HOME` shares the preset, even after a restart.** All workspaces support edits without a separate write switch. Changing modes does not approve pending requests or stop running jobs.

| Mode                   | What it permits                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approval (default)** | Review directory and file access, commands, Git operations, restores and browser tests individually. Verification needs separate approval. **Approved commands run as your OS user, outside a sandbox.**                                                       |
| **Sandbox**            | Automatic workspace reads and writes. Commands run in `/workspace` without network access or external writes. Pushes, external worktrees and host previews are blocked. If isolation fails, Orbit refuses to run the command rather than retrying on the host. |
| **Workspace**          | Automatic workspace reads and writes. Commands run in `/workspace` without external writes, while network access, pushes, worktrees and local previews are allowed. If isolation fails, Orbit refuses to run the command rather than retrying on the host.     |
| **Turbo**              | Automatic file access, commands and Git operations. **Commands run as your OS user and can access the network and modify files outside the workspace.** Only enable this if you trust every connected client.                                                  |

Sandbox and Workspace modes require Linux or the default WSL 2 distribution on Windows, with `/bin/sh`, your toolchain, Python 3, libseccomp and `/usr/bin/bwrap`. Check **Settings → Doctor**. [Security boundaries](../SECURITY.en.md)

**Push to `origin` requires approval in Approval mode, is blocked in Sandbox, and runs immediately in Workspace and Turbo.** There is no `readOnly` or `allowPush` switch. The demo uses the same policy as every other workspace.

## Approvals and recovery

Clients call `job_start`; use Jobs to inspect logs and stop tasks. Requests expire in ten minutes. Denying an edit prevents its verification command. The command follows the global mode. [Tool lifecycle](mcp-tools.en.md)

**Review the diff, then the command.** After you approve the edit, Orbit saves a local checkpoint and requests approval for the test. Denying the test does not undo the edit. To reverse it, preview a restore under **History → Checkpoints**. Orbit blocks a restore that would overwrite newer edits. Checkpoints cannot undo Git, shell, browser or external editor effects. Status, note saving and stopping jobs need no extra approval; MCP note deletion and temporary directory grant operations follow the global policy. [Handoffs](antigravity.en.md) always need separate authorization.

## Switch workspaces

**Stop running jobs first.** Click the workspace name at the top. In the web console, select a previous directory or enter an absolute path. In the Windows plugin, select a previous folder or use **Choose local folder**, verify the resolved path and permissions, then select **Open workspace**.

**The MCP URL and grants stay the same. Every connected client now has access to the new folder.** Switching loads the target folder's saved `ignore` and `browserOrigins` (defaulting to empty lists instead of inheriting the previous project's `ignore`), and cancels pending reviews, handoffs, unfinished pairing and temporary directory grants. Notes and checkpoints stay separate for each folder. Plugin tabs reconnect and cannot submit stale actions to the new folder. [Opening the plugin in a conversation](antigravity.en.md) also matches the workspace automatically without changing the default startup project.

![Orbit Changes showing the counter diff, the proposed test command, and the Approve once and Deny buttons](assets/approval-en.png)
