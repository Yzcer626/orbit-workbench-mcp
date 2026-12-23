# Security boundaries and reporting

[Home](README.en.md) · [简体中文](SECURITY.md)

Orbit is for **one user on a trusted computer, one active workspace per service**. It is not a multi-tenant server or a place to run untrusted code.

## Defaults

- Two loopback listeners separate the console from MCP. Never expose the console on a network. Its random per-process key is held in tab session storage and locally in `console-<port>.txt`. Keep URLs, screenshots, codes and tokens private.
- HTTP uses bearer authorization. Local tokens last up to eight hours and cannot be issued with an HTTPS `publicOrigin`. OAuth uses dynamic registration, supported Google redirects only, PKCE S256, one-time local pairing and short-lived codes. It is not a general identity provider.
- The launch profile's `data/<projectId>/credentials.json` holds a random seed. `endpoint.json` contains `mcpPath`, addresses and `oauthEnabled`. Never share or commit them. A private path is not authentication. Sign-in defaults off: this blocks new registrations, authorization, pairing and code exchange, not existing access, refresh or revocation.
- Both launchers, **including headless**, attempt internet forwarding of the authenticated MCP/OAuth port via Tailscale Funnel by default. For local-only use set the HTTPS origin to `-` in `npm run setup` first. Stopping Orbit ends its own forwarding, not other proxies or your Tailscale session.
- Authorized clients share notes, job logs and reports. The global policy covers file reads, writes, restores, Git and jobs. In Approval mode only the requesting session receives an approved read. Notes, status and stopping jobs need no extra approval. Handoffs need separate authorization. Workspace MCP cannot approve, change policy or switch directories.
- File tools check path components, links, hard links, nested repositories, Windows devices and data streams, and reject common credential files. Ignore rules, dependency and build filters limit discovery, not explicit access. They do not constrain shell commands.
- Sandbox uses Linux or WSL 2 bubblewrap for commands and Git, with writable `/workspace` and temporary space, read-only system tools and isolated processes and networking. Unsafe mounts, links, special files or failed checks prevent execution. No host fallback, push, external worktree or host preview. The workspace can still be damaged or contain unsafe scripts. Orbit state remains on the host.
- **Grants follow the service, not a folder.** Only an administrator or authorized plugin console can confirm a switch. Every existing client then accesses the new directory without inheriting that directory's grants. Active jobs block switching. Pending approvals, handoffs and incomplete pairing are cancelled. Web switching disconnects plugin control; a plugin switch reauthorizes only that view.

## Launch and reconnection

- Reconnection defaults on for new launcher profiles. Changing the setting revokes old grants. Revoke before stopping for a permanent disconnect. Stop running jobs separately. [Lifetimes and rotation](docs/configuration.en.md)
- `data/<projectId>/grants.json` stores credential digests and unencrypted metadata, updated atomically. Profile mismatch or invalid records prevent restoration. Never sync or restore this file. Local account access remains trusted. Admin capability, pairing and handoffs do not persist. Global permissions persist separately and also apply to restored clients.
- Launchers and setup install missing or mismatched dependencies in Orbit only, using the lockfile with lifecycle scripts disabled. Obtain Orbit from a trusted source.
- Only local UI and CLI actions launch desktop views. The browser launcher exchanges a single-use URL fragment ticket within 60 seconds via same-origin POST. The App does not create a web ticket. Its Windows helper checks the host signature and uses UI Automation, not browser profiles, remote debugging, passwords, cookies or login forms. Use headless to select a trusted browser yourself.

## Plugin and handoff boundaries

- Authorize logs separately from plugin access. Directory grants include future matching files; prefer one file when in doubt. Do not open the log folder as a project. Review all text before sharing; redaction is not a guarantee. Notes are shared.
- A session identifies an Orbit token, OAuth grant or stdio instance, not a web tab. A handoff requires a live authenticated call and local confirmation. Avoid concurrent handoffs. Revocation cannot recall delivered content. Delete retained copies separately.
- Hooks can receive prompts but do not store raw events or prompts. They match one real workspace and already authorized sources. The selector holds project and optional short native IDs. Activity-only indexing stores matched path hashes. Selecting a conversation does not change tasks, grants or execution paths.
- Temporary `panel.json` credentials alone cannot approve actions. `panel-consent.json` remembers read-only summary consent only, never control, a remote session or an admin key. Control does not automatically share summaries with the model.
- Enter only the eight digits shown by the trusted plugin view into the local terminal or console. The code lasts five minutes and is single-use. The selected view can see sensitive data, manage connections, approve requests and change global permissions. Replacing it, stopping, disconnecting or revoking invalidates control. The last two also forget summary consent.
- Only authorized controls can request the Windows picker. Verify the native path and global mode. Selection is bound to the originating service, view, directory and mode, usable once within two minutes. A switch locks the target, does not take over another service, and creates no browser ticket or summary grant.
- App-only visibility is not authorization. The isolated panel and stdio plugin exchange encrypted messages with temporary keys and request sequencing. Orbit checks the view grant and current project. The host and other local processes must still be trusted. Settings, notes, retained messages, checkpoints and indexes depend on local filesystem permissions and are not encrypted.
- **Turbo allows all authorized clients across projects to run unrestricted host commands, write files, push, restore and test previews without review.** Approved host commands also run with your account rights. Legacy Turbo requires fresh consent.

## Operator responsibilities

Trust the repository, hooks, Git filters, dependencies, local accounts, tools, browser sites and proxy. Avoid administrator privileges. Use a separate limited account or VM for stronger isolation. Approval covers the entire shell line including pipes, redirects and children; it does not freeze script contents. Review modified scripts and avoid secrets. Browser restrictions are not a system firewall; use disposable local test sites only.

Hash checks and per-file replacement cannot guarantee an atomic batch. Check `prepared` or `manual-recovery` entries under `data/<project>/checkpoints` after interruptions. Keep separate backups. Directories, timestamps, ACLs and Git state may differ. Checkpoints contain Base64 originals. Notes and records are not automatically purged. Reviews and screenshots are in memory. Inspect identity, remote and all outgoing commits before pushing; failed commits may leave staged files.

Control TLS and the domain. Forward only MCP, avoid logging headers, codes and bodies, and apply appropriate monitoring and rate limits. If access may have leaked, revoke grants, stop jobs, close forwarding, restart, assess impact and rotate affected credentials.

## Report security issues privately

Use **Report a vulnerability** under Security if available. Otherwise request a private contact in a public issue without disclosing details. Privately include the version or commit, platform, impact and minimal steps with dummy data. Coordinate disclosure first. Never publish credentials, private addresses, personal information, raw logs or project content.
