# Contributing

[Home](README.en.md) · [简体中文](CONTRIBUTING.md)

Read the [project rules](AGENTS.md) and [architecture](docs/development/architecture.en.md). Use Node.js 22.18+ with npm. From the repository root:

```sh
npm ci --ignore-scripts
npm run check
npm test
```

## Before submitting

1. Keep changes focused and test new behavior. Only offer browser and Antigravity launch destinations. Show the target, scope, consequences and cancel action in confirmations. Never hide approval information behind a tooltip.
2. Update both `shared/i18n/en.js` and `shared/i18n/zh-CN.js`. Help supports hover, keyboard focus, Escape and touch. Pair current Chinese docs with `.en.md` and record changes under [Unreleased](CHANGELOG.en.md#unreleased). Archives are not current specifications.
3. Follow the [test checklist](docs/development/testing.en.md) for first launch, reuse, narrow screens and approvals. Isolate `ORBIT_HOME`. Exclude credentials, real paths, logs, generated plugins and executables. Review incidental edits after `npm run format`.
4. Describe the issue, user-visible changes, tests and unverified scope in your PR. Attach sanitized UI screenshots. For bugs include version, OS, minimal steps and expected results. [Report security issues privately](SECURITY.en.md).

Submit only material you may distribute under [BSD-3-Clause](LICENSE) and preserve third-party notices. `private: true` prevents accidental npm publication, not open-source use.
