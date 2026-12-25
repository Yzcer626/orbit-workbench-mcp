# First launch and returning to a project

[Home](../README.en.md) · [简体中文](getting-started.md)

Install Node.js 22.18+ with npm. Pick one entry; the command and the Windows shortcut do the same thing:

- **Default browser** · Open the web console and Gemini.<br />
  `Orbit-Browser.cmd` or `npm run browser`
- **Antigravity (Windows)** · Open the [Orbit plugin](antigravity.en.md) and Gemini inside the app.<br />
  `Orbit-Antigravity.cmd` or `npm run antigravity`

Orbit installs missing or mismatched runtime dependencies from its lockfile with lifecycle scripts disabled and reuses a matching service. The App focuses Orbit and tries its built-in browser even if the plugin isn't ready, without falling back to an external browser.

**Both entries try to publish the authenticated MCP/OAuth listener, never the console.** For local-only use run `npm run setup` first, enter `-` for the HTTPS origin and `YES` to save. Never share terminal screenshots, console links or pairing codes.

## Pick a workspace and confirm connectivity

- **Try it first.** Launch without a project on first use to get an isolated copy of the counter demo. The local console needs no sign-in. Switch to English under **设置 → 显示 → 语言 → English** (Settings → Display → Language).
- **Open your project.** Drop a trusted folder onto either launcher or append `-- "D:\Projects\my-app"` to either command. Orbit stores its configuration outside the project. It does not automatically install your project’s dependencies or run its scripts.
- **Return to it next time.** Choose **Settings → One-click launch & reconnection → Set as default**. Both launchers share the default project, permissions and reconnection settings. You can switch launchers without stopping the service.

The [plugin console](antigravity.en.md) connects and follows the conversation workspace without a code. Browser sign-in and MCP authorization remain separate. Follow [Gemini setup](gemini-setup.en.md), ask for `project_info` and compare its result with the project and request status in the console. Use a new private link after restarting. [Arguments, upgrades and reconnection](configuration.en.md)

## Edit and verify

Check that the demo copy is open and the bottom bar says **Approval mode**. Send this prompt to your connected client:

> Read `counter.mjs`, the page and the tests. Make the counter increment by two instead of one. Submit the code, button label and test updates together with `propose_changes`. Set `verifyCommand` to `node --test counter.test.mjs`. Wait for me to approve the edit and the test separately. Check the exit code before reporting the result. A pending request is not a completed task.

![Orbit Changes showing the counter diff, the proposed test command, and the Approve once and Deny buttons](assets/approval-en.png)

**Review the diff, then the command.** After you approve the edit, Orbit saves a local checkpoint and requests approval for the test. Denying the test does not undo the edit. To reverse it, preview a restore under **History → Checkpoints**. Orbit blocks a restore that would overwrite newer edits.

> Start `node preview.mjs` with `job_start`. When the preview is ready, use `browser_test` to open `http://127.0.0.1:4320/`, click `#plus` and check that `#score` shows 2. Save a test report, then stop the preview.

**Dashboard** shows pending requests and running jobs. **Task monitor** shows logs and exit codes and lets you stop jobs started by Orbit. Review browser actions under **Changes → Browser QA** and find results in **Conversations → Notes & reports**.

Hover over ⓘ, tap it or focus it with `Tab` for help. Press `Esc` to dismiss. Confirmation dialogs explain the consequences directly.

**Tip:** When available, you can use the web client's Agent mode or Task mode instead of harness `goal` and `schedule` commands.

## Language

The console defaults to Simplified Chinese. Changing the language preserves session, theme and permissions. Only the local web or plugin console can set `preferences.json` under `ORBIT_HOME`. Consent, CLI and diagnostics follow this preference. The plugin otherwise follows its host language. Translations are under `shared/i18n/`. Paths, commands, output, diffs and user messages stay verbatim. Preview, export and handoff share the same Markdown.

## Stop and troubleshoot

**Stop Orbit.** Keep the original terminal open. Use **Settings → Maintenance → Stop workbench** or press `Ctrl+C` in that terminal to stop the service, its jobs and any forwarding it started. Closing a tab doesn’t stop Orbit. Stopping Orbit doesn’t revoke grants. Stop your proxy separately. Use `npm run doctor -- --config <file>` for diagnostics and `npm run stop -- --config <file>` to stop the corresponding service. [Troubleshooting](troubleshooting.en.md)
