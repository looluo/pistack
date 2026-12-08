# 以薄 Overlay 承载移植增量，而非 fork 上游

pistack 不拷贝 `cursor/plugins/pstack` 的内容，`main` 只放增量（生成器、bridge、模板、lock），构建时拉取钉死 SHA 的上游。上游由 Cursor 持续维护（60 个 skill、无 tag、只有 `plugin.json` 版本号），fork 意味着每次上游变更都要手工合并 600+ 文件；Overlay 把「跟上游」收敛成改一个 SHA 并重新生成。

## Considered Options

- **Vendored fork**：合并成本随上游节奏线性增长，且 review 被 600+ 文件 diff 淹没。
- **向上游提 PR 加 pi-electron target**：`cursor/plugins` 已收 `claude-code.md`，但接受与否、何时合并不受我们控制；可作为顺手 PR，不作依赖。
