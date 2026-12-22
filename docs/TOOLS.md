# Profiles, tools and workflows

## 本地客户端

在本机使用 MCP Streamable HTTP 时，启动 `npm run browser -- "D:\Projects\app"` 或对应的 Antigravity 入口，从控制台生成临时令牌并将其放进客户端的安全凭据存储。不要将令牌写入仓库。以 HTTP 为传输时服务端使用单个 `/<key>/mcp` 端点，从「连接客户端」或托盘复制完整地址；`GET` 不提供独立事件流，已认证的 `GET` 返回 405 属于预期行为。

启用 [2.1 自动重连](V2.1.md) 后，原客户端可在本机令牌的 8 小时有效期内跨服务重启继续请求；不自动签发新的本机令牌。启动、桌面操作和重连设置不是 MCP 工具。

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

创建配置时会自动检测常见 npm scripts（`test`、`build`、`dev`、`start`、`preview`、`typecheck`、`lint`）并提供安装依赖命令。安装默认不执行生命周期脚本，部分项目可能需要手动安装。首次生成之后，新增的命令需要手动加入配置。配置目录默认为 `%LOCALAPPDATA%\OrbitWorkbench` 或 `~/.local/share/OrbitWorkbench`，可通过环境变量 `ORBIT_HOME` 指定独立、非项目内的目录。两个启动入口指定项目目录时都保存到 `profiles/`，`init` 默认写入 `config.json`。

示例：为 Python 和 Node 项目添加组合验证。路径仅供参考，请用本机实际存在的绝对可执行路径，不要把任何凭据放进命令行。浏览器只访问 `browserOrigins` 中声明的本地 HTTP 源，配置中不要加尾部斜杠。

```json
{
  "root": "D:/Projects/example",
  "adminPort": 4317,
  "mcpPort": 4318,
  "publicOrigin": "",
  "readOnly": false,
  "allowPush": false,
  "ignore": ["data/", "backups/", "*.private.json"],
  "commands": {
    "unit": {
      "executable": "C:/Python314/python.exe",
      "args": ["-m", "pytest", "-q"],
      "description": "Run unit tests",
      "timeoutSec": 180
    },
    "ui": {
      "executable": "C:/Program Files/nodejs/node.exe",
      "args": ["--test", "test/ui.test.mjs"]
    },
    "preview": {
      "executable": "C:/Program Files/nodejs/node.exe",
      "args": ["server.mjs"],
      "timeoutSec": 3600
    }
  },
  "workflows": { "verify": ["unit", "ui"] },
  "browserOrigins": ["http://127.0.0.1:5173"],
  "browser": "auto"
}
```

允许 `auto`、`msedge`、`chrome`、`chromium`。`auto` 依次尝试 Edge、Chrome 和 Chromium。命令使用固定绝对路径和参数数组，工作目录固定为项目根；不能把 shell 语句当作可执行程序。Windows 的 npm 建议使用 `node.exe` + `npm-cli.js` 绝对路径，避免 `npm.cmd`。命令必须来自本机配置，**不是**由模型提供参数。工作流串行运行，遇到非零退出码立即停止。每步默认 180 秒，最长 4 小时。最多 4 个并发任务，保留最近 40 个任务记录，日志返回末尾约 32,000 个字符。

## 工具目录

| 名称                                                | 用途                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `project_info`                                      | 权限、命令、工作流、预览源、当前任务、笔记                                                  |
| `handoff_read`                                      | 无参数。只等待当前调用的本机单次交接；不能枚举会话、指定路径或传入会话 ID                   |
| `list_files`                                        | 限定目录、深度和分页；文件夹名以 `/` 结尾                                                   |
| `read_file` / `read_context`                        | 行号从 1 开始；后者一次最多读 8 份摘要                                                      |
| `search_code`                                       | 字面匹配或 RE2 正则，支持目录、大小写、后缀过滤                                             |
| `code_intelligence`                                 | `symbols`、`diagnostics`、`definition`、`references`、`completions`、`hover`；行列从 1 开始 |
| `list_guides`                                       | 定位 AGENTS、GEMINI、CLAUDE、SKILL 和规则/工作流 Markdown；用 `read_file` 读取              |
| `read_image` / `import_image`                       | 读取图片或审批后导入新图片，支持 PNG/JPEG/WebP/GIF                                          |
| `export_file`                                       | 在 MCP 会话内按偏移读取允许的文件，返回 Base64 分块，不生成公开链接                         |
| `propose_changes`                                   | 提交批量编辑，可选 `verify` 指定写入后单独判断权限的预设或工作流                            |
| `review_list` / `review_status`                     | 查询本进程最近的审批记录；可等待最多 20 秒                                                  |
| `checkpoint_list` / `checkpoint_restore`            | 最近 40 个检查点摘要、申请反向修改，不覆盖更新过的文件                                      |
| `git_inspect` / `git_change`                        | 状态、历史、差异、分支和需审批的 Git 操作；必须选择仓库根目录                               |
| `job_start` / `job_logs` / `job_stop`               | 请求启动命令、查询日志和退出码、直接停止 Orbit 自己启动的任务                               |
| `browser_test`                                      | 隔离浏览器执行步骤，返回可访问性快照、截图、日志和网络摘要                                  |
| `artifact_list` / `artifact_read` / `artifact_save` | 持久化 `plan`、`tasks`、`memory` 或 `report`，更新需带 `id` 和当前 `version`                |

只读模式不注册写入类工具。检查点只覆盖 Orbit 文件工具，不覆盖 Git、外部编辑器、命令或网页副作用。JS/TS 智能分析使用独立工作线程和虚拟文件系统，只读取可见源码及内置 TypeScript 库，不加载项目插件、`tsconfig`、`node_modules` 或外部类型，最多 400 份源码；可指定 `dir` 缩小范围。真实编译结果以项目命令为准。代码搜索和目录遍历有数量、大小或时间上限，大型项目请分目录查询。

还提供资源 `orbit://project/info`，以及带 `task` 参数的 `implement`、`review`、`verify` 三个提示模板。它们需要客户端支持。

## 一次修改的生命周期

1. 取得 `read_file` 的 `sha256`。对同一文件的多次替换按顺序塞进一个 `edits`。`find` 必须恰好命中一次；对统一使用 CRLF 的文件会自动适配换行符。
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
  "verify": "verify"
}
```

3. 返回的 `id` 是审批 ID，不是任务 ID。模型不能批准自己的提议。先在本机核对文件差异。批准文件并不批准命令；拒绝文件则不创建关联任务。审批请求最多保留 10 分钟。
4. `review_status` 状态为 `done` 时，编辑结果包含 `checkpoint`。如果配置了 `verify`，先检查 `verificationError` 和 `verification`。`pending` 表示尚未启动，使用 `result.verificationReviewId` 跟踪关联命令，不要重复提交。获准后用 `result.jobId` 读取 `job_logs`。工作流每步单独判定；`waiting` 时用 `reviewId` 等候本机确认。只有 `passed` 且 `code: 0` 才算测试通过。命令失败并不意味着自动回滚，先保留现场，必要时用 `checkpoint_restore`。
5. `job_start` 只接受 `name`，拒绝外加参数。提交 `preview` 后，按策略可能直接返回 `done` 或需要本机审批。实际启动后，检查服务日志再调用 `browser_test`：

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
