# 接入 Gemini 网页版

请先运行演示并确认本机控制台能正常审批。**GitHub 发布的是代码，不是你的 MCP 服务**。Gemini 云端不能直接访问 `127.0.0.1`；需要一个你控制的公网 HTTPS 域名和支持自定义应用的账号。是否开放、菜单名称和使用限制以 Google 账号页面为准。

## 1. 准备独立配置

在仓库目录执行（示例路径请替换）：

```powershell
node src/cli.mjs init "D:\Projects\my-app" --config "$env:LOCALAPPDATA\OrbitWorkbench\gemini.json"
notepad "$env:LOCALAPPDATA\OrbitWorkbench\gemini.json"
```

保留配置中的 `root` 等字段，更新以下字段。建议第一次只读联调；完成后再按需设置 `readOnly: false` 并重启。`publicOrigin` 必须是精确 HTTPS 源，不能包含 `/mcp`、路径、末尾 `/` 或查询参数。

```json
{
  "publicOrigin": "https://your-mcp.example.org",
  "readOnly": true,
  "allowPush": false,
  "ignore": ["private/", "customers/", "internal-data/**"]
}
```

```powershell
node src/cli.mjs serve --config "$env:LOCALAPPDATA\OrbitWorkbench\gemini.json"
```

只想先用示例？可以从 `npm run demo` 打印的 `demo.json` 复制到上述独立配置文件中，再设置自己的域名。请勿并行启动占用相同端口的两个实例。

## 2. 只代理 MCP 端口

将**独立 HTTPS 子域名的根路径**反向代理至 `http://127.0.0.1:4318`。须转发 `Authorization`、`Accept`、`Content-Type`、MCP 协议头、请求方法和完整路径。代理上游 Host 应为配置的域名，或者 `127.0.0.1:4318`。不要在 OAuth 路由前插入网页登录、验证码或缓存。**不要转发 4317、开发服务器端口或文件系统**。

例如，已有 HTTPS 反向代理时，Caddy 可配置为：

```text
your-mcp.example.org {
    reverse_proxy 127.0.0.1:4318
}
```

如果你已经使用 Tailscale 并了解公开访问的影响，也可手动使用 [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) 为 **4318** 提供 HTTPS，使用它显示的实际 HTTPS 源配置 `publicOrigin`，重启工作台。不要使用只在私网可见的 Serve 地址。部署方式由你自行决定，仓库不包含自动开公网的脚本。

验证这些 URL（替换域名）：

```powershell
curl.exe -i https://your-mcp.example.org/health
curl.exe -i https://your-mcp.example.org/.well-known/oauth-protected-resource/mcp
curl.exe -i https://your-mcp.example.org/.well-known/oauth-authorization-server
curl.exe -i -X POST https://your-mcp.example.org/mcp
```

前三个应返回 200，元数据应显示正确的**外部 HTTPS 地址**。最后一个未带令牌，预期为 401 并包含资源元数据地址。代理必须支持 `/register`、`/authorize`、`/consent`、`/token`、`/revoke`、`/.well-known/*` 及 `/mcp`，不能只转发 `/mcp`。

## 3. 在 Gemini 配对

1. 本机浏览器打开终端给出的 **Console 私密链接**，点击「连接客户端」。
2. 按 [Google 的开发者模式指南](https://developers.google.com/connected-apps/mcp/dev-mode/usage) 在 Gemini 网页版启用 Gemini Apps Developer Mode，添加自定义 MCP 应用。填入 `https://your-mcp.example.org/mcp`，选择动态客户端注册（DCR），不要填写 GitHub、Google 或其他服务的凭据。
3. 仅在**你刚发起**的连接中，核对浏览器地址为自己的域名、回调为 Google 官方地址。在本机工作台生成一次性配对码，5 分钟内把它输入 Orbit 的授权页。不要发给 Gemini 聊天窗口或他人。
4. 保存应用，先让 Gemini 调用 `project_info` 和 `list_files`。需要写入时关闭只读模式，重启后重新连接。审批可在本机「审批收件箱」查看。远程客户端不能自行批准。

## 常见问题

- **没有入口**：先核对 [Google 账号与地区要求](https://support.google.com/gemini/answer/17209137)。工作台不能给账号开通功能。
- **初始请求 401**：这是 OAuth 发现的一部分。一直失败时，核对元数据域名、HTTPS、系统时间、代理头、开发者模式事件日志与 DCR 设置。
- **授权页回调不匹配**：仅接受 [Google 官方列出的 OAuth 回调域](https://developers.google.com/connected-apps/mcp/oauth) 下的 `/a/` 或 `/r/` 路径，不要放宽到任意地址。
- **工具显示待审批**：批准后让客户端用同一 ID 调 `review_status`，再按 `jobId` 调 `job_logs`。超过 10 分钟请求会失效；可用 `review_list` 找回当前进程的请求。
- **重启或令牌过期**：注册、授权、任务和截图只在进程内。访问令牌最多 1 小时，刷新授权最多 24 小时；重启后可能需在 Gemini 移除旧连接再重新注册。控制台「撤销全部授权」可立即停止原有令牌的新请求，但不会自动终止已经批准的进程，需单独停止。
- **用完关闭**：先停止任务，断开 Gemini，关闭公网代理，再 `Ctrl+C` 停止本机服务。

本仓库测试覆盖本地模拟的 DCR、S256 PKCE、配对、刷新、撤销和实际 MCP 请求；它们不能替代你的公网域名与真实 Google 账号联调。
