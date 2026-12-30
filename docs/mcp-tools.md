# 本机客户端、命令与 MCP 工具

[首页](../README.md) · [English](mcp-tools.en.md)

## 本地客户端

在本机使用 MCP Streamable HTTP 时，先用 `npm run setup` 将该项目的 HTTPS 源设为 `-`，再启动 `npm run browser -- "D:\Projects\app"` 或对应的 Antigravity 入口，从控制台生成临时令牌并将其放进客户端的安全凭据存储。不要将令牌写入仓库。以 HTTP 为传输时服务端使用单个 `/<key>/mcp` 端点，从「概览 → 连接客户端」或托盘复制完整地址；`GET` 不提供独立事件流，已认证的 `GET` 返回 405 属于预期行为。

启用 [自动重连](configuration.md) 后，原客户端可在本机令牌的 8 小时有效期内跨服务重启继续请求；不自动签发新的本机令牌。启动、桌面操作和重连设置不是 MCP 工具。

如果客户端支持 stdio，可以直接使用下面的结构（不同客户端的外层配置字段可能不同）。安装依赖后，先执行 `node src/cli.mjs init "D:\Projects\app"`，或者用 `--config` 指定已有独立配置。请将路径改为自己的路径。

```json
{
  "mcpServers": {
    "orbit": {
      "command": "node",
      "args": ["D:/Tools/orbit-workbench-mcp/src/cli.mjs", "stdio", "--config", "D:/profiles/app.json"]
    }
  }
}
```

stdio 模式不开放 HTTP MCP 服务，但仍需要本机审批台。服务启动后在项目目录运行 `node src/cli.mjs console --config "D:/profiles/app.json"` 查询当前控制台私密地址。请不要在同一端口重复启动 HTTP 和 stdio 实例，不要用会向 stdout 输出额外文字的包装器代替 `node`。

## 本机命令与浏览器配置

命令无需注册。MCP `job_start` 在项目根目录启动非交互式 shell，控制台的「任务监控」用于查看日志和停止任务。`project_info` 返回 `permissions.mode` 和 `shell`（沙盒与工作区模式为 Linux `/bin/sh`，其他模式在 Windows 为 `cmd.exe`、在其他平台为 `/bin/sh`）。按对应 shell 的语法引用路径和参数，不要在命令行中填写凭据。`job_start` 示例：

```json
{ "command": "python -m pytest -q", "timeoutSec": 300 }
```

- `command` 是一行完整命令，最长 8000 字符。`timeoutSec` 可省略，默认 180 秒，范围 1–14400 秒。不能另传工作目录、环境变量、批准标志或权限模式。最多 4 个并发任务，保留最近 40 个任务，日志返回末尾约 32,000 个字符。
- `review`（审批模式）：每条命令都返回 `pending` 和审批 `id`。用户在本机批准后，调用 `review_status` 获取 `result.jobId`。拒绝、过期或取消的请求不会启动进程。
- `sandbox`（沙盒模式）：在 Linux 或 Windows 的默认 WSL 2 发行版中用 bubblewrap 自动执行；可写目录是 `/workspace` 和临时空间，不能访问宿主网络。使用 Linux 工具链。推送、外部工作树与访问本机预览被拒绝，隔离失败不回退到宿主。
- `workspace`（工作区模式）：与沙盒同样使用 bubblewrap 将文件和命令限制在 `/workspace` 与临时空间内运行（使用 Linux 工具链，隔离失败不回退到宿主），但允许命令联网，且不阻止推送、工作树和本机预览测试。
- `turbo`（极速模式）：直接启动命令并返回 `done` 和 `result.jobId`，无需轮询审批。**这允许所有已授权客户端在所有项目上执行不受工作区限制的任意本机命令**。`done` 只表示已启动，要用 `job_logs` 检查执行结果。
- 只有本机网页控制台或插件控制台可修改全局权限，设置保存在 `ORBIT_HOME/permissions.json`，默认目录为 `%LOCALAPPDATA%\OrbitWorkbench` 或 `~/.local/share/OrbitWorkbench`。旧版 `commands` 和 `workflows` 不再加载；不要传 `name`，也不要将旧的预设名称作为命令执行。

项目配置示例（启动入口在 `profiles/` 中生成项目配置，`init` 默认写入 `config.json`）：

```json
{
  "root": "D:/Projects/example",
  "adminPort": 4317,
  "mcpPort": 4318,
  "publicOrigin": "",
  "funnel": false,
  "ignore": ["data/", "backups/", "*.private.json"],
  "browserOrigins": ["http://127.0.0.1:5173"],
  "browser": "auto"
}
```

浏览器只访问 `browserOrigins` 中声明的本地 HTTP 源，配置中不要加尾部斜杠。`browser` 允许 `auto`、`msedge`、`chrome`、`chromium`。`auto` 依次尝试 Edge、Chrome 和 Chromium。

## 工具目录

| 名称                                                                                                                       | 用途                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `project_info`                                                                                                             | 全局权限模式、命令解释器、预览源、当前任务、记忆策略、笔记与会话压缩策略                                                       |
| `directory_grant_list`                                                                                                     | 只读列出本机控制台授予的临时目录授权（无法通过 MCP 创建或扩权）                                                                |
| `handoff_read`                                                                                                             | 无参数。只等待当前调用的本机单次交接；不能枚举会话、指定路径或传入会话 ID                                                      |
| `list_files`                                                                                                               | 限定目录、深度和分页；文件夹名以 `/` 结尾                                                                                      |
| `read_file` / `read_context`                                                                                               | 行号从 1 开始；后者一次最多读 8 份摘要                                                                                         |
| `search_code`                                                                                                              | 字面匹配或 RE2 正则，支持目录、大小写、后缀过滤                                                                                |
| `code_intelligence`                                                                                                        | `symbols`、`diagnostics`、`definition`、`references`、`completions`、`hover`；行列从 1 开始                                    |
| `list_guides`                                                                                                              | 定位 AGENTS、GEMINI、CLAUDE、SKILL 和规则/工作流 Markdown；用 `read_file` 读取                                                 |
| `read_image` / `import_image`                                                                                              | 读取图片或导入新图片，支持 PNG/JPEG/WebP/GIF                                                                                   |
| `export_file`                                                                                                              | 在 MCP 会话内按偏移读取允许的文件，返回 Base64 分块，不生成公开链接                                                            |
| `propose_changes`                                                                                                          | 提交批量编辑，可选 `verifyCommand` 指定写入后按全局权限执行的实际命令                                                          |
| `review_list` / `review_status`                                                                                            | 查询本进程最近的审批记录；可等待最多 20 秒                                                                                     |
| `checkpoint_list` / `checkpoint_restore`                                                                                   | 最近 40 个检查点摘要、申请反向修改，不覆盖更新过的文件                                                                         |
| `git_inspect` / `git_change`                                                                                               | 状态、历史、差异、分支和 Git 写操作；必须选择仓库根目录                                                                        |
| `job_start` / `job_logs` / `job_stop`                                                                                      | 请求启动命令、查询日志和退出码、直接停止 Orbit 自己启动的任务                                                                  |
| `browser_test`                                                                                                             | 隔离浏览器执行步骤，返回可访问性快照、截图、日志和网络摘要                                                                     |
| `workspace_memory_read` / `workspace_memory_update`                                                                        | 读取或更新当前工作区记忆（最多 4000 字符，保留最近 3 份覆盖快照）；更新需带当前 `version`                                      |
| `workspace_note_list` / `workspace_note_read` / `workspace_note_save` / `workspace_note_archive` / `workspace_note_delete` | 当前工作区独立笔记，支持按行分页读取（`from`/`limit`）、归档与删除（审批模式下删除需审批）；更新需带 `id` 和当前 `version`     |
| `global_note_list` / `global_note_read` / `global_note_save` / `global_note_archive` / `global_note_delete`                | 跨工作区共享的全局笔记，支持按行分页读取（`from`/`limit`）、归档与删除（审批模式下删除需审批）；更新需带 `id` 和当前 `version` |
| `conversation_save`                                                                                                        | 将本次会话按序写入工作区或全局会话（支持追加与 `toolCalls` 记录；压缩遵循 `conversationPolicy.compress`）                      |

所有权限模式都注册完整工具集。`list_files`、`read_file`、`read_context`、`search_code`、`list_guides`、`read_image`、`import_image`、`export_file`、`code_intelligence`、`propose_changes`、`checkpoint_list`、`checkpoint_restore` 和 `job_start` 均支持可选的 `grantId` 参数以在临时授权目录内操作（仍受全局权限预设约束）。Orbit 不限制每轮工具调用次数，客户端自身的限制不由 Orbit 控制。检查点只覆盖 Orbit 文件工具，不覆盖 Git、外部编辑器、命令或网页副作用。JS/TS 智能分析使用独立工作线程和虚拟文件系统，只读取可见源码及内置 TypeScript 库，不加载项目插件、`tsconfig`、`node_modules` 或外部类型，最多 400 份源码；可指定 `dir` 缩小范围。真实编译结果以项目命令为准。代码搜索和目录遍历有数量、大小或时间上限，大型项目请分目录查询。

还提供资源 `orbit://project/info`，以及带 `task` 参数的 `implement`、`review`、`verify` 三个提示模板。它们需要客户端支持。

## 批量读取与中断恢复

- `search_code`：传入 `{"queries":["next","score"],"paths":["counter.mjs","counter.test.mjs"]}`，每个文件只扫描一次。单个词用 `query`，多个词用 `queries`（最多 12 个）。命中任一词即返回，每行只出现一次，批量结果的 `matches` 列出命中的词。共用 `limit`、大小写和正则设置。可指定最多 25 个文件，或用 `dir`、`suffix` 遍历筛选，两种范围不能混用。
- `read_context`：传入 `{"ranges":[{"path":"counter.mjs","from":1,"to":4},{"path":"counter.test.mjs","from":2,"to":6}]}`，按请求顺序返回最多 8 段，含首尾行。每段最多 300 行、9000 个正文字符，同一文件的多段共用一次读取。只看文件开头仍可改用 `paths` 和可选的 `lines`。审批模式下每批只需审批一次，请核对整批范围。
- 重连后先看 `project_info.progress`，避免重复执行。Orbit 从本机操作记录中汇总最近最多 10 个项目步骤，包括检查点 ID、验证状态和退出码。所有获授权的客户端共享摘要，不含聊天、文件内容、命令行和日志，也不代表授权。当前有效的 ID 可用 `review_status` 或 `job_logs` 跟进。重启后 `live: false` 表示历史 ID，`interrupted` 表示结果未确认，请先核对工作区和 `checkpoint_list`。不会自动重跑命令或恢复待审批请求。

## 一次修改的生命周期

审批模式下，读取、搜索、列目录、代码分析和 Git 检查也会返回 `pending`；由原客户端用相同 `id` 轮询 `review_status` 获取 `result`。沙盒、工作区和极速直接返回读取结果，编辑或恢复直接返回执行结果。下面以审批模式为例。

1. 用 `read_file` 或 `read_context` 取得完整文件的 `sha256`，无需为获取哈希重复读取。对同一文件的多次替换按顺序塞进一个 `edits`。`find` 必须恰好命中一次；对统一使用 CRLF 的文件会自动适配换行符。
2. `propose_changes` 输入示例（将散列占位符替换为实际值）：

```json
{
  "title": "按两分计数，并验证结果",
  "operations": [
    {
      "kind": "replace",
      "path": "counter.mjs",
      "sha256": "<sha256 from read_file>",
      "edits": [{ "find": "value + 1", "replace": "value + 2" }]
    },
    {
      "kind": "replace",
      "path": "counter.test.mjs",
      "sha256": "<sha256 from read_file>",
      "edits": [{ "find": "next(1), 2", "replace": "next(1), 3" }]
    }
  ],
  "verifyCommand": "node --test counter.test.mjs"
}
```

3. 返回的 `id` 是审批 ID，不是任务 ID。模型不能批准自己的提议。先在本机核对文件差异。批准文件并不批准命令；拒绝文件则不创建关联任务。审批请求最多保留 10 分钟。
4. `review_status` 状态为 `done` 时，编辑结果包含 `checkpoint`。如果提交了 `verifyCommand`，先检查 `verificationError` 和 `verification`。`pending` 表示尚未启动，使用 `result.verificationReviewId` 跟踪关联命令，不要重复提交。验证启动后，`propose_changes` 或查询编辑、关联命令的 `review_status` 会在 `result.verificationResult` 返回状态、退出码和末尾 8000 个日志字符。默认等验证 5 秒，`waitSeconds` 可设为 0–20。仍在运行或需要更多输出时才用 `result.jobId` 读取 `job_logs`。未指定 `verifyCommand` 不会执行命令。只有 `passed` 且 `code: 0` 才算测试通过。命令失败并不意味着自动回滚，先保留现场，必要时用 `checkpoint_restore`。
5. 用 `job_start` 提交 `{ "command": "node preview.mjs", "timeoutSec": 3600 }`，按全局权限等待审批或直接取得任务 ID。实际启动后，检查服务日志再调用 `browser_test`：

```json
{
  "url": "http://127.0.0.1:4320/",
  "mobile": false,
  "steps": [
    { "action": "click", "selector": "#plus" },
    { "action": "text", "selector": "#score", "value": "2" }
  ]
}
```

`browser_test` 支持 `click`、`fill`、`press`、`select`、`hover`、`scroll`、`visible` 和 `text`（包含断言）。每次新建独立会话，不使用个人浏览器配置。需要检查 `result.passed` 而非仅看审批状态。预览不追随 HTTP 重定向，WebSocket、跨白名单网络请求和 Service Worker 受限，依赖外部服务的页面可能无法正常工作。请使用真实预览最终 URL，并在完成后停止任务。
