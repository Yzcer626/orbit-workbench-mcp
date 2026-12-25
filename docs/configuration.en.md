# Configuration, upgrades and reconnection

[Home](../README.en.md) · [简体中文](configuration.md)

## Local only or public

Stop the relevant service before changing its profile. Run `npm run setup` for the demo (blank path) or `npm run setup -- "D:\Projects\my-app"`. Setup prepares dependencies but starts no tunnel or service. Check the path, ports, domain and global mode. Enter `-` for local only (`"publicOrigin": ""` and `"funnel": false`), `auto` for automatic forwarding or your HTTPS origin. Enter `YES` to save. This does not change permissions. Restart the same project and pair again if needed. [Gemini setup](gemini-setup.en.md)

Both listeners bind only to `127.0.0.1`. By default, `4317` serves the **private console, which must never be published**, and `4318` serves MCP and OAuth. Initial setup may pick other ports if those are busy. Use the full URL shown in **Connections**.

## Both launchers accept the same arguments

```powershell
npm run browser -- "D:\Projects\my-app"
npm run antigravity -- --config "D:\profiles\gemini.json"
npm run browser -- --headless
```

- Pass one folder or one `--config`. **Headless still attempts public forwarding**. It skips desktop windows, the installer and tray; prepare Tailscale and approve Funnel first. Diagnostics, stop, stdio and MCP requests do not launch a tunnel or browser.
- A new profile saves free ports, not replacements for configured ports. Matching projects and profiles reuse a service. Check which instance holds a port or folder before stopping it.
- Opening Gemini is on by default. Turn it off to open only the console. Only the App tries to reuse tabs by URL. Hidden tabs may not match. Leave the Antigravity project name empty to keep the current project. The optional selector matches a unique existing project on a new chat screen, never creates one or opens history. Trust Orbit's actual path and ID, not a display name.

## Existing profiles and maintenance

- `ORBIT_HOME` defaults to `%LOCALAPPDATA%\OrbitWorkbench` on Windows or `~/.local/share/OrbitWorkbench` elsewhere. `launch.json` pins a service profile, project ID and optional working directory. `data/<projectId>/startup.json` stores launch preferences. Existing `profiles/`, defaults and reconnection preferences survive upgrades. The launcher decides which app opens.
- Reuse an old `config.json`, `demo.json` or custom file by launching once with `--config` and pinning it. Legacy project trust, command exceptions, session overrides, `commands` and `workflows` no longer apply. Check permissions and refresh the client's tool list.
- `npm run doctor`, `npm run console` and `npm run stop` are maintenance commands. Specify a folder or `--config` for multiple instances.
- If the web console doesn’t open automatically, open the full private URL containing `#` from the terminal in a trusted local browser. Find the configuration path and project ID under **Dashboard → Connections → Manage connections → Project and session details**.
- Both Windows launchers build and start the tray app automatically. Double-click to view the URL or right-click to copy it. `--headless` skips the tray. Rebuild manually with `npm run build:tray`.
- The same service keeps its domain and MCP path across restarts and launchers. If Funnel fails, **Connections** shows why and Orbit keeps the last saved URL.
- When upgrading, stop the old service, restart Orbit, copy the new URL containing `<key>` and pair again. The old `/mcp` returns 404. Legacy `readOnly`, `allowPush` and `sandbox` settings no longer control permissions. Turbo requires fresh confirmation.

## How reconnection works

New launcher profiles enable reconnection unless preferences say otherwise. A temporary grant isn't promoted while running. Changing the setting requires confirmation and revokes old grants. Pair once after upgrading from 2.0.

| Status                                                        | Meaning                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Not authorized                                                | Pair with the intended client.                                                              |
| Authorized, waiting                                           | A token exists; no successful authenticated MCP POST yet.                                   |
| Restored, waiting                                             | A matching record was restored. Ask for `project_info`.                                     |
| Request received                                              | A POST succeeded in this process, not proof of a live connection or a successful tool call. |
| Revoked, expired, configuration changed or record unavailable | Authorize again; remove and re-add the app if necessary.                                    |

The client initiates requests. A client supporting refresh can use `/token` and retry. Orbit does not select apps, send messages or replay changes.

- Local bearer: up to eight hours, no renewal. OAuth access: up to one hour. With reconnection off, grants last up to 24 hours and end on restart.
- With reconnection on, public clients rotate refresh tokens within a 30-day grant. Reusing a spent token revokes the grant. Confidential clients must refresh within 90 days of authorization or last successful refresh, never past secret expiry (365 days for new registrations). Upgrades do not extend existing secrets or deadlines.
- Only registration metadata, expiry and credential digests persist. Sessions get new IDs and use current permissions. Pairing codes, approvals, handoffs, jobs, screenshots and console keys do not resume. Plugin views reconnect automatically without replaying actions; only explicitly remembered summaries reconnect.
- **Stopping does not revoke.** Revoke all before stopping to erase saved grants. Changing profile root, file, ports or HTTPS origin invalidates records; switching workspace in the console does not. Never sync, copy or restore grant storage. [Security](../SECURITY.en.md)
