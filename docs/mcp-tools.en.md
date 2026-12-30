# Local clients, commands and MCP tools

[Home](../README.en.md) · [简体中文](mcp-tools.md)

## Local clients

For Streamable HTTP set this project's HTTPS origin to `-` with `npm run setup` first. Run `npm run browser -- "D:\Projects\app"` or use the App launcher. Copy the full `http://127.0.0.1:4318/<key>/mcp` address with the actual port from Connections or the tray. Generate a local token, store it outside the repository and send `Authorization: Bearer <token>`. An authenticated GET returns 405; there is no standalone event stream. [Reconnection](configuration.en.md) preserves the token across restarts for up to eight hours without renewal. MCP tools cannot launch the desktop or control reconnection.

For stdio, install dependencies, then run `node src/cli.mjs init "D:\Projects\app"` or specify a separate profile with `--config`. Replace the example paths:

```json
{
  "mcpServers": {
    "orbit": {
      "command": "node",
      "args": ["D:/Tools/orbit-workbench-mcp/src/cli.mjs", "stdio", "--config", "D:/profiles/app.json"]
    }
  }
}
```

Stdio needs a local approval console but no HTTP MCP listener. Run `node src/cli.mjs console --config "D:/profiles/app.json"` from Orbit to find the private console URL. Avoid overlapping instances and wrappers that write to stdout.

## Shell and preview settings

`job_start` accepts an unregistered, noninteractive command in the workspace root. Check `project_info` for `permissions.mode` and `shell` (`/bin/sh` in Sandbox and Workspace modes, `cmd.exe` on Windows otherwise, and `/bin/sh` on other platforms). Quote accordingly. Never put secrets in commands.

```json
{ "command": "python -m pytest -q", "timeoutSec": 300 }
```

- One line, up to 8,000 characters. `timeoutSec` defaults to 180 (1–14,400). No environment, working directory, mode or approval overrides. Four concurrent jobs, 40 recent jobs, about 32,000 trailing log characters.
- `review`: use the returned `pending` ID with `review_status`. Only approval starts the job. `sandbox`: automatic in an isolated Linux `/workspace`, no external writes, network, pushes, external worktrees or host previews. No fallback. `workspace`: automatic in an isolated Linux `/workspace` with no external writes, while network access, pushes, worktrees and local previews are allowed. No fallback. `turbo`: all authorized clients can immediately run unrestricted host commands across projects. `done` means started; inspect `job_logs`.
- Only a local web or plugin console can change `ORBIT_HOME/permissions.json`. Legacy `commands` and `workflows` are ignored. Send the actual command, not a preset or `name`.

Launchers use `profiles/`; `init` defaults to `config.json`. Example:

```json
{
  "root": "D:/Projects/example",
  "adminPort": 4317,
  "mcpPort": 4318,
  "publicOrigin": "",
  "funnel": false,
  "ignore": ["data/", "backups/", "*.private.json"],
  "browserOrigins": ["http://127.0.0.1:5173"],
  "browser": "auto"
}
```

Only local HTTP origins in `browserOrigins` are allowed; omit trailing slashes. `browser` accepts `auto`, `msedge`, `chrome`, `chromium`. Automatic selection tries those browsers in order.

## Tool catalog

| Name                                                                                                                       | Purpose                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project_info`                                                                                                             | Global permissions, shell, preview origins, jobs, memory policy, notes and conversation compression policy                                                                   |
| `directory_grant_list`                                                                                                     | Read-only list of temporary directory grants configured in the local console (MCP cannot create or expand grants)                                                            |
| `handoff_read`                                                                                                             | Wait for one locally confirmed handoff. No arguments, conversation list, path or ID.                                                                                         |
| `list_files`                                                                                                               | Directory, depth and pagination; folders end with `/`                                                                                                                        |
| `read_file` / `read_context`                                                                                               | One-based line numbers; up to eight excerpts with `read_context`                                                                                                             |
| `search_code`                                                                                                              | Literal or RE2 search by directory, case and suffix                                                                                                                          |
| `code_intelligence`                                                                                                        | JS/TS symbols, diagnostics, definition, references, completions and hover; one-based positions                                                                               |
| `list_guides`                                                                                                              | Locate AGENTS, GEMINI, CLAUDE, SKILL and rule/workflow Markdown. Read with `read_file`.                                                                                      |
| `read_image` / `import_image`                                                                                              | Read or import a new PNG, JPEG, WebP or GIF                                                                                                                                  |
| `export_file`                                                                                                              | Read allowed files in Base64 chunks by offset without creating a public URL                                                                                                  |
| `propose_changes`                                                                                                          | Batch edits with optional `verifyCommand` under the global mode                                                                                                              |
| `review_list` / `review_status`                                                                                            | Recent requests in this process; wait up to 20 seconds                                                                                                                       |
| `checkpoint_list` / `checkpoint_restore`                                                                                   | Last 40 checkpoints and reverse edits without overwriting newer changes                                                                                                      |
| `git_inspect` / `git_change`                                                                                               | Status, history, diff, branches and writes at a repository root                                                                                                              |
| `job_start` / `job_logs` / `job_stop`                                                                                      | Start a command, inspect logs and exit status, or stop an Orbit job                                                                                                          |
| `browser_test`                                                                                                             | Isolated preview steps, accessibility snapshots, screenshots, logs and network summary                                                                                       |
| `workspace_memory_read` / `workspace_memory_update`                                                                        | Read or update the concise per-workspace memory (up to 4,000 chars, keeps last 3 snapshots). Updates require current `version`.                                              |
| `workspace_note_list` / `workspace_note_read` / `workspace_note_save` / `workspace_note_archive` / `workspace_note_delete` | Workspace-scoped notes with line pagination (`from`/`limit`), archiving and deletion (requires approval in Approval mode). Updates require `id` and current `version`.       |
| `global_note_list` / `global_note_read` / `global_note_save` / `global_note_archive` / `global_note_delete`                | Cross-workspace global notes with line pagination (`from`/`limit`), archiving and deletion (requires approval in Approval mode). Updates require `id` and current `version`. |
| `conversation_save`                                                                                                        | Save or append ordered conversation turns (`user`, `toolCalls`, `assistant`) to workspace or global scope.                                                                   |

All modes expose the full catalog. `list_files`, `read_file`, `read_context`, `search_code`, `list_guides`, `read_image`, `import_image`, `export_file`, `code_intelligence`, `propose_changes`, `checkpoint_list`, `checkpoint_restore` and `job_start` accept an optional `grantId` to target a temporary directory grant (still subject to the global permission policy). Orbit does not cap tool calls per turn or control client-side limits. Checkpoints cover file tools only. JS/TS runs in a worker using a virtual filesystem with visible sources and built-in TypeScript libraries. No plugins, `tsconfig`, dependencies or external types. Narrow `dir` for more than 400 sources or large searches. Verify with the actual project toolchain. Clients may also support `orbit://project/info` and the `implement`, `review`, `verify` prompts with a `task` argument.

## Batch reads and recovery

- `search_code`: `{"queries":["next","score"],"paths":["counter.mjs","counter.test.mjs"]}` scans each file once. Use one `query` or up to 12 `queries`. A line matching any term is returned once with its `matches` in batch mode. All terms share the same `limit`, case and regex settings. Specify up to 25 files or use directory discovery (`dir` and/or `suffix`), not both.
- `read_context`: `{"ranges":[{"path":"counter.mjs","from":1,"to":4},{"path":"counter.test.mjs","from":2,"to":6}]}` reads up to eight ranges in order, including both endpoints. Each range allows up to 300 lines and 9,000 text characters. Repeated paths share one snapshot. For file starts, use `paths` and optional `lines` instead. Each batch requires one approval in Approval mode; review the entire scope.
- On reconnect, check `project_info.progress` before resubmitting work. It summarizes up to ten recent project steps from the local activity journal, including checkpoint IDs, verification status and exit codes. This is shared metadata, not chat history, file contents, commands, logs or permission to act. Use `review_status` or `job_logs` for live IDs. After restart, `live: false` marks historical IDs; `interrupted` means the outcome is unknown. Check the workspace and `checkpoint_list` first. Orbit never replays a command or restores pending approvals.

## Edit lifecycle

Approval mode also gates reading, listing, searching, analysis and Git inspection. Poll `review_status` as the requesting client. Other modes can return results directly. Both `read_file` and `read_context` return full-file hashes. Reuse them without rereading and group sequential unique replacements per file; uniform CRLF is handled. Example for `propose_changes`:

```json
{
  "title": "Count by two and verify",
  "operations": [
    {
      "kind": "replace",
      "path": "counter.mjs",
      "sha256": "<sha256 from read_file>",
      "edits": [{ "find": "value + 1", "replace": "value + 2" }]
    },
    {
      "kind": "replace",
      "path": "counter.test.mjs",
      "sha256": "<sha256 from read_file>",
      "edits": [{ "find": "next(1), 2", "replace": "next(1), 3" }]
    }
  ],
  "verifyCommand": "node --test counter.test.mjs"
}
```

The ID refers to a review, not a job. Check the diff locally within ten minutes. The client cannot self-approve. A denied edit never runs verification. On `done`, inspect `checkpoint`, `verificationError` and `verification`. For `pending`, follow `result.verificationReviewId` separately instead of resubmitting. Once verification starts, `propose_changes` and `review_status` on the edit or linked command return `result.verificationResult` (status, exit code and last 8,000 log characters). They wait up to five seconds for verification by default; set `waitSeconds` to 0–20. Only use `job_logs` with `result.jobId` if still running or more output is needed. Require `passed` and `code: 0`. Omitting `verifyCommand` runs no command. Failure does not undo the edit; consider `checkpoint_restore`.

Submit `{"command":"node preview.mjs","timeoutSec":3600}` to `job_start`. Wait for logs showing readiness before `browser_test`:

```json
{
  "url": "http://127.0.0.1:4320/",
  "mobile": false,
  "steps": [
    { "action": "click", "selector": "#plus" },
    { "action": "text", "selector": "#score", "value": "2" }
  ]
}
```

Actions: `click`, `fill`, `press`, `select`, `hover`, `scroll`, `visible`, `text` (substring). Check `result.passed`, not just approval. Each test gets a fresh context. Use the final URL: redirects aren't followed and WebSockets, service workers and requests outside the allowlist are restricted. Stop the preview afterward.
