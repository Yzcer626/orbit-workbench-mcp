# 测试与验收

[首页](../../README.md) · [English](testing.en.md)

## 本机自动化

从仓库根目录安装 `npm ci --ignore-scripts`，运行 `npm run check`（递归语法、前端 JavaScript 类型、文档与资源、格式）和 `npm test`。测试使用临时目录、回环服务、模拟转发、一次性授权及本机 Git，不需要真实 Google 登录或推送。只检查文档与资源可运行 `npm run check:docs`。不要把测试结果当作公网联调证明。

- `cli`、`startup`、`endpoint`：首次依赖准备、演示副本、启动复用、停止与转发失败。Windows 另用 `npm run build:tray` 编译托盘。
- `mcp`、`reconnect`、`permissions`、`execution`：SDK、授权恢复与失效、命令、权限和隔离。可用的 Linux 或默认 WSL 2 中装有 bubblewrap、Python 3、libseccomp 和 Git 时，设置 `ORBIT_SANDBOX_TEST=1` 验证真实隔离。只操作临时目录。
- `workspace`、`workspaces`、`conversations`、`panel`：文件恢复、目录切换、交接、模拟插件宿主和会话工作区跟随。`i18n` 检查双语键与占位符。
- `demo` 等真实浏览器用例需要已安装的浏览器。PowerShell 中执行：

```powershell
$env:ORBIT_BROWSER_TEST = '1'
npm test
```

## 提交前核对

使用独立 `ORBIT_HOME`。在无依赖副本先运行 `npm run setup`，项目留空、HTTPS 源填 `-`、输入 `YES` 保存。分别用 `npm run browser -- --headless` 和 `npm run antigravity -- --headless` 打开同一配置，核对只有一个实例、没有公网转发，停止后重启。另验证旧配置不自动扩大授权。**单独使用 `--headless` 不会关闭转发。**

用本机浏览器检查中英文、360 像素窄屏、键盘与触摸提示、取消确认。不开提示就能看到实际路径、命令、权限影响和拒绝入口。演示副本应能拒绝、批准多文件修改、另批验证、启动和停止预览、恢复检查点。检查工作区切换对所有客户端的影响。

`npm run check:antigravity` 为显式桌面测试，会操作运行中的 Windows App 并打开临时回环页，须先获得用户同意。模拟面板不等于真实宿主验证。历史依据见[工作台](../archive/verification/workbench.md)与[重连](../archive/verification/reconnection.md)。

## 真实账号回跳与重连验收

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
