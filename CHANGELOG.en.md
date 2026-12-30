# Changelog

[Home](README.en.md) · [简体中文](CHANGELOG.md)

## Unreleased

- Adopted [BSD-3-Clause](LICENSE), bilingual user and developer guides, private reporting guidance and archives for earlier designs and test records.
- `npm run setup` prepares Orbit dependencies before the first launch. Disable forwarding without starting the service.
- Separated console pages, styles, workbench responsibilities and server modules. Shared translations and grouped Windows resources. Both entry points, MCP contracts and storage locations remain unchanged.
- Added checks for documentation pairs, local links, commands, assets and the tool catalog.
- Aligned temporary directory grants and MCP note deletion with global permissions, extended `grantId` to code intelligence, image import and checkpoint tools, and added grant caps, overlap checks and external edit verification.
- Improved workspace switching, profile fingerprinting, transient lock recovery, split global conversation storage and externalized diffs, polling caches, configurable console request timeout and unsaved workspace memory draft protection.

## 2.1.0 baseline and upgrade notes

Both launch destinations share projects and reconnection settings. Public MCP forwarding is attempted by default; set `-` first for local only. Workspace switches keep all authorized clients. Permissions are global to `ORBIT_HOME`. Legacy read-only, push, sandbox and command-list preferences no longer decide execution. New installations default to Approval; old Turbo requires confirmation. Stop old instances, copy the URL with `<key>`, pair again and refresh the tool list. See [migration](docs/configuration.en.md) and [permissions](docs/permissions.en.md).

Original records in Chinese: [proposal](docs/archive/designs/antigravity-v2.md) · [workbench](docs/archive/verification/workbench.md) · [desktop and reconnection](docs/archive/verification/reconnection.md). These are not current test results.
