# CI

`.github/workflows/ci.yml`：`pull_request` 与推送到 `main`、`integrate/**` 时的门禁。PR 的新推送会取消同组旧运行；分支推送总是跑完（#10 要读该 commit 那一次运行的 artifact）。两个 job 都设了 `timeout-minutes: 20`，缓存命中时应在几分钟内跑完。

## Ubuntu job：构建、检查、单测

按顺序，每一步都必须退出 0：

| 步骤 | 命令 | 说明 |
|---|---|---|
| 安装 | `npm ci` | Node 24（`actions/setup-node`，`cache: npm`） |
| 上游缓存 | `actions/cache`：`~/.cache/pistack`，key `upstream-<os>-<hash(upstream.lock.json)>` | 裸仓库 `upstream.git`；Lock 不变则命中，`fetch` 不下载 |
| 取上游 | `npm run upstream:fetch` | 钉版 Ref 落到 `.upstream/<sha>/` |
| 生成 | `npm run build` | 五项红线任一失败即失败，不写盘 |
| 单测 | `npm test` | 生成器 / bridge / 上游 / 执行位检查（缓存级测试在冷缓存上会跳过，所以 fetch 在前） |
| 类型 | `npm run typecheck` | `tsc --noEmit` |
| 执行位 | `npm run check:execbits` | 见下 |
| 无头冒烟 | `npm run smoke:headless` | 用 pi SDK 的 `DefaultResourceLoader` 加载 `build/`，bridge 注入 `<pstack>`；agent dir 与 HOME 都在 `.tmp-agent/` |
| 产物 | `actions/upload-artifact`：`build-tree` = `build/` | 给 #10 的 dist job 用；放在脚本测试**之前**，因为下面 `bun install` 会往树里写 `node_modules/` |
| 上游脚本测试（Node） | `npm run test:upstream` | `tools/ci/upstream-tests.ts`，见「排除项」 |
| 上游脚本测试（bun） | 在 `build/skills/poteto-mode/scripts` 里 `bun install --frozen-lockfile && bun test watch-pr` | bun 1.3.14（`oven-sh/setup-bun`）；冷缓存要联网装 `commander` |

`check:execbits`（`tools/generator/execbits-check.ts`）：按与 `npm run build` 相同的流程重排一遍构建树得到 `execBits` 图（来源是 `git ls-tree`），再逐文件 `stat` 对账——丢位、多位、文件缺失各报一行，退出 1。Windows / NTFS 存不了执行位，那里它只打印一句说明并退出 0，所以只有 Ubuntu job 真正校验落盘的位。

## Windows job：Git Bash 脚本冒烟

`windows-latest`，`shell: bash`：`npm ci` → 同一把上游缓存 → `npm run upstream:fetch` → `npm run build` → 缺 `jq` / `rg` 就 `choco install`（git、gh 是 runner 自带的）→ bun 1.3.14 → `bash tools/ci/smoke-scripts.sh build`。

`tools/ci/smoke-scripts.sh` 从构建树里跑三个脚本，每个都必须退出 0：

- `skills/show-me-your-work/scripts/log.sh`：写一个 TSV 日志（表头 + 两行，`=` / `-` 开头的单元格被加上 `'`），参数个数不对时退出 1。
- `skills/poteto-mode/scripts/worktree-audit.sh`：先 `--help`；再在一个临时 git 仓库（多挂一个 worktree、留一个未跟踪文件）上真跑一次，`PI_CODING_AGENT_DIR` 指向临时目录，并按 slug 规则放一份提到该 worktree 的 session 文件——所以 `LAST_CHAT` 必须有日期，这一条在 Windows 上验证 #4 的 `rg -0 | xargs -0`。
- `skills/poteto-mode/scripts/watch-pr/watch-pr`：`--help`。首次运行 bootstrap 会 `bun install`（冷缓存需要网络）。

冒烟不碰真实的 `~/.pi/agent`；`gh` 只被问到一个没有 remote 的仓库，不联网。

## 本地复现

```sh
npm run ci:local
```

= `upstream:fetch` → `build` → `test` → `typecheck` → `check:execbits` → `smoke:headless` → `test:upstream` → `smoke:scripts`，在 Windows（Git Bash 里跑）和 POSIX 上都是绿的。Windows 上 `check:execbits` 是 no-op；bun 测试不在 `ci:local` 里——它有一个只在 POSIX 上通过的用例（把一个 `#!/bin/sh` 假 `gh` 用 `:` 拼进 `PATH`），要在 Linux 上验证就照 Ubuntu job 那样到 `build/skills/poteto-mode/scripts` 里跑。

改了 workflow 之后：`actionlint .github/workflows/ci.yml`。

## 排除项

`npm run test:upstream` 跑 `build/skills/*/scripts/test/` 里只依赖 Node 的文件：`chart`、`lean-deps`、`lean-steps`、`lean-view`、`messages`（86 个用例），POSIX 上再加 `pipeline`（15 个，共 101）。其余的列在 `tools/ci/upstream-tests.ts` 的 `LEFT_OUT` 里，原因如下；Bump 带进来一个没归类的新测试文件时命令直接失败，不会悄悄跳过：

- **Java / TLC**（`cli`、`corpus`、`plain-tlc`、`tlc-out`、`config-fuzz`、`differential`）：要 `mise install java@temurin-25 tla2tools` 或 `TLA2TOOLS` + `JAVA`；`statechart` 在 v1 是 known-gap（plan §10），CI 不装。
- **Lean 4.34.1**（`lean-cli`、`lean-live`）。
- **fast-check**（`lean-attribute`、`lean-render`，以及 `config-fuzz` / `differential` 的 import）：上游 `statechart` 包的 devDependency，上游 CI 用 `npm install --no-save` 装它；这里不装。
- **联网 `npm install`**（`render`、`lean-render`）：首次运行会把 pele、mermaid、jsdom 装进 `~/.cache/statechart/`。

POSIX 专有的几步（`check:execbits`、`pipeline`、bun 测试、无头冒烟）除 Windows 外也在一台真实 Linux 上按上面的顺序跑绿过；runner 上仍算 `pending-ci`，还有三处依赖 runner 的假设要等第一次真实运行证实：`actions/cache` 对 `~/.cache/pistack` 的还原、Windows runner 的 `choco install jq ripgrep`、以及 `upload-artifact` 是否保留执行位（#10 若要保险，按 plan §9 用 `git update-index --chmod=+x` 从 `execBits` 重新加位）。
