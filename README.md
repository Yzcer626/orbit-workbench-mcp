# Orbit Workbench MCP 2.1

**把 Gemini 网页版与你的本机项目连接起来。** 模型可以读代码、提议多文件改动、运行测试并检查本地网页。你在独立的本机控制台查看差异、批准执行，或把一次修改恢复到之前的状态。

[![Verify](https://github.com/Yzcer626/orbit-workbench-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Yzcer626/orbit-workbench-mcp/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/Node.js-22.18%2B-006d5c)

[2.1 一键启动与重连](docs/V2.1.md) · [v2 使用与验收](docs/V2.md) · [接入 Gemini](docs/GEMINI.md) · [配置与工具](docs/TOOLS.md) · [权限边界](SECURITY.md)

![Orbit 2.0 本机控制台与权限菜单，示例路径，已确认项目极速模式](docs/orbit-v2.png)

**新版本默认逐次审批，并非截图中的极速模式。** 文件审批与验证命令已拆分；连接升级后需支持 `verificationReviewId` 和工作流的 `waiting` 状态。Gemini 网页版和原生智能体是两个独立入口。已用独立只读项目验证 Gemini 公网 OAuth 回跳和重启后免配对调用，见 [2.1 联调记录](docs/V2.1.md)。自己的部署与原生面板仍需按 [验收清单](docs/V2.md) 验证。

**切换界面语言：** 打开「设置 → 显示 → 语言」，可在简体中文和英语之间即时切换。英文界面对应 **Settings → Display → Language**。选择保存在项目外，不会修改项目文件、命令或对话原文。

## 2.1 · 一键打开 Gemini

安装下方依赖后，Windows 双击 **`Orbit-Gemini.cmd`**，或运行 `npm run launch`。默认启动独立只读演示；也可拖入项目文件夹。工作台先启动或复用同配置的 MCP 服务，再在 Antigravity App 内置浏览器打开或复用 Gemini 标签。浏览器自行使用已有登录状态，若过期请手动登录。

- 在「设置 → 一键启动与重连」设置默认项目、标签页复用和自动重连。没有已保存偏好时，一键入口开启重连；常规入口保持原先的临时授权行为。
- Gemini 云端首次仍需配置 [HTTPS 和 OAuth 配对](docs/GEMINI.md)。重启后，在有效期内支持原客户端继续访问或刷新。查看「连接客户端」区分授权已恢复与已收到请求。退出不等于撤销。
- [启动选项、重连有效期、桌面兼容性与实测范围](docs/V2.1.md)。不操作桌面可用 `npm run launch -- --headless`。

## 先跑演示（无需模型或公网）

准备 Node.js 22.18+（建议 24）、Git。浏览器测试需要本机 Edge / Chrome，或运行 `npx playwright-core install chromium` 安装兼容的 Chromium。

```powershell
git clone https://github.com/Yzcer626/orbit-workbench-mcp.git
cd orbit-workbench-mcp
npm ci --ignore-scripts
npm run demo
```

1. 在本机浏览器打开终端打印的 **本机控制台** 完整私密地址（包含 `#` 后面的密钥）。不要把它交给模型。忘记地址可在另一终端运行 `npm run console`。
2. 点 **任务与终端 → 运行预设 → verify → 运行**。在「变更与审批」核对并批准命令，再到「任务与终端」查看退出码。
3. 同样运行 `preview`，打开 `http://127.0.0.1:4320/`，点「加一」。结束后在任务页停止预览。`Ctrl+C` 关闭工作台。

演示项目是首次运行时从 `demo/` 复制的独立副本，不会改写服务源码。Windows 安装好依赖后，**双击 `Orbit.cmd` 启动演示，或把一个可信项目文件夹拖到它上面**。不需要管理员权限。

## 方案 B · 使用 Gemini 网页版

- `npm run gemini` 首次创建专用的**只读**演示副本和 `gemini-demo.json`。它和 `npm run demo` 的可写副本不同，不能同时占用同一组端口。
- Windows 双击 `Orbit-Setup.cmd`，项目路径留空可配置该副本；拖入项目可配置该项目的预设、权限与可选 HTTPS 源。保存不会自动开通公网。按 [接入步骤](docs/GEMINI.md) 自行配置代理和登录、配对。只读试连成功后才按需开放写入、重启、重新授权。
- 在「会话 → 会话来源」授权日志。选择完成的回复可创建独立 Orbit 分支；在新网页对话请求 `handoff_read` 后，在本机预览并批准这一次交接。网页不持有历史库的读取权限。
- `Orbit-Doctor.cmd` 检查依赖、端口、浏览器、沙箱和元数据；`Orbit-Stop.cmd` 请求本机实例停止。自定义端口时将项目目录拖到对应脚本，或传入 `--config` 给 CLI。请另外关闭外部隧道。

## 换成你的项目

```powershell
# 每个目录首次运行时生成独立配置，后续复用
npm run work -- "D:\Projects\my-app"
```

也可以固定默认项目：

```powershell
node src/cli.mjs init "D:\Projects\my-app"
npm start
```

`init` 不覆盖已有配置。没有默认配置时，`npm start` 和 `stdio` 使用演示项目。`npm run doctor` 显示默认配置、工作区和命令可用性。控制台的「连接客户端」会显示当前使用的配置路径。自定义配置可用 `node src/cli.mjs serve --config "D:\profiles\app.json"`。**一个进程只服务一个可信工作区**，配置放在项目之外；不要选择服务自身、用户主目录、盘符根目录或整块代码盘。

## 连接客户端

| 客户端                      | 入口                                   | 认证                                                            |
| --------------------------- | -------------------------------------- | --------------------------------------------------------------- |
| 本机支持 HTTP 的 MCP 客户端 | `http://127.0.0.1:4318/mcp`            | 「连接客户端」生成临时令牌，使用 `Authorization: Bearer <令牌>` |
| 支持 stdio 的客户端         | 用 `node` 直接启动 `src/cli.mjs stdio` | 由本地客户端启动进程，审批仍在浏览器内完成                      |
| Gemini 网页版               | 自己控制的 HTTPS 域名 + `/mcp`         | [OAuth、配对与反向代理步骤](docs/GEMINI.md)                     |

`4317` 是本机控制台，**绝不能放到公网**。`4318` 是带身份验证的 MCP / OAuth 服务。两者默认都只绑定 `127.0.0.1`。本项目不会自动开启隧道、登录 Google 或安装常驻服务。

### 试试这样的任务

> 先用 project_info 和 list_files 了解项目，读取 counter.mjs 和测试。把每次加一改成加二，更新页面文案和测试。用一次 propose_changes 提交整个变更，verify 设为 verify。我批准后，查询任务结果。再运行 preview，用 browser_test 点击 #plus，验证 #score 包含 2，保存测试报告，最后停止预览。不要假设待审批意味着完成。

## 已实现的开发能力（25 个 MCP 工具）

- **理解项目**：过滤目录、按行读取、同时读多个文件、RE2 正则搜索、图片读取、JS/TS 符号、定义、引用、悬停、补全和诊断。
- **编辑与恢复**：批量新建、精确替换、整文件更新、移动、更名、删除。修改前核对散列值，批准后保存本地检查点。恢复也是一次有预览、可撤回的修改。
- **运行与验证**：本机配置的命令、依赖安装、测试、构建、开发服务器、串行工作流、至多 4 个并发任务、日志、超时与停止。文件批准后按当前策略单独判断验证命令。
- **浏览器 QA**：独立临时浏览器上下文，桌面或移动视口，CSS 交互、断言、截图、无障碍快照、控制台和网络摘要。只允许配置中的本机预览地址。
- **Git**：状态、历史、分支、差异、指定文件提交、新建/切换分支、快进合并、可选推送至 `origin`。默认不允许推送。
- **跨会话协作**：计划、任务清单、记忆、验收报告；读取项目规则与技能文档；3 个 MCP prompts 和项目信息资源。

这是独立的 MCP 服务，附带可选的 Antigravity 只读面板适配器，不是 Google 产品或模型代理。**不替换原生模型、不转移额度、不代为操作登录或自动调度原生 Agent。** 模型是否使用各工具、是否能展示图像取决于客户端。命令和浏览器操作也不是针对恶意代码的安全沙箱。

## 开发与测试

```powershell
npm run check
npm test
# 同时验证真实浏览器交互（需要可用的浏览器）
$env:ORBIT_BROWSER_TEST = '1'
npm test
```

测试使用临时工作区、官方 MCP 客户端、一次性 OAuth 测试授权、本机 Git 仓库和本机页面；不会访问你的 Google 账号或向 GitHub 推送。详细约束见 [安全说明](SECURITY.md)。
