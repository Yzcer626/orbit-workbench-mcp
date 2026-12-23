# 接入 Gemini 网页版

先用 **`Orbit-Browser.cmd`（`npm run browser`）或 `Orbit-Antigravity.cmd`（`npm run antigravity`）** 打开工作台。两个入口的 MCP 配置相同，可在「设置 → 一键启动与重连」固定项目。浏览器登录与 Orbit 授权相互独立。详见 [启动和重连](V2.1.md)。

Gemini 云端不能直接访问 `127.0.0.1` 或把 GitHub 仓库地址当作 MCP 服务。需要可访问的公网 HTTPS 地址和支持自定义应用的账号。是否开放、菜单名称和使用限制以账号页面为准。

## 1. 获取服务的 HTTPS 地址

**默认自动开启 [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel)**。直接启动即可，不需要单独运行代理或填写域名。

1. 首次桌面启动时，Windows 如果找不到 Tailscale，会尝试通过 WinGet 打开安装程序。请确认安装，并在 Tailscale 网页完成登录与 Funnel 授权。其他系统或没有 WinGet 时，请先[安装 Tailscale](https://tailscale.com/download)。`--headless` 不安装软件或打开网页。
2. 看到「连接客户端 → 公网转发已开启」后，从控制台或托盘复制 `https://设备名.网络名.ts.net/<key>/mcp`，直接到第 3 步配对。切换工作区后继续使用同一地址和授权，只转发服务实际绑定的 MCP 端口，**不会自动开启 OAuth 登录授权**。
3. 点「停止工作台」、运行 `npm run stop` 或在原终端按 `Ctrl+C`，Orbit 会结束自己的转发，不关闭其他服务。只关闭网页不会停止工作台。下次从任一入口启动同一项目，自动使用保存的域名和同一个项目密钥路径。

**若显示「公网转发未开启」**：本机控制台仍然可用。按提示检查 Tailscale 登录、MagicDNS、Funnel 权限和 HTTPS 443 端口占用后重启工作台。只有 Funnel 确认地址后才会保存 `publicOrigin` 和 `funnel: true`。保留原来的 `ORBIT_HOME`、项目目录和 Tailscale 设备域名；若设备或网络改名，Orbit 会保留原地址而不向新域名转发。确实要换域名时，用原命令追加 `-- --funnel` 确认更换，再重新配对。

**仅本机使用**：在 `npm run setup` 的 HTTPS 源处填 `-` 并保存，或在项目配置中设 `"publicOrigin": ""` 和 `"funnel": false`。填 `auto` 恢复自动配置。修改配置后重新启动。

### 自备反向代理（可选）

先停止对应服务。在仓库目录运行 `npm run setup`，路径留空配置默认演示副本，或直接用 `npm run setup -- "D:\Projects\my-app"` 配置指定项目。核对全局权限和实际 MCP 端口，填写你控制的 HTTPS 源并确认保存。建议先使用审批模式，仅批准必要的请求。**保存配置不会自动开通公网。**

已有自定义配置的用户也可以直接在本机修改对应 JSON 文件。保留 `root` 等字段，按需更新以下字段。`publicOrigin` 必须是精确 HTTPS 源，不能包含 `/mcp`、路径、末尾 `/` 或查询参数。

```json
{
  "publicOrigin": "https://your-mcp.example.org",
  "funnel": false,
  "ignore": ["private/", "customers/", "internal-data/**"]
}
```

选择原来的任一入口重新启动相同项目。自定义配置在命令后加 `-- --config "D:\profiles\gemini.json"`。在控制台「连接客户端」核对地址。

## 2. 只代理 MCP 端口

将**独立 HTTPS 子域名的根路径**反向代理至本机 MCP 端口（示例 `http://127.0.0.1:4318`，端口以实际配置为准）。须转发 `Authorization`、`Accept`、`Content-Type`、MCP 协议头、请求方法和完整路径。代理上游 Host 应为配置的域名，或者 `127.0.0.1:4318`（按实际端口替换）。不要在 OAuth 路由前插入网页登录、验证码或缓存。**不要转发控制台端口（默认 4317）、开发服务器端口或文件系统**。

例如，已有 HTTPS 反向代理时，Caddy 可配置为：

```text
your-mcp.example.org {
    reverse_proxy 127.0.0.1:4318
}
```

验证这些 URL（将域名和 `KEY` 替换成控制台显示的实际值）：

```powershell
curl.exe -i https://your-mcp.example.org/health
curl.exe -i https://your-mcp.example.org/.well-known/oauth-protected-resource/KEY/mcp
curl.exe -i https://your-mcp.example.org/.well-known/oauth-authorization-server
curl.exe -i -X POST https://your-mcp.example.org/KEY/mcp
```

前三个应返回 200，元数据应显示正确的**外部 HTTPS 地址**。最后一个未带令牌，预期为 401 并包含资源元数据地址。代理必须支持 `/register`、`/authorize`、`/consent`、`/token`、`/revoke`、`/.well-known/*` 及 `/<key>/mcp`。旧 `/mcp` 返回 404。

## 3. 在 Gemini 配对

1. 在本机控制台「连接客户端 → 接入方式」开启 **OAuth 登录授权**（默认关闭）。从控制台或 Windows 托盘复制 **完整 MCP 地址**，不要复制浏览器地址栏的控制台私密链接。
2. 按 [Google 的开发者模式指南](https://developers.google.com/connected-apps/mcp/dev-mode/usage) 在 Gemini 网页版启用 Gemini Apps Developer Mode，添加自定义 MCP 应用。粘贴刚才的 `https://域名/<key>/mcp`，选择动态客户端注册（DCR），不要填写 GitHub、Google 或其他服务的凭据。
3. 仅在**你刚发起**的连接中，核对浏览器地址为自己的域名、回调为 Google 官方地址。在本机工作台生成一次性配对码，5 分钟内把它输入 Orbit 的授权页。不要发给 Gemini 聊天窗口或他人。
4. 保存应用，先让 Gemini 调用 `project_info` 和 `list_files`。在审批模式下，列目录和读写文件均需审批。审批可在本机「变更与审批」查看。远程客户端不能自行批准。
5. 配对成功后可关闭 **OAuth 登录授权**。切换立即生效并持久保存，不会撤销已有授权或阻止令牌刷新。要重新注册或配对时再开启。

## 4. 真实账号回跳与重连验收

先确认账号能在 [Gemini 开发者模式](https://developers.google.com/connected-apps/mcp/dev-mode/usage) 新建自定义应用。使用 Orbit 生成的**独立演示副本**并开启重连，保持全局审批，不批准推送、命令或预览。只允许一个客户端、一次配对；不要同时跑本机 SDK 客户端。经本人确认后，仅代理该副本的 MCP 端口，重启期间保持同一个 HTTPS 源。

在与服务相同的 `ORBIT_HOME` 下，配对前、首次调用后、重启后和刷新后分别运行以下命令。**重启前先记下结果**，事件不会写入磁盘。

```powershell
npm run check:gemini -- --config <演示配置路径>
```

省略 `--config` 时检查 `gemini-demo.json`。命令验证本机服务与配置匹配，匿名检查入口的健康状态、资源和授权元数据、`/<key>/mcp` 的 401 质询，不跟随重定向，不创建隧道或代替 Gemini 授权。退出码 `1` 表示检查失败；`2` 表示仅回环、重连未开启或运行实例不支持验收记录；`0` **仅表示 HTTPS 预检通过**，不表明 Google 已发起请求。

| 环节           | 必须同时观察到的证据                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 回跳与首次调用 | 本人完成配对并在 Gemini 保存应用，在新聊天中选中该应用，要求实际调用 `project_info` 并返回 `projectId`、`permissions.mode`。核对 Gemini 事件日志和本机同一 `client` 的 `registered → redirect → authorization_code → project_info`。仅发出回跳页面或 303 不算成功。 |
| 重启免配对     | 重启 Orbit，**不重新授权**，再次让 Gemini 调用。核对同一项目和客户端、`authorized: 1`、`restored: 1`，以及 `project_info` 的 `restored: true`。仅 `restored` 或收到 HTTP POST 不算。                                                                                |
| 自动刷新       | 保持服务运行，等客户端主动刷新或到 `accessExpiresAt` 之后再次发起调用。核对本进程同一 `grant` 的 `refresh_token` 和之后 `project_info` 的 `refreshedHere: true`。只复用未过期的旧令牌不算刷新。                                                                     |

`evidence` 仅含近期 64 条进程内事件，通过私密本机管理接口读取。`client` 是注册标识的短摘要，`grant` 是进程内编号，不能证明 Google 身份。`redirect` 表示已返回自动跳转页（`via: page`）或 303，并不表示 Google 已完成授权。`token_rejected` 表示令牌端点返回错误，仅附 HTTP 状态码、处理阶段和认证方式分类。未知客户端不附标识。不记录账号、请求正文、回调参数、凭据或工具输出。必须对照本人在 Gemini 的操作和结果，不可从本地测试推断云端验收通过。验收后断开测试应用、撤销授权并关闭公网入口。

## 常见问题

- **没有入口**：先核对 [Google 账号与地区要求](https://support.google.com/gemini/answer/17209137)。工作台不能给账号开通功能。
- **初始请求 401**：这是 OAuth 发现的一部分。一直失败时，核对元数据域名、HTTPS、系统时间、代理头、开发者模式事件日志与 DCR 设置。
- **提交配对码后 `/consent` 显示 `Forbidden`**：关闭失败页，不要刷新重发。从 Gemini 重新发起连接，若临时域名已换，先更新 MCP 地址并重新注册。用当前实例的本机控制台生成新码，授权页和配对码都应在 5 分钟内使用。若仍失败，检查 `/authorize` 页面是否保留 `Referrer-Policy: strict-origin`，代理是否保留同源 `Origin`。不要放行 `Origin: null` 或把配对码发到聊天里。
- **提交后回到授权页或提示配对无效**：配对码只能使用一次。看到「配对码已验证」时等待跳转，若未跳转，点「继续返回 Gemini」，不要后退重填。先在 Gemini 查看是否已连接；若仍未连接，从 Gemini 重新发起授权，用当前控制台生成新码。不要分享含授权参数的完整地址。
- **授权页回调不匹配**：仅接受 [Google 官方列出的 OAuth 回调域](https://developers.google.com/connected-apps/mcp/oauth) 下的 `/a/` 或 `/r/` 路径，不要放宽到任意地址。
- **工具显示待审批**：批准后让客户端用同一 ID 调 `review_status`，写入后的 `verifyCommand` 也按全局权限执行。审批模式下用 `verificationReviewId` 跟踪第二次审批，沙盒或极速模式下直接按 `jobId` 调 `job_logs`。超过 10 分钟请求会失效；可用 `review_list` 找回当前进程的请求。
- **重启或令牌过期**：开启自动重连后，有效的授权记录可以跨重启使用。访问令牌最长 1 小时，客户端可在授权有效期内刷新；关闭时重启失效。若更换配置、授权失效或客户端不支持刷新，请在 Gemini 重新连接，必要时移除旧连接再注册。控制台「撤销全部授权」可立即停止原有令牌的新请求，但不会自动终止已经批准的进程，需单独停止。
- **用完关闭**：停止任务，再 `Ctrl+C` 退出；自备代理需另外关闭。若不希望下次复用，请在退出前先撤销全部授权并断开 Gemini。

本仓库测试覆盖本地模拟的 DCR、S256 PKCE、配对、刷新、撤销和实际 MCP 请求；它们不能替代你的公网域名与真实 Google 账号联调。
