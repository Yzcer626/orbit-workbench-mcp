# 参与开发

[首页](README.md) · [English](CONTRIBUTING.en.md)

先读 [AGENTS.md](AGENTS.md) 和[架构说明](docs/development/architecture.md)。使用 Node.js 22.18+ 与 npm。在仓库根目录运行：

```sh
npm ci --ignore-scripts
npm run check
npm test
```

## 提交改动前

1. 一个改动解决一个问题，并为行为变化补测试。启动只保留浏览器和 Antigravity 两种位置，不增加功能组合入口。确认框直接说明对象、范围、后果和取消选项，授权不得隐藏在提示里。
2. 界面同时更新 `shared/i18n/en.js` 与 `shared/i18n/zh-CN.js`，提示支持悬停、键盘聚焦、Esc、触屏。现行文档同时更新中文和 `.en.md`，变更写入 [Unreleased](CHANGELOG.md#unreleased)。历史原文不作当前规范。
3. 按[测试清单](docs/development/testing.md)验证首次和再次启动、窄屏及审批。使用独立 `ORBIT_HOME`，不提交凭据、真实路径、日志、生成的插件或可执行文件。需要格式化时可用 `npm run format`，检查其他文件是否误改。
4. PR 说明问题、用户可见变化、测试结果与未验证范围。界面改动附脱敏截图。普通问题给出版本、系统、最小复现和预期结果。安全问题走[私密报告](SECURITY.md)。

请只提交有权按 [BSD-3-Clause](LICENSE) 分发的内容，保留第三方声明。`private: true` 用于避免误发 npm，不限制源码开源。
