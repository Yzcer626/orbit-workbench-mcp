# 架构与请求流程

[首页](../../README.md) · [English](architecture.en.md)

两个入口共享一个实现。`.cmd` 和 npm 脚本都从 `scripts/bootstrap.mjs` 准备依赖，再进入 `src/cli.mjs`。`setup` 只配置，不启动。服务可独立运行，插件不是必需组件。

```mermaid
flowchart TD
  CLI[Browser / Antigravity] --> Startup[Bootstrap and CLI]
  Startup --> Service[Service profile]
  Gemini --> HTTPS[HTTPS: MCP and OAuth only]
  HTTPS --> MCP[Authenticated MCP HTTP]
  Local[Local HTTP client] --> MCP
  MCP --> Workbench
  Stdio[Local stdio] --> Workbench
  Service --> Workbench
  Panel[Plugin view] --> Bridge[Local App bridge]
  Bridge --> Admin[Loopback console API]
  Browser[Web console] --> Admin
  Admin --> Workbench
  Workbench --> Policy[Permissions and reviews]
  Policy --> Files[Files and checkpoints]
  Policy --> Jobs[Commands / Git / preview]
  Workbench --> History[Conversations and explicit handoffs]
```

## 从入口找到实现

| 路径                                        | 职责和边界                                                                                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/startup/`                              | `config` 校验外部配置，`system` 准备演示副本与诊断，`startup` 固定配置、复用服务与打开桌面。                                                                                   |
| `src/transport/`                            | `http` 分开监听控制台和 MCP；`endpoint`、`oauth`、`grants` 管理地址与授权，`funnel` 管理转发；`mcp` 注册工具、资源与提示。                                                     |
| `src/workbench.mjs`、`src/permissions.mjs`  | 统一协调活动工作区、会话、任务和审批；`review-view.mjs` 区分控制台预览与原请求方结果，不能把预览当作执行许可。                                                                 |
| `src/workspace/`                            | `workspace` 检查文件路径、散列与检查点；`workspaces` 锁定并切换目录；`directory-grants` 管理临时目录授权；`worktrees` 创建 Git 工作树；`intelligence` 在 Worker 中处理 JS/TS。 |
| `src/memory/`                               | `store` 管理工作区记忆（带最近 3 份快照与回滚）、工作区/全局笔记以及高置信度凭据脱敏。                                                                                         |
| `src/execution/`                            | `jobs` 管理命令与 Git，`sandbox.mjs` 调用同目录的 Python 隔离器，`browser` 检查本机预览。                                                                                      |
| `src/conversations/`                        | `hooks` 接收活动，`transcripts` 读取获准日志，`conversations` 管理分支（差异独立存于 `diffs/`，全局会话按文件拆分并带跨进程锁），`actions` 协调工作树与一次性交接。            |
| `src/integrations/`、`plugins/antigravity/` | 本地插件生成、工作区跟随、托盘与嵌入样式；插件 stdio 不等于工作区 MCP。原生辅助程序位于 `platform/windows/`。                                                                  |
| `ui/`、`shared/i18n/`                       | `app.js` 负责导航、轮询和页面上下文，`pages/` 实现操作，`style.css` 定义分片顺序；浏览器与插件使用同一套 UI 和语言包。新增页面时同步插件的本地模块清单。                       |

## 状态和权限的生命周期

1. 一个启动配置对应一个服务地址。`ORBIT_HOME` 保存默认选择、全局权限、语言和跨工作区全局会话（`global-conversations/`）；`data/<projectId>/` 按目录保存记忆、笔记、检查点与外置差异（`diffs/`）。配置指纹（`profileId`）排除 `ignore`、`browser` 和 `browserOrigins`，编辑这些非安全字段不会使已保存的 OAuth 授权失效。重连不恢复管理员密钥、待审批或运行任务。
2. 活动工作区可以改变，服务和所有有效客户端授权不变。切换前核对目录、模式和锁；运行中的任务阻止切换，旧的待审、交接和未完成配对取消。项目名称不是身份凭证。
3. 工作区请求经 `Permissions.evaluate` 和 `Workbench.request`；审批分支绑定会话与模式，等待一次批准，或拒绝、取消、超时。执行前再次核对。写入与 `verifyCommand` 分开决定；`done` 的命令申请不是测试通过。检查点仅覆盖文件工具。
4. 本机插件控制台自动连接。只读摘要、日志来源、客户端 OAuth 和会话交接仍需分别授权。交接必须有等待中的实时调用和本机确认。详见[安全说明](../../SECURITY.md)与[测试](testing.md)。
