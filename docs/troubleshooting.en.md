# Troubleshooting by symptom

[Home](../README.en.md) · [简体中文](troubleshooting.md)

## Launch and workspace

- **No console:** keep the initial terminal open. Open the full private URL including `#` in a trusted local browser. Check Node.js 22.18+, npm and network access. Retry the launcher or run `npm ci --ignore-scripts` in Orbit's directory.
- **Multiple Antigravity processes in Task Manager:** a single window can have separate rendering, GPU and plugin processes. Orbit reuses the only App window in your Windows session. If the App is running but its window is not ready, Orbit waits up to 24 seconds instead of starting it again. If it times out, bring up the Antigravity window and retry.
- **No plugin tab:** use the Windows App, not the IDE. [Load the plugin](antigravity.en.md), enable hooks and restart its MCP server. The console connects automatically. If it still asks for a plugin code, stop the old service and run the App launcher again.
- **Conversation folder did not switch:** open Orbit from the conversation side pane in a single App window. Global, unknown and multi-folder contexts do not select a folder. Use the workspace name to switch manually.
- **Can't switch:** stop active jobs. Confirm which service holds the target folder before stopping it. Every authorized client follows the switch.
- **Sandbox or Workspace mode unavailable:** run Doctor and check the [Linux or default WSL 2 prerequisites](permissions.en.md). Orbit does not fall back to the host.
- **Still running after closing a tab:** use `Ctrl+C` in the original terminal or `npm run stop` with the right profile. Revoke first to disconnect permanently. Stop your own proxy separately.

## Gemini, approvals and reconnection

- **No forwarding:** check Tailscale sign-in, MagicDNS, HTTPS 443 and Funnel approval. Restart the same profile. A renamed device needs an explicit domain change and pairing. [Setup](gemini-setup.en.md)
- **No custom apps:** check account and region availability. Orbit cannot enable this feature.
- **401:** normal during discovery. If persistent, check the origin, clock, proxy headers, Gemini event log and DCR selection.
- **Forbidden on consent or invalid pairing:** close the failed page. Do not resubmit. Verify the domain, start a fresh connection from Gemini and use a fresh code from the current console within five minutes. Preserve the strict origin policy and same-origin headers. Wait for the redirect or click Continue rather than going back. Never share a consent URL or code.
- **Callback mismatch:** use only the supported Google callback domains and paths. Do not relax validation.
- **Pending:** approve locally, then poll `review_status` with the same ID. For verification follow `verificationReviewId` separately or use `jobId` with `job_logs` when already started. Requests expire after ten minutes. `review_list` can recover a recent ID.
- **After restart:** check [reconnection](configuration.en.md). Expired access tokens require client refresh. Changed configurations or expired grants may require registering the app again. Revocation blocks new requests, not running jobs.

Run `npm run doctor` with the same profile. Redact private data before [reporting](../SECURITY.en.md).
