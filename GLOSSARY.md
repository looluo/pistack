# pistack

把 Cursor 的 pstack 插件移植到 pi-agent-electron 的工程上下文。pistack 不拥有 pstack 的内容，只拥有让它跑在 **宿主** 上所需的增量。

## Language

**上游 (Upstream)**：
`cursor/plugins` 仓库中的 `pstack/` 目录，pistack 全部 skill 内容的唯一来源。
_Avoid_：源仓库、origin

**Ref**：
**上游**某个 commit 的完整 SHA，是 **Lock** 指向上游的唯一方式（上游不发布 tag）。
_Avoid_：tag、版本号

**Lock**：
记录 **Ref** 与上游版本号的文件，是 **Bump** 的唯一入口。

**Bump**：
把 **Lock** 的 **Ref** 换成新 commit 并重新生成 **构建树** 的操作。

**Overlay**：
pistack 的仓库形态——`main` 只含增量（**生成器**、**Bridge**、模板、**Lock**），不含上游内容。
_Avoid_：fork、vendored copy

**生成器 (Generator)**：
读取 **上游**、应用 **Adapter** 注入与 **Profile** 转换、产出 **构建树** 的工具。

**构建树 (Build tree)**：
**生成器** 的产出，一个可被 `pi install` 安装的 Pi 包目录；`dist` 分支的根就是它。
_Avoid_：harness tree（上游对 claude-code 产物的叫法）

**dist 分支**：
只含 **构建树** 的分支，用户安装的来源。
_Avoid_：release 分支

**Adapter**：
`docs/harness/pi-electron.md`，把 pstack skill 里的 Cursor 名词映射到 pi-agent-electron 名词的文档；上游对应物是 `claude-code.md`。
_Avoid_：harness doc、mapping doc

**Profile**：
pi-web 的子代理配置文件（`~/.pi/agent/agents/*.md`）。
_Avoid_：agent file、subagent definition

**pstack-worker**：
pistack 专属 **Profile**，承接 pstack 里所有 `generalPurpose` 与未指明类型的派发。
_Avoid_：general-purpose（那是宿主内置的）

**Bridge**：
`pstack-bridge.ts`，补齐 **宿主** 与 pstack 之间差异的 Pi 扩展。
_Avoid_：plugin、extension（泛称）

**宿主 (Host)**：
pi-agent-electron 及其内含的 pi-web 子代理扩展与 pi SDK。v1 对宿主零改动。
