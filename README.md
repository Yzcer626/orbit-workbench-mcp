<p align="center">
  <img src="ui/assets/orbit.svg" width="84" height="84" alt="Orbit Workbench MCP" />
</p>
<h1 align="center">Orbit Workbench MCP</h1>
<p align="center">
  <strong>让 Gemini 等支持 MCP 的网页 AI 直接修改本机代码，并由你在本地审查每一处变更。</strong>
</p>
<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md" lang="en">English</a>
</p>
<p align="center">
  <a href="https://github.com/Yzcer626/orbit-workbench-mcp/actions/workflows/ci.yml"><img src="https://github.com/Yzcer626/orbit-workbench-mcp/actions/workflows/ci.yml/badge.svg" alt="持续集成" /></a>
  <img src="https://img.shields.io/badge/Orbit-2.1-6556cf" alt="Orbit 2.1" />
  <img src="https://img.shields.io/badge/Node.js-22.18%2B-006d5c" alt="Node.js 22.18+" />
</p>
<p align="center">
  <a href="#快速启动">快速启动</a> · <a href="#连接-gemini">连接 Gemini</a> · <a href="#全局权限">全局权限</a> · <a href="#开发与测试">开发与测试</a>
</p>

Orbit Workbench MCP 是运行在本机的 **Model Context Protocol (MCP) 服务器**与 AI 编程工作台，**让 Gemini 网页版等支持 MCP 的网页 AI 直接读写并修改你的本机代码仓库**。无需反复复制粘贴，网页 AI 即可读取项目、提议多文件 Diff 修改、运行终端与 Git 命令，并通过 Playwright 检查本地页面；**默认由你在本机控制台逐项审批**，随时拒绝请求或从检查点一键恢复文件。

## 快速启动

前置要求：**Node.js 22.18+（含 npm）**。克隆仓库（或下载并解压项目），在仓库根目录运行启动命令，或在 Windows 上直接双击对应脚本：

```bash
git clone https://github.com/Yzcer626/orbit-workbench-mcp.git
cd orbit-workbench-mcp
npm run browser
```

- **系统浏览器** · 打开网页控制台和 Gemini。<br />
  `Orbit-Browser.cmd` 或 `npm run browser`
- **Antigravity（Windows）** · 在 App 内打开 [Orbit 插件](docs/antigravity.md) 和 Gemini。<br />
  `Orbit-Antigravity.cmd` 或 `npm run antigravity`

两个入口都会自动准备 Orbit 的依赖，启动或复用相同配置的服务。

> **默认尝试开启公网 MCP。** Orbit 通过 Tailscale Funnel 转发需身份验证的 MCP 服务，已有自备代理或仅本机配置优先。Windows 首次使用时按提示确认安装、登录和 Funnel 授权。**绝不要公开控制台、分享私密链接或终端截图。**
>
> **只在本机使用？** 首次启动前，运行 `npm run setup`，选择项目，在 HTTPS 源处输入 `-`，输入 `YES` 保存。之后启动同一项目。[网络配置](docs/configuration.md)

- **先试用**：首次不指定项目，会打开独立的计数器演示副本。查看本机控制台不需要登录。切换语言：**设置 → 显示 → 语言**。
- **打开自己的项目**：把可信文件夹拖到任一脚本上，或在命令末尾加 `-- "D:\Projects\my-app"`。Orbit 在项目外保存配置，不会自动安装目标项目的依赖或运行它的脚本。
- **下次直接打开**：在「设置 → 一键启动与重连」点「设为默认项目」。两个入口共用默认项目、权限和重连设置，不必先停服务。
- **停止工作台**：保留首次启动的终端。在「设置 → 工作台维护」点「停止工作台」或在原终端按 `Ctrl+C`，会结束服务、运行中的任务和 Orbit 启动的转发。只关网页不会停止服务，停止服务也不等于撤销授权。

## 连接 Gemini

打开 Gemini 网页不等于授权。首次配对需要可访问的公网 HTTPS 地址，以及支持添加自定义应用的 Gemini 账号。

1. 在「概览 → 连接客户端」确认「公网转发已开启」（自备代理请核对域名）。复制完整的 **HTTPS MCP 地址**，不要复制浏览器地址栏里的控制台链接。
2. 在「接入方式」开启 **OAuth 登录授权**（默认关闭）。在 Gemini 网页版依次点击 **更多 → 自定义 → 关联应用 → +自定义**，粘贴 MCP 地址并选择动态客户端注册（DCR）。
3. 只处理自己刚发起的连接。核对域名和 Google 回调地址，在控制台生成一次性配对码，5 分钟内输入 **Orbit 授权页**。不要发到聊天窗口或交给他人。
4. 让 Gemini 调用 `project_info` 核对项目，再调用 `list_files`，在「变更与审批」核对目录请求。配对后可关闭 OAuth 登录授权，不影响已有授权的调用和刷新。

[配对与反向代理](docs/gemini-setup.md) · [连接排错](docs/troubleshooting.md) · [本机客户端](docs/mcp-tools.md)

## 全局权限

在底栏或「设置 → 操作权限 → 权限」选择预设。**同一 `ORBIT_HOME` 下的所有项目和会话共用该设置，重启后保留。** 工作区均可读写，无需另开写入开关。切换模式不会自动通过待审请求，也不会停止已有任务。

| 模式             | 执行范围与后果                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **审批（默认）** | 目录与文件读写、命令、Git 操作、恢复和浏览器测试逐次审批。验证命令另审。**获批的命令以本机账户运行，不受沙盒限制。**                       |
| **沙盒**         | 自动读写工作区，命令在 `/workspace` 中运行，禁止联网和外部写入。不能推送、创建外部工作树或访问宿主预览。隔离失败时拒绝执行，不回退到本机。 |
| **工作区**       | 自动读写工作区，命令在 `/workspace` 中运行且禁止修改工作区外的文件；允许联网、推送、创建工作树和访问本机预览。隔离失败时不回退到本机。     |
| **极速**         | 自动读写、执行命令和 Git 操作。**命令以本机账户运行，可联网并修改工作区外的文件。** 仅在信任所有已连接客户端时开启。                       |

**切换工作区前先停止任务。** 点击顶部工作区名称，核对目录后再确认。MCP 地址和授权不变，**所有已连接客户端都将访问新目录**。待审批请求、交接和未完成的配对会取消。

[权限与工作区](docs/permissions.md) · [安全说明](SECURITY.md)

## 开发与测试

- **使用指南**：[启动与停止](docs/getting-started.md) · [Antigravity 与会话交接](docs/antigravity.md) · [配置与升级](docs/configuration.md) · [27 个 MCP 工具](docs/mcp-tools.md)
- **参与开发**：[贡献指南](CONTRIBUTING.md) · [架构](docs/development/architecture.md) · [测试](docs/development/testing.md) · [变更记录](CHANGELOG.md)

Orbit 是独立项目，不是 Google 产品或模型代理。它不替换模型、转移额度、代为登录或自动调度原生 Agent。工具调用与图像展示取决于客户端。请勿把命令或浏览器测试当作运行恶意代码的安全沙盒。

[BSD-3-Clause](LICENSE) · Copyright (c) 2026, Yzcer626
