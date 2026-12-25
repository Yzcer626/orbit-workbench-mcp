# Testing and acceptance

[Home](../../README.en.md) · [简体中文](testing.md)

## Local automation

From the repository root run `npm ci --ignore-scripts`, `npm run check` (recursive syntax, frontend JavaScript types, documentation, resources and formatting) and `npm test`. Tests use temporary folders, loopback services, fake forwarding, disposable grants and local Git. They do not sign into Google or push. Run `npm run check:docs` for docs and assets only. Local tests cannot prove public integration.

- `cli`, `startup`, `endpoint`: first installation, demo, service reuse, shutdown and forwarding failures. On Windows also run `npm run build:tray`.
- `mcp`, `reconnect`, `permissions`, `execution`: SDK, grant restoration and expiry, commands and isolation. For live isolation set `ORBIT_SANDBOX_TEST=1` with bubblewrap, Python 3, libseccomp and Git installed on Linux or the default WSL 2 distribution. This uses a temporary workspace.
- `workspace`, `workspaces`, `conversations`, `panel`: recovery, switching, handoffs, automatic workspace matching and simulated plugin views. `i18n` checks translated keys and placeholders.
- Real browser tests including `demo` require an installed browser. In PowerShell:

```powershell
$env:ORBIT_BROWSER_TEST = '1'
npm test
```

## Before submitting

Use an isolated `ORBIT_HOME`. In a clean copy run `npm run setup` with a blank folder, `-` for the origin and `YES` to save. Start `npm run browser -- --headless` then `npm run antigravity -- --headless` on the same configuration. Check for one local-only instance, stop and restart. Verify old grants are not widened. **Headless alone does not disable forwarding.**

Check both languages, 360px layouts, keyboard and touch help, and cancelling confirmations. Paths, commands, consequences and denial must be understandable without opening help. In the demo deny then approve a multi-file edit, review verification separately, start and stop the preview and restore a checkpoint. Confirm all clients follow workspace switches.

`npm run check:antigravity` interacts with the running Windows App and opens a temporary loopback page. Get permission first. A simulated panel is not a real host test. Historical records: [workbench](../archive/verification/workbench.md) and [reconnection](../archive/verification/reconnection.md).

## Live account redirect and reconnection

Only with the operator's consent, use an isolated demo, Approval mode, reconnection, one client and a single authorization. Do not approve commands, previews or pushes. Publish only that MCP listener. Keep the same HTTPS origin across restarts. Do not run a parallel SDK client.

Run `npm run check:gemini -- --config <demo-profile>` with the same `ORBIT_HOME` before pairing, after the first call, after restart and after refresh. Record results before restarting; evidence is in memory. Without `--config` it checks `gemini-demo.json`. It checks local profile identity, health, discovery metadata and the anonymous challenge without following redirects, opening a tunnel or granting access. Exit 1 means failure, 2 means local-only, reconnect disabled or unavailable evidence. **0 means HTTPS preflight only.**

| Stage                   | Required evidence                                                                                                                                                                                                                        |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redirect and first call | Save the app and call `project_info` in a new chat. Compare `projectId` and `permissions.mode`, client logs and `registered → redirect → authorization_code → project_info` for one client. A redirect page or 303 alone proves nothing. |
| Restart                 | Without pairing again, match the client and project, `authorized: 1`, `restored: 1` and a `project_info` event with `restored: true`.                                                                                                    |
| Refresh                 | Keep the process alive until refresh or request again after `accessExpiresAt`. Require `refresh_token` followed by `project_info` with `refreshedHere: true` for the same grant. Reusing an unexpired token is not refresh.              |

The private console exposes up to 64 in-memory events. Client digests and process-local grant IDs do not identify an account. Redirects report navigation, not authorization. Token errors report status, stage and method, not credentials, payloads or output. Compare actual user actions and results. Disconnect the test app, revoke grants and close forwarding afterward.
