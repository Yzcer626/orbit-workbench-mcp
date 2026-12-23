<p align="center">
  <img src="ui/assets/orbit.svg" width="84" height="84" alt="" />
</p>
<h1 align="center">Orbit Workbench MCP</h1>
<p align="center">
  <strong>Work on local projects with Gemini Web. Review each change on your own machine.</strong>
</p>
<p align="center">
  <a href="README.md" lang="zh-CN">简体中文</a> · <strong>English</strong>
</p>
<p align="center">
  <a href="https://github.com/Yzcer626/orbit-workbench-mcp/actions/workflows/ci.yml"><img src="https://github.com/Yzcer626/orbit-workbench-mcp/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <img src="https://img.shields.io/badge/Orbit-2.1-6556cf" alt="Orbit 2.1" />
  <img src="https://img.shields.io/badge/Node.js-22.18%2B-006d5c" alt="Node.js 22.18+" />
</p>
<p align="center">
  <a href="#quick-start">Quick start</a> · <a href="#connect-gemini">Connect Gemini</a> · <a href="#global-permissions">Global permissions</a> · <a href="#development-and-testing">Development and testing</a>
</p>

Orbit is an MCP server that runs on your computer. Gemini and other MCP clients can read code, propose multi-file edits, run tests and check local web pages. **By default, you approve requests in the local console.** You can deny a request or restore files from a checkpoint.

## Quick start

Download and extract the repository. Install **Node.js 22.18+ with npm**. Choose where to open Orbit, then double-click the Windows launcher or run the equivalent command from the repository root.

- **Default browser** · Open the web console and Gemini.<br />
  `Orbit-Browser.cmd` or `npm run browser`
- **Antigravity (Windows)** · Open the [Orbit plugin](docs/antigravity.en.md) and Gemini inside the app.<br />
  `Orbit-Antigravity.cmd` or `npm run antigravity`

Both launchers prepare Orbit’s dependencies automatically and start or reuse the same service for a given configuration.

> **Orbit tries to enable public MCP access by default.** It uses Tailscale Funnel to publish the authenticated MCP service unless you’ve configured a custom proxy or local-only access. On Windows, follow the prompts to install Tailscale, sign in and allow Funnel. **Never expose the console or share its private link or terminal screenshots.**
>
> **Local only?** Before the first launch, run `npm run setup`, choose your project, enter `-` at the HTTPS origin prompt and type `YES` to save. Launch that same project. [Network setup](docs/configuration.en.md)

- **Try it first.** Launch without a project on first use to get an isolated copy of the counter demo. The local console needs no sign-in. Switch to English under **设置 → 显示 → 语言 → English** (Settings → Display → Language).
- **Open your project.** Drop a trusted folder onto either launcher or append `-- "D:\Projects\my-app"` to either command. Orbit stores its configuration outside the project. It does not automatically install your project’s dependencies or run its scripts.
- **Return to it next time.** Choose **Settings → One-click launch & reconnection → Set as default**. Both launchers share the default project, permissions and reconnection settings. You can switch launchers without stopping the service.
- **Stop Orbit.** Keep the original terminal open. Use **Settings → Maintenance → Stop workbench** or press `Ctrl+C` in that terminal to stop the service, its jobs and any forwarding it started. Closing a tab doesn’t stop Orbit. Stopping Orbit doesn’t revoke grants.

## Connect Gemini

Opening Gemini does not authorize it. Pairing requires a reachable public HTTPS endpoint and a Gemini account that supports custom apps.

1. In **Dashboard → Connections**, check for **Public forwarding on** or verify your own proxy domain. Copy the complete **HTTPS MCP URL**, not the console URL in your browser’s address bar.
2. Under **Connection methods**, enable **OAuth sign-in** (off by default). In the Gemini web app, go to **More → Customize → Connected apps → + Custom**. Paste the MCP URL and select dynamic client registration (DCR).
3. Only approve a connection you just initiated. Check your domain and the Google callback URL. Generate a one-time pairing code in the console and enter it on **Orbit’s consent page** within five minutes. Never send it in chat or share it with anyone.
4. Ask Gemini to call `project_info` to confirm the project, then `list_files`. Review the directory request in **Changes**. After pairing, you can turn OAuth sign-in off. Existing clients can still make requests and refresh their tokens.

[Pairing and proxies](docs/gemini-setup.en.md) · [Troubleshooting](docs/troubleshooting.en.md) · [Local clients](docs/mcp-tools.en.md)

## Global permissions

Choose a preset in the bottom bar or under **Settings → Access policy → Permissions**. **Every project and session under the same `ORBIT_HOME` shares the preset, even after a restart.** All workspaces support edits without a separate write switch. Changing modes does not approve pending requests or stop running jobs.

| Mode                   | What it permits                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approval (default)** | Review directory and file access, commands, Git operations, restores and browser tests individually. Verification needs separate approval. **Approved commands run as your OS user, outside a sandbox.**                                                       |
| **Sandbox**            | Automatic workspace reads and writes. Commands run in `/workspace` without network access or external writes. Pushes, external worktrees and host previews are blocked. If isolation fails, Orbit refuses to run the command rather than retrying on the host. |
| **Turbo**              | Automatic file access, commands and Git operations. **Commands run as your OS user and can access the network and modify files outside the workspace.** Only enable this if you trust every connected client.                                                  |

**Stop jobs before switching workspaces.** Click the workspace name and verify the new folder before confirming. The MCP URL and grants stay the same. **Every connected client will have access to the new folder.** Switching cancels pending reviews, handoffs and unfinished pairing.

[Permissions and workspaces](docs/permissions.en.md) · [Security](SECURITY.en.md)

## Development and testing

- **Using Orbit:** [Start and stop](docs/getting-started.en.md) · [Antigravity and handoffs](docs/antigravity.en.md) · [Configuration and upgrades](docs/configuration.en.md) · [25 MCP tools](docs/mcp-tools.en.md)
- **Contributing:** [Guide](CONTRIBUTING.en.md) · [Architecture](docs/development/architecture.en.md) · [Tests](docs/development/testing.en.md) · [Changelog](CHANGELOG.en.md)

Orbit is an independent project, not a Google product or a model proxy. It does not replace models, transfer quotas, sign in for you or automatically dispatch native agents. Tool use and image display depend on the client. Do not rely on commands or browser tests to sandbox malicious code.

[BSD-3-Clause](LICENSE) · Copyright (c) 2026, Yzcer626
