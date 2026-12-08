# 生成的 Pi 包由 CI 推到 dist 分支，main 只放源码

`pi install git:` 只认仓库根，且对分支 ref 自动 reconcile、对 SHA 钉死。我们把构建树放在 `dist` 分支根（CI force-push），`main` 保持纯源码；用户 `pi install git:github.com/looluo/pistack@dist`，`/reload` 即更新。bump 在 `main` 上的 PR 只有一行 lock diff。

## Considered Options

- **生成树提交在 main 根**（上游对 `harness/pstack/claude-code/**` 的做法）：安装同样简单，但每次 bump 产生 600+ 文件 diff，掩盖 Overlay 自身的改动。
- **npm 发布**：v1 不做；git 来源已满足「一条命令安装」。

## Consequences

- `main` 不可 `pi install`；README 必须写明安装来源是 `@dist`。
- 包 `version` 用 `<上游版本>-pi.<N>` prerelease，pi 的 changelog 才会判定「增加」。
