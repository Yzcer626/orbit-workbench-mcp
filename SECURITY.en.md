# Security boundaries and reporting

[Home](README.en.md) · [简体中文](SECURITY.md)

Orbit is for **one user on a trusted computer, one active workspace per service**. It is not a multi-tenant server or a place to run untrusted code.

## Defaults

- Two loopback listeners separate the console from MCP. Never expose the console on a network. Its random per-process key is held in tab session storage and locally in `console-<port>.txt`. Keep URLs, screenshots, codes and tokens private.
- HTTP uses bearer authorization. Local tokens last up to eight hours and cannot be issued with an HTTPS `publicOrigin`. OAuth uses dynamic registration, supported Google redirects only, PKCE S256, one-time local pairing and short-lived codes. It is not a general identity provider.
- The launch profile's `data/<projectId>/credentials.json` holds a random seed. `endpoint.json` contains `mcpPath`, addresses and `oauthEnabled`. Never share or commit them. A private path is not authentication. Sign-in defaults off: this blocks new registrations, authorization, pairing and code exchange, not existing access, refresh or revocation.
- Both launchers, **including headless**, attempt internet forwarding of the authenticated MCP/OAuth port via Tailscale Funnel by default. For local-only use set the HTTPS origin to `-` in `npm run setup` first. Stopping Orbit ends its own forwarding, not other proxies or your Tailscale session.
- Authorized clients share notes, job logs and reports. The global policy covers file reads, writes, restores, Git, jobs, temporary directory grants (`grantId`) and MCP note deletion (`workspace_note_delete` / `global_note_delete`). In Approval mode only the requesting session receives an approved read. Saving notes, checking status and stopping jobs need no extra approval. Temporary directory grants are capped at 10 active entries, deduplicated per root, and blocked from overlapping the Orbit installation directory. Handoffs need separate authorization. Workspace MCP cannot approve, change policy or switch directories.
- File tools check path components, links, hard links, nested repositories, Windows devices and data streams, and reject common credential files. Ignore rules, dependency and build filters limit discovery, not explicit access. They do not constrain shell commands.
- Sandbox and Workspace modes use Linux or WSL 2 bubblewrap for commands and workspace Git, with writable `/workspace` and temporary space, read-only system tools and isolated processes. Unsafe mounts, links, special files or failed checks prevent execution, with no host fallback. Sandbox also isolates networking and blocks Git push, external worktrees and host previews. Workspace shares the network namespace with minimal read-only DNS/TLS `/etc` mounts (never `/etc/passwd`) and allows pushes, local previews and console-initiated worktrees. The workspace can still be damaged or contain unsafe scripts. Orbit state remains on the host.
- **Grants follow the service, not a folder. Opening the local plugin in a conversation can switch that service and all its clients to a new folder.** The destination’s grants are not inherited. Running jobs block switching. Orbit asks before discarding pending reviews, handoffs or unfinished pairing, opening the Orbit installation tree, or switching while active clients have Sandbox, Workspace or Turbo access.

## Launch and reconnection

- Reconnection defaults on for new launcher profiles. Changing the setting revokes old grants. Revoke before stopping for a permanent disconnect. Stop running jobs separately. [Lifetimes and rotation](docs/configuration.en.md)
- `data/<projectId>/grants.json` stores credential digests and unencrypted metadata, updated atomically. Profile mismatch or invalid records prevent restoration. Never sync or restore this file. Local account access remains trusted. Admin capability, pairing and handoffs do not persist. Global permissions persist separately and also apply to restored clients.
- Launchers and setup install missing or mismatched dependencies in Orbit only, using the lockfile with lifecycle scripts disabled. Obtain Orbit from a trusted source.
- Only local UI and CLI actions launch desktop views. The browser launcher exchanges a single-use URL fragment ticket within 60 seconds via same-origin POST. The App does not create a web ticket. Its Windows helper checks the host signature and uses UI Automation, not browser profiles, remote debugging, passwords, cookies or login forms. Use headless to select a trusted browser yourself.

## Plugin and handoff boundaries

- Authorize logs separately from plugin access. Directory grants include future matching files; prefer one file when in doubt. Do not open the log folder as a project. Redaction covers common tokens, PEM blocks, `api_key=`/`password=`/`secret=`/`token=`/`cookie=` pairs and URL `#key` fragments, but is not a guarantee; review all text before sharing. Notes are shared.
- A session identifies an Orbit token, OAuth grant or stdio instance, not a web tab. A handoff requires a live authenticated call and local confirmation. Avoid concurrent handoffs. Revocation cannot recall delivered content. Delete retained copies separately.
- **Trust the local Antigravity host and readers of the plugin UI resource.** Installed plugin views can read sensitive content, manage connections, approve actions and change global permissions without per-tab pairing. Disable the plugin or stop Orbit to stop using it. Revoking client grants does not close local consoles.
- On open, Orbit reads the conversation ID from the verified App shell and queries only the matching `workspace_uris` field in the local `conversation_summaries.db`, not message text. Hosts may also provide MCP roots. Only a single local folder is matched automatically. Hooks never store raw events or prompts. `panel-activity.json` holds the latest conversation ID digest, path and time, used only for the same conversation within five minutes. Hooks never switch folders or add sources.
- `panel-<port>.json` contains a temporary local control key rotated on restart or folder change. It is separate from the browser admin key and the model summary key in `panel.json`. Legacy `panel-consent.json` only remembers summary sharing. Opening a view does not share status, logs or handoffs with models.
- Manual switches use a native picker or this service’s visited folders. Each selection binds the view, service, folder and global mode for one use within two minutes. Switching checks real paths and locks, never takes over another service and creates no browser ticket.
- The stdio plugin and view exchange encrypted messages with temporary keys and request sequencing. Tool calls alone cannot obtain control, but a local host reading the UI resource can. Keep the plugin stdio, UI resources and state directory private. The service checks the current project and temporary key. Storage relies on local account permissions and is not encrypted.
- **Turbo allows all authorized clients across projects to run unrestricted host commands, write files, push, restore and test previews without review.** Approved host commands also run with your account rights. Legacy Turbo requires fresh consent.

## Operator responsibilities

Trust the repository, hooks, Git filters, dependencies, local accounts, tools, browser sites and proxy. Avoid administrator privileges. Use a separate limited account or VM for stronger isolation. Approval covers the entire shell line including pipes, redirects and children; it does not freeze script contents. Review modified scripts and avoid secrets. Browser restrictions are not a system firewall; use disposable local test sites only.

Hash checks and per-file replacement cannot guarantee an atomic batch. Check `prepared` or `manual-recovery` entries under `data/<project>/checkpoints` after interruptions. Keep separate backups. Directories, timestamps, ACLs and Git state may differ. Checkpoints contain Base64 originals. Notes and records are not automatically purged. Reviews and screenshots are in memory. Inspect identity, remote and all outgoing commits before pushing; failed commits may leave staged files.

Control TLS and the domain. Forward only MCP, avoid logging headers, codes and bodies, and apply appropriate monitoring and rate limits. If access may have leaked, revoke grants, stop jobs, close forwarding, restart, assess impact and rotate affected credentials.

## Report security issues privately

Use **Report a vulnerability** under Security if available. Otherwise request a private contact in a public issue without disclosing details. Privately include the version or commit, platform, impact and minimal steps with dummy data. Coordinate disclosure first. Never publish credentials, private addresses, personal information, raw logs or project content.
