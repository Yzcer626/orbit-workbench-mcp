# Orbit Workbench MCP

**一个面向 Gemini 和通用 MCP 客户端的本地开发工作台。** 模型可以读代码、提议多文件改动、运行测试并检查本地网页。你在独立的中文控制台查看差异、批准执行，或把一次修改恢复到之前的状态。

[![Verify](https://github.com/Yzcer626/orbit-workbench-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Yzcer626/orbit-workbench-mcp/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/Node.js-22.18%2B-006d5c)

[接入 Gemini](docs/GEMINI.md) · [配置与工具](docs/TOOLS.md) · [权限边界](SECURITY.md)

![Orbit 审批台，使用示例项目名与路径](docs/review.png)

## 先跑演示（无需模型或公网）

准备 Node.js 22.18+（建议 24）、Git。浏览器测试需要本机 Edge / Chrome，或运行 `npx playwright-core install chromium` 安装兼容的 Chromium。

```powershell
git clone https://github.com/Yzcer626/orbit-workbench-mcp.git
cd orbit-workbench-mcp
npm ci --ignore-scripts
npm run demo
```

1. 在本机浏览器打开终端打印的 **Console** 完整私密地址（包含 `#` 后面的密钥）。不要把它交给模型。忘记地址可在另一终端运行 `npm run console`。
2. 点 **运行任务 → verify → 提交审批**。回到收件箱，检查并批准命令。再次打开运行任务，查看单元测试结果。
3. 同样运行 `preview`，打开 `http://127.0.0.1:4320/`，点「加一」。结束后在任务页停止预览。`Ctrl+C` 关闭工作台。

演示项目是首次运行时从 `demo/` 复制的独立副本，不会改写服务源码。Windows 安装好依赖后，**双击 `Orbit.cmd` 启动演示，或把一个可信项目文件夹拖到它上面**。不需要管理员权限。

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

## 已实现的开发能力（24 个 MCP 工具）

- **理解项目**：过滤目录、按行读取、同时读多个文件、RE2 正则搜索、图片读取、JS/TS 符号、定义、引用、悬停、补全和诊断。
- **编辑与恢复**：批量新建、精确替换、整文件更新、移动、更名、删除。修改前核对散列值，批准后保存本地检查点。恢复也是一次有预览、可撤回的修改。
- **运行与验证**：本机配置的命令、依赖安装、测试、构建、开发服务器、串行工作流、至多 4 个并发任务、日志、超时与停止。可随修改一起批准验证命令。
- **浏览器 QA**：独立临时浏览器上下文，桌面或移动视口，CSS 交互、断言、截图、无障碍快照、控制台和网络摘要。只允许配置中的本机预览地址。
- **Git**：状态、历史、分支、差异、指定文件提交、新建/切换分支、快进合并、可选推送至 `origin`。默认不允许推送。
- **跨会话协作**：计划、任务清单、记忆、验收报告；读取项目规则与技能文档；3 个 MCP prompts 和项目信息资源。

这是独立 MCP 工具服务，不是 Google 产品、IDE 插件或模型代理。**不会复刻 Antigravity 的原生 UI、模型额度、系统提示词、多 Agent 调度或无限后台推理。** 模型是否使用各工具、是否能展示图像取决于客户端。命令和浏览器操作也不是针对恶意代码的安全沙箱。

## 开发与测试

```powershell
npm run check
npm test
# 同时验证真实浏览器交互（需要可用的浏览器）
$env:ORBIT_BROWSER_TEST = '1'
npm test
```

测试使用临时工作区、官方 MCP 客户端、一次性 OAuth 测试授权、本机 Git 仓库和本机页面；不会访问你的 Google 账号或向 GitHub 推送。详细约束见 [安全说明](SECURITY.md)。
