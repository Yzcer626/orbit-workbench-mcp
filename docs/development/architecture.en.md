# Architecture and request flow

[Home](../../README.en.md) · [简体中文](architecture.md)

The two `.cmd` and npm launchers use `scripts/bootstrap.mjs` for dependencies before `src/cli.mjs`. `setup` configures without starting a server. The plugin is optional.

```mermaid
flowchart TD
  CLI[Browser / Antigravity] --> Startup[Bootstrap and CLI]
  Startup --> Service[Service profile]
  Gemini --> HTTPS[HTTPS: MCP and OAuth only]
  HTTPS --> MCP[Authenticated MCP HTTP]
  Local[Local HTTP client] --> MCP
  MCP --> Workbench
  Stdio[Local stdio] --> Workbench
  Service --> Workbench
  Panel[Plugin view] --> Bridge[Local App bridge]
  Bridge --> Admin[Loopback console API]
  Browser[Web console] --> Admin
  Admin --> Workbench
  Workbench --> Policy[Permissions and reviews]
  Policy --> Files[Files and checkpoints]
  Policy --> Jobs[Commands / Git / preview]
  Workbench --> History[Conversations and explicit handoffs]
```

## Where to make changes

| Path                                        | Responsibility and boundary                                                                                                                                                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/startup/`                              | `config` validates external profiles, `system` prepares demos and diagnostics, `startup` handles pinning, reuse and desktop launches.                                                                                                                       |
| `src/transport/`                            | `http` separates admin and MCP listeners. `endpoint`, `oauth` and `grants` manage addresses and authority; `funnel` manages forwarding. `mcp` registers tools, resources and prompts.                                                                       |
| `src/workbench.mjs`, `src/permissions.mjs`  | Coordinate workspace, sessions, jobs and approvals. `review-view.mjs` separates local previews from caller results. A preview is not permission.                                                                                                            |
| `src/workspace/`                            | `workspace` checks paths, hashes and checkpoints; `workspaces` locks and switches directories; `directory-grants` manages temporary directory grants; `worktrees` creates Git worktrees; `intelligence` uses a JS/TS worker.                                |
| `src/memory/`                               | `store` manages workspace memory (with 3 snapshots and rollback), scoped notes and high-confidence secret redaction.                                                                                                                                        |
| `src/execution/`                            | `jobs` runs commands and Git, `sandbox.mjs` calls its neighboring Python helper and `browser` checks local previews.                                                                                                                                        |
| `src/conversations/`                        | `hooks` signals activity, `transcripts` reads authorized logs, `conversations` maintains branches (externalizing diffs to `diffs/` and splitting global conversations per file with a lockfile), and `actions` coordinates worktrees and one-shot handoffs. |
| `src/integrations/`, `plugins/antigravity/` | Plugin preparation, workspace matching, tray and embedded styles. Plugin stdio is separate from workspace MCP. Native helpers live under `platform/windows/`.                                                                                               |
| `ui/`, `shared/i18n/`                       | `app.js` handles navigation, polling and page context. `pages/` implements operations. `style.css` orders styles. Browser and panel share views and translations. Update the plugin module list when adding pages.                                          |

## State and permission lifetimes

1. One launch profile owns one service URL. `ORBIT_HOME` stores defaults, global permissions, language and per-file global conversations (`global-conversations/`). Per-directory `data/<projectId>/` holds memory, notes, checkpoints and externalized diffs (`diffs/`). The profile fingerprint (`profileId`) excludes `ignore`, `browser` and `browserOrigins` so editing those non-security fields does not invalidate saved OAuth grants. Reconnection restores eligible service grants, not admin keys, reviews or running jobs.
2. Changing the active folder preserves service identity and authorized clients. Check paths, mode and locks. Running jobs prevent switching. Old pending reviews, handoffs and unfinished pairing are cancelled. Names do not prove identity.
3. Protected operations use `Permissions.evaluate` and `Workbench.request`. Pending requests bind session and mode until a one-time approval, denial, cancellation or expiry. Execution rechecks policy. Writes and `verifyCommand` have separate decisions. A command request marked `done` does not prove the test passed. Checkpoints only cover file tools.
4. Local plugin consoles connect automatically. Summary sharing, log sources, OAuth and handoffs remain separate grants. Handoff requires a waiting live call and local confirmation. See [security](../../SECURITY.en.md) and [tests](testing.en.md).
