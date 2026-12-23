# 接入 Gemini 网页版

[首页](../README.md) · [English](gemini-setup.en.md)

先用 **`Orbit-Browser.cmd`（`npm run browser`）或 `Orbit-Antigravity.cmd`（`npm run antigravity`）** 打开工作台。两个入口的 MCP 配置相同，可在「设置 → 一键启动与重连」固定项目。浏览器登录与 Orbit 授权相互独立。详见 [启动和重连](configuration.md)。

Gemini 云端不能直接访问 `127.0.0.1` 或把 GitHub 仓库地址当作 MCP 服务。需要可访问的公网 HTTPS 地址和支持自定义应用的账号。是否开放、菜单名称和使用限制以账号页面为准。

## 1. 获取服务的 HTTPS 地址

**默认自动开启 [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel)**。直接启动即可，不需要单独运行代理或填写域名。

1. Windows 上，Orbit 会按需启动 Tailscale 服务和托盘程序。未安装时会尝试通过 WinGet 打开安装程序。请按提示确认安装、登录并允许 Funnel。其他系统或没有 WinGet 时，请先[安装 Tailscale](https://tailscale.com/download)。`--headless` 可启动服务，但不启动托盘程序、安装软件或打开网页。
2. 看到「概览 → 连接客户端 → 公网转发已开启」后，从控制台或托盘复制 `https://设备名.网络名.ts.net/<key>/mcp`，直接到第 3 步配对。切换工作区后继续使用同一地址和授权，只转发服务实际绑定的 MCP 端口，**不会自动开启 OAuth 登录授权**。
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

选择原来的任一入口重新启动相同项目。自定义配置在命令后加 `-- --config "D:\profiles\gemini.json"`。在控制台「概览 → 连接客户端」核对地址。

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

1. 在本机控制台「概览 → 连接客户端 → 接入方式」开启 **OAuth 登录授权**（默认关闭）。从控制台或 Windows 托盘复制 **完整 MCP 地址**，不要复制浏览器地址栏的控制台私密链接。
2. 在 Gemini 网页版依次点击 **更多 → 自定义 → 关联应用 → +自定义**。粘贴刚才的 `https://域名/<key>/mcp`，选择动态客户端注册（DCR），不要填写 GitHub、Google 或其他服务的凭据。
3. 仅在**你刚发起**的连接中，核对浏览器地址为自己的域名、回调为 Google 官方地址。在本机工作台生成一次性配对码，5 分钟内把它输入 Orbit 的授权页。不要发给 Gemini 聊天窗口或他人。
4. 保存应用，先让 Gemini 调用 `project_info` 和 `list_files`。在审批模式下，列目录和读写文件均需审批。审批可在本机「变更与审批」查看。远程客户端不能自行批准。
5. 配对成功后可关闭 **OAuth 登录授权**。切换立即生效并持久保存，不会撤销已有授权或阻止令牌刷新。要重新注册或配对时再开启。

[排查配对与重连问题](troubleshooting.md) · [开发者验收](development/testing.md)
