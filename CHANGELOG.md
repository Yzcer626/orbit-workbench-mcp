# 变更记录

[首页](README.md) · [English](CHANGELOG.en.md)

## Unreleased

- 仓库采用 [BSD-3-Clause](LICENSE)，新增中英文操作、开发与安全报告指南，历史设计与验收资料归档。
- `npm run setup` 现在也自动准备 Orbit 依赖。第一次使用即可先关闭转发，不必启动服务。
- 拆分控制台页面、样式、工作台职责与后端模块，共享语言包，集中 Windows 资源。两个启动入口、MCP 接口及用户数据位置不变。
- 增加文档配对、内部链接、命令、资源与工具清单检查。
- 统一临时目录授权与 MCP 删除笔记的全局权限审批，扩展 `grantId` 至代码智能、图片导入和检查点工具，并补齐外部目录编辑验证与授权数量/重叠校验。
- 优化工作区切换、配置指纹、文件锁恢复、全局会话拆分存储与外置差异、轮询热路径缓存、控制台可配置请求超时及工作区记忆未保存草稿保护。

## 2.1.0 基线与升级注意事项

两个入口按打开位置区分，共用项目与重连偏好。默认尝试开启公网 MCP；仅本机请先配置 `-`。工作区切换保留所有客户端授权。权限按 `ORBIT_HOME` 全局生效，旧只读、推送、沙箱和命令列表不再决定执行。新装默认审批，旧极速需要重新确认。停止旧实例，复制包含 `<key>` 的地址，重新配对并刷新工具。详见[迁移](docs/configuration.md)与[权限](docs/permissions.md)。

历史原文：[设计提案](docs/archive/designs/antigravity-v2.md) · [工作台验收](docs/archive/verification/workbench.md) · [桌面与重连记录](docs/archive/verification/reconnection.md)。这些记录不代表本次验收。
