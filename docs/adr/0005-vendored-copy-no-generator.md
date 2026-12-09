# 以 vendored copy 承载 pstack，不用生成器

仓库根就是可安装的 Pi 包：`vendor/pstack/` 逐字节拷贝上游 `cursor/plugins/pstack`（0.15.51，`ecaecf2a`），`package.json` 的 manifest 把 skill 指向它、扩展指向单文件 bridge。宿主差异只有三块——**Adapter**、**Bridge**、三个 **Profile**——所以 v2 那套「拉上游、注入、改写、校验」的生成器没有存在理由；`vendor/` 与上游逐字节一致，**Bump** 就是重新拷贝。

## Considered Options

- **薄 Overlay + 生成器 + CI 推 dist 分支**（v2 的 plan 与 ADR 0001/0002，已删）：`main` 只放增量，构建时拉钉版上游、往 23 个 SKILL.md 插 adapter 行、改写越界链接、转换 profile、校验执行位，CI 把构建树推到 `dist`。对单人移植过重：9 张票长成几十个模块、约 190 个测试，生成器要复刻上游脚本在 Windows 上的路径坑，而真正的宿主差异只有三块；每次 bump 还要过一遍生成器和 CI。
- **向上游提 PR 加 pi-agent-electron target**：`cursor/plugins` 已收 `claude-code.md`，但接受与否、何时合并不受我们控制，且其生成脚本单 target 硬编码、在 Windows 上崩。不作依赖。
- **fork 上游并手改 SKILL.md**：每次上游变更要合并 600+ 文件，review 被淹没；vendored copy 让 diff 只剩真正改动的文件。

## Consequences

- 上游唯一被改的文件是 `worktree-audit.sh`（**Vendor patch**，两处共五行），bump 时重新套用。其余宿主差异靠 bridge 往系统提示注入「先读 adapter」的一句：代价是这句常驻每个会话，而上游的插行只在读到 skill 时出现。
- 仓库多 7.5 MB、627 个文件；`automations/`（Cursor-only）、`assets/`、`plugin.json`、`.cursor-plugin/` 不拷，vendored README 与 `docs/guide/07-overnight.md` 里指向 `automations/benny/` 的两个链接因此是死链，Adapter 把 Automations 列为 skip。
