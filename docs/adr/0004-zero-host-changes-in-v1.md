# v1 对宿主零改动

pi-agent-electron / pi-web / pi SDK 一行不改——即使仓库作者就是宿主作者。所有宿主差异（`builtInEnabled` 默认关、Pi 包 manifest 不支持 `agents`、`ui.select` 无多选、worktree 不能指定基线）都经 Overlay 与 bridge 绕过。这保证移植的验收只取决于公开的扩展 API 与磁盘约定，任何宿主侧改进都是可选加速而非依赖。

## Consequences

- 宿主侧改进（内置默认开、manifest 支持 `agents`、多选卡片）记入 known-gaps 作 v2 候选，不在 v1 范围。
- bridge 只依赖 SDK 公开 API（`ctx.ui.select/input/notify/setWidget`、`before_agent_start`、`appendEntry`、`registerTool`）；`ctx.ui.custom` 等 pi-web 私有扩展不用。
