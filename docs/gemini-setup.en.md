# Connect Gemini on the web

[Home](../README.en.md) · [简体中文](gemini-setup.md)

Use either [launcher](getting-started.en.md). Gemini needs a public HTTPS address and an account supporting custom apps. Neither localhost nor a repository URL works. Opening a browser does not authorize a client.

## 1. Get the HTTPS URL

Orbit attempts Tailscale Funnel by default. On Windows, confirm installation through WinGet if prompted. Otherwise install Tailscale yourself. Sign in and allow Funnel. Headless skips the installer and desktop UI, not forwarding.

Once forwarding is on, copy `https://device.network.ts.net/<key>/mcp` from Connections or the tray. Skip to step 3. Switching workspaces keeps the URL and grants. OAuth sign-in stays off until enabled. Stop Orbit with `npm run stop` or `Ctrl+C` to end its forwarding. Closing a tab does not stop it.

Failures preserve the previous URL. Check login, MagicDNS, Funnel permission and HTTPS port 443. A renamed device or network needs explicit confirmation with `-- --funnel` and fresh pairing. For local-only access enter `-` in `npm run setup`; `auto` restores automatic forwarding. [Configuration](configuration.en.md)

### Your own reverse proxy (optional)

Stop the service. Run `npm run setup`, leave the path blank for the demo or specify a project. Enter an exact HTTPS origin you control without a path, query or trailing slash. Saving does not open a tunnel. For an existing profile keep other fields:

```json
{
  "publicOrigin": "https://your-mcp.example.org",
  "funnel": false,
  "ignore": ["private/", "customers/", "internal-data/**"]
}
```

Restart the same project, specifying `-- --config <file>` if needed. Confirm the address under Connections.

## 2. Forward only the MCP listener

Proxy a dedicated HTTPS subdomain root to the configured loopback MCP port. Preserve methods, paths, authorization, content and MCP headers. Use the configured hostname or loopback host and port upstream. Avoid extra logins, challenges or caching. **Never expose the console (default 4317), development server or filesystem.** Caddy example:

```text
your-mcp.example.org {
    reverse_proxy 127.0.0.1:4318
}
```

Substitute the hostname and key from the console:

```powershell
curl.exe -i https://your-mcp.example.org/health
curl.exe -i https://your-mcp.example.org/.well-known/oauth-protected-resource/KEY/mcp
curl.exe -i https://your-mcp.example.org/.well-known/oauth-authorization-server
curl.exe -i -X POST https://your-mcp.example.org/KEY/mcp
```

Expect three 200s with the correct external HTTPS origin, then a 401 challenge with resource metadata. Forward all OAuth routes, metadata and `/<key>/mcp`. Legacy `/mcp` returns 404.

## 3. Pair in Gemini

1. In **Dashboard → Connections**, check for **Public forwarding on** or verify your own proxy domain. Copy the complete **HTTPS MCP URL**, not the console URL in your browser’s address bar.
2. Under **Connection methods**, enable **OAuth sign-in** (off by default). In the Gemini web app, go to **More → Customize → Connected apps → + Custom**. Paste the MCP URL and select dynamic client registration (DCR). Do not enter credentials for GitHub, Google or any other service.
3. Only approve a connection you just initiated. Check your domain and the Google callback URL. Generate a one-time pairing code in the console and enter it on **Orbit’s consent page** within five minutes. Never send it in chat or share it with anyone.
4. Ask Gemini to call `project_info` to confirm the project, then `list_files`. Review the directory request in **Changes**. After pairing, you can turn OAuth sign-in off. Existing clients can still make requests and refresh their tokens.

[Troubleshooting](troubleshooting.en.md) · [Acceptance criteria](development/testing.en.md)
