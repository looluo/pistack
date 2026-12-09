# pistack

把 Cursor 的 pstack 插件装进 **宿主** 的 Pi 包。pistack 不改上游内容，只拥有让它跑在 **宿主** 上所需的三样东西：**Vendor copy**、**Adapter**、**Bridge**。

## Language

**上游 (Upstream)**：
`cursor/plugins` 仓库中的 `pstack/` 目录，pistack 全部 skill 内容的唯一来源。
_Avoid_：源仓库、origin

**Ref**：
**上游**某个 commit 的完整 SHA（上游不发布 tag），**Vendor copy** 记录的就是它。
_Avoid_：tag、版本号

**Vendor copy**：
逐字节拷贝自 **上游**某个 **Ref** 的目录（`vendor/pstack/`），可安装包里的全部 skill 内容都在这里。
_Avoid_：fork、overlay、构建树、build tree

**Bump**：
把 **Vendor copy** 换成 **上游**新 **Ref** 的操作：重新拷贝、重新套用 **Vendor patch**、核对 blob 哈希。

**Vendor patch**：
对 **Vendor copy** 里某个上游文件的一处有意改动；每一处都记在 `docs/vendor-patches.md`，**Bump** 时重新套用。
_Avoid_：注入、injection

**包 (Package)**：
仓库根本身——`pi install` 安装的 Pi 包，manifest 把 skill 指向 **Vendor copy**，扩展指向 **Bridge**。
_Avoid_：构建树、dist 分支

**Adapter**：
`docs/harness/pi-electron.md`，把 pstack skill 里的 Cursor 名词映射到 **宿主** 名词的文档；上游对应物是 `claude-code.md`。
_Avoid_：harness doc、mapping doc

**Profile**：
宿主的子代理配置文件（`~/.pi/agent/agents/*.md`）。
_Avoid_：agent file、subagent definition

**pstack-worker**：
pistack 专属 **Profile**，承接 pstack 里所有 `generalPurpose` 与未指明类型的派发。
_Avoid_：general-purpose（那是宿主内置的）

**Bridge**：
`extensions/pstack-bridge.ts`，补齐 **宿主** 与 pstack 之间差异的 Pi 扩展。
_Avoid_：plugin、extension（泛称）

**宿主 (Host)**：
pi-agent-electron 及其内含的 pi-web 子代理扩展与 pi SDK。pistack 对宿主零改动。
