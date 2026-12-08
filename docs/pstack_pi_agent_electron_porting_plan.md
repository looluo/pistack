# pstack 移植到 pi-agent-electron：工程方案 v2

> **移植源**：`cursor/plugins` → `pstack/`（MIT）。钉版 `ecaecf2a4bcdf75d2e0ebfcd3a20dcdbcb2320a8`，`plugin.json` 版本 `0.15.51`，上游**无 git tag**。
> **目标宿主**：`looluo/pi-agent-electron`（`main@ecb0b20a`，pi-web 子代理扩展 + pi SDK 1.8.0）。v1 **零宿主改动**。
> **本版说明**：v2 吸收 2026-12-08 grilling 的 25 条决策与 14 处事实修正，取代 v1。架构级决策见 `docs/adr/0001–0004`；术语见 `GLOSSARY.md`。

## 1. 核心结论

pstack 在 pi-agent-electron 上运行**不需要**自写子代理调度、worktree 隔离、后台通知或会话续跑——宿主已原生提供 `Agent` / `get_subagent_result` / `steer_subagent`，且 `resume`、跨厂商模型、工具级只读均优于 Claude Code 移植版。pistack 只做三件事：

1. **生成器**把钉版上游变成可安装的 Pi 包（`dist` 分支根）；
2. **bridge** 扩展补齐宿主差异（系统提示注入、三个工具、profile 自写）；
3. **adapter** 文档把 pstack skill 里的 Cursor 名词映射到 pi-agent-electron。

一个 v1 遗漏的前提：**宿主的内置子代理默认关闭**，须 `~/.pi/agent/agents/settings.json` 中 `"builtInEnabled": true`，否则 `Agent` 工具不注册。

## 2. 对 v1 的事实修正

| # | v1 说法 | 事实 | 处理 |
|---|---|---|---|
| 1 | 未提 `builtInEnabled` | 默认 `false`，`Agent` 不注册（`subagent-settings.ts:80,103-111`；`subagent-extension.ts:300`） | `setup-pstack` Step 0 + bridge 警告 |
| 2 | 注入「追加到 `event.systemPrompt` 后返回」 | 返回 `systemPrompt` = **整段替换**本轮 system prompt | 原地改 `event.systemPromptOptions` |
| 3 | 否决 `APPEND_SYSTEM.md`：「会被项目级覆盖」 | 成立：同名文件 project **替换** global，不拼接（`configuration.md`） | 维持 bridge 注入 |
| 4 | `ask_question` 用 `ctx.ui.select()` | 只有单选，`ExtensionUIDialogOptions` 无 multi | 多选走一次 `ui.input` 编号输入 |
| 5 | 内置 profile 两个 | 三个：`general-purpose` / `explore` / `plan`，均 `load_skills: false`、`mcp: off` | 见 #9 |
| 6 | 「安装文档或 post-install 脚本复制 agents」 | 无注册 API，但 profile **每次调用时重读**（`subagent-extension.ts:276-279`） | bridge 自写 |
| 7 | `environment: "cloud"` → `isolation: "worktree"` + prompt 指定基线 | 正确且唯一：`addWorktree(cwd, branch)` 从本地 HEAD 开随机分支，不带未提交改动（`worktree.ts:389-446`） | 维持 |
| 8 | 「复用生成脚本，新增 pi-electron target」 | 脚本单 target 硬编码（`:11-15`），且 **Windows 上崩**（`:133`，`relative()` 反斜杠） | 自写跨平台生成器 |
| 9 | `generalPurpose` → 内置 `general-purpose`，建议全局覆盖以开 MCP | 全局覆盖影响用户**所有** Agent 调用 | 专属 `pstack-worker` |
| 10 | 未提版本策略 | 上游无 tag，版本只在 `plugin.json` | 钉完整 SHA |
| 11 | poteto-agent 兜底路径 `~/.pi/agent/skills/poteto-mode/SKILL.md` | `pi install git:` 装在 `~/.pi/agent/git/<host>/<owner>/<repo>/` | catalog Location + `<pstack-root>` + 搜 `~/.pi/agent/git/**` |
| 12 | 大篇幅讲 `resume` 互斥、`input_files` 限制 | **没有任何 skill 使用** `resume` / `file_attachments` | adapter 行照写（TERMS 契约），不作重点 |
| 13 | 未说包布局 | `pi install git:` 只认仓库根（`packages.md`） | `dist` 分支根 = 包 |
| 14 | `setup-pstack` 用 `pi --list-models` 探测 | 只有 `thinking: yes/no`，无档位（`list-models.js`） | bridge 工具 `pstack_models` |

## 3. 仓库布局与分发

**`main`（源码，不可安装）**

```
AGENTS.md  GLOSSARY.md  package.json  upstream.lock.json
docs/
  pstack_pi_agent_electron_porting_plan.md   ← 本文
  adr/0001–0004                               ← 架构决策
  agents/                                     ← skill 配置
  verify/smoke.md                             ← 手动冒烟清单
  adapter/pi-electron.md                      ← adapter 源稿（生成器复制进树）
tools/
  generator/        ← 生成器 + 测试
  bridge/           ← pstack-bridge.ts 源 + 测试
  profiles/         ← pstack-worker 模板；poteto / comment-sicko 转换规则
```

**`dist`（CI force-push，可安装）**

```
package.json  README.md  LICENSE  CHANGELOG.md
skills/（60）  docs/guide/  docs/harness/pi-electron.md
agents/（poteto-agent.md, comment-sicko.md, pstack-worker.md）
extensions/pstack-bridge.ts
scripts/enable-builtins.mjs   ← `setup-pstack` Step 0 跑的脚本：合并写 agents/settings.json 的 builtInEnabled（#8）
```

- 用户：`pi install git:github.com/looluo/pistack@dist`。pi 对分支 ref 自动 reconcile，`/reload` 即更新；SHA ref 则钉死。
- 包 `name: pistack`；`version: <上游版本>-pi.<N>`（prerelease 才触发 pi changelog 的「增加」判定）；`pi.changelogPath` 指向 `CHANGELOG.md`。
- 不进树：`automations/benny`（Cursor-only）、`plugin.json`（agent-plugins.org manifest）。

## 4. 上游钉版与 bump

- `upstream.lock.json`：`{ "repo", "ref": "<完整 SHA>", "version": "0.15.51" }`。
- `upstream:fetch`：bare 缓存 `~/.cache/pistack/upstream.git`，`git fetch --depth 1 origin <sha>`；离线兜底 tarball `archive/<sha>.tar.gz`。
- `upstream:bump -- <sha|latest>`：更新 lock → 重新生成 → 打印 `git diff --stat` + TERMS 对比。
- 测试断言 `lock.version == 上游 pstack/plugin.json version`。

## 5. 生成器

- TypeScript type-strip 直跑、零依赖、`node --test`；路径一律 `path.posix`（避免上游脚本在 Windows 的反斜杠崩）。
- 输入：缓存里的上游树 + `docs/adapter/pi-electron.md` + `tools/`。
- 步骤：复制 `skills/`、`docs/guide/`、`LICENSE` → 对命中 TERMS 且有 H1 的 SKILL.md 在 H1 后注入 adapter 行（上游同款，23 个）→ 替换 `worktree-audit.sh:72-74` 的 Cursor transcript 目录为 Pi sessions 目录规则 → 越界相对链接改写到**钉死 SHA** 的 `blob/<sha>/pstack/…` → 转换 profile → 生成 `package.json` / `README.md` / `CHANGELOG.md` → 复制 bridge → 设执行位。
- 检查（任一失败即红）：TERMS 与上游**逐项相等**；每个被 skill 命中的 TERMS key 在 adapter 字面出现；frontmatter `name` == 目录名；无悬空相对链接；执行位 = 上游位（`.sh`、`watch-pr`、`statechart`、`java.ts` 为 755，`statechart.ts` 为 644）。

## 6. Profile 转换规则

| 源 | 产出 | 规则 |
|---|---|---|
| `agents/poteto-agent.md` | `agents/poteto-agent.md` | 删 `model:`；`is_background` → `run_in_background: true`；加 `tools: read, bash, edit, write, grep, find, ls`、`load_skills: true`、`mcp: on`、`prompt_mode: append`；正文兜底改为「父级给的绝对路径 → 自己 skill catalog 的 `poteto-mode` Location → 搜 `~/.pi/agent/git/**/skills/poteto-mode/SKILL.md`」 |
| `agents/comment-sicko.md` | `agents/comment-sicko.md` | 加 `tools`、`load_skills: true`、`mcp: off`；正文原样 |
| （模板） | `agents/pstack-worker.md` | `load_skills: true`、`mcp: on`、`run_in_background: false`、通用 system prompt；承接所有 `generalPurpose` 与未指明类型的派发 |

## 7. bridge（`extensions/pstack-bridge.ts`）

| 模块 | 行为 |
|---|---|
| 注入（`before_agent_start`） | 原地改 `event.systemPromptOptions`，追加 `<pstack-models>`（`~/.pi/agent/pstack-models.md`，缺则静默）、`<pstack-session-dir>`（当前 cwd 的 sessions 目录）、`<pstack-root>`（bridge 自身所在包根）。`builtInEnabled` 关着：追加一行提示 `Agent` 不可用 + `ctx.ui.notify` 告知开法 |
| profile 自写 | `~/.pi/agent/agents/` 下三文件缺失或头部版本不同 → 写入；版本一致（含用户改动）→ 不动。头：`<!-- generated by pstack-bridge <version> -->` |
| `ask_question` | 单选 → `ctx.ui.select`；`allow_multiple` → 一次 `ctx.ui.input`，占位符列编号选项，解析 `1,3,4`；会话 header 有 `parentSession` → 返回文本「你在子代理里，自行决定并汇报」 |
| `todo_write` | `pi.appendEntry("pstack:todo", items)` + `ctx.ui.setWidget("pstack-todo", lines)` |
| `pstack_models` | 只读：`{ sessionDir, builtInEnabled, agentDir, budgetTiers: { large: "xhigh", medium: "high", small: "medium" }, models: [{ id: "provider/modelId", thinkingLevels, tiers: { large, medium, small } }] }`；模型来自 `ctx.modelRegistry.getAvailable()`（只含有凭证的），档位来自 pi-ai `getSupportedThinkingLevels`，`tiers` 为**预钳位**：不高于预算档的最高支持档（宿主对不支持的档位是向上钳，会超预算），`off` 不作档位答案，`null` = 该模型没有这么低的档、需人工选择 |
| `scripts/enable-builtins.mjs` | 零依赖 Node 脚本（`tools/bridge/scripts/` 原样进树）：`node <pstack-root>/scripts/enable-builtins.mjs [--disable]` 合并写 `<agentDir>/agents/settings.json` 的 `builtInEnabled`，保留 `disabledBuiltIns` / `maxConcurrent` 等其余键及顺序，缺失则连同目录创建，已是目标值则不动，非 JSON 对象拒写；agent dir 同宿主 `getAgentDir()` 规则 |

## 8. adapter（`docs/harness/pi-electron.md`，英文）

- 结构对齐 `claude-code.md`：Tools / Subagent fields / Models / setup-pstack / Paths / Cursor-only features；22 个 TERMS key 字面出现。
- 关键映射：
  - **Tools**：`Task`→`Agent`；`AskQuestion`→`ask_question`（子代理里退文本）；todolist→`todo_write`（缺则在回复维护）；「运行其他 skill」→`read` SKILL.md，用户输入用 `/skill:<name>`；`Grep`/`Glob`→`grep`/`find`。
  - **Subagent fields**：`generalPurpose` 与未指明类型 → `pstack-worker`；`poteto-agent` / `comment-sicko` 同名；`model:` 行 → 每次调用按 `pstack-models` 传 `model`；`readonly: true` → `explore`；`readonly: false` → `pstack-worker`（保 MCP）；`environment: "cloud"` → `isolation: "worktree"` + prompt 指定基线并说明不带未提交改动；`cloud_base_branch` → 同上；`run_in_background: true` 原样；`resume` → 原生，省略 `model` / `input_files` / `isolation`；`file_attachments` → `input_files`（8 个 / 512 KB / UTF-8 / cwd 内）或 brief 列路径。
  - **Models**：slug → `provider/modelId:<thinking>`；`-fast` 丢；`auto` / `inherit-parent` → 省略 + `pstack-worker`；档位钳位到模型支持的最高档；`pstack-models.mdc` → `~/.pi/agent/pstack-models.md`（bridge 注入；缺则用 skill 默认）。
  - **嵌套与 codemode**：宿主硬禁——任何 delegate 再起 agent 的步骤改由主线程扁平派发，复用「Skipped in pi-agent-electron: <step>. <reason>.」协议；并发受 `maxConcurrent`（默认 10，上限 32）。
  - **Paths**：skills 在 `~/.pi/agent/git/…/skills/`；`<pstack>` = `<pstack-root>` 注入值；sessions `~/.pi/agent/sessions/--<cwd>--/<ts>_<id>.jsonl`，slug 规则（去首斜杠，`/ \ :` → `-`），entry 类型（非「一行一条消息」），子代理经 header `parentSession` 与 `pi-web:subagent` 条目关联。
  - **Cursor-only**：Automations / Bugbot / Cloud agents / 内置 PR 工具，同 `claude-code.md`；PR 用 `gh`。
- **setup-pstack 节**：Step 0 `pstack_models` 查 `builtInEnabled`，关则 `ask_question` 确认后**合并**写入 `~/.pi/agent/agents/settings.json`；探测改调 `pstack_models`；预算档位 `large / medium / small` → `xhigh / high / medium` 并钳位；角色值 `provider/modelId:thinking`；保留 `# defaults: N`、`# budget` 行；覆盖写 `~/.pi/agent/pstack-models.md`，**不**写 `AGENTS.md` / `APPEND_SYSTEM.md`。

## 9. CI 与验收

- **ubuntu**：fetch 钉版 → 生成 → 检查 → `tsc --noEmit` + bridge / generator 单测 → 上游脚本测试（`node --test pstack/skills/*/scripts/test/*.test.ts`；poteto-mode 用 bun）→ `git update-index --chmod=+x` 执行位 → push `dist`。
- **windows**：从 `dist` 跑 `log.sh`、`worktree-audit.sh`（jq / rg / gh）、`watch-pr`（bun）退出 0。
- **手动冒烟**（`docs/verify/smoke.md`，本机 Windows + 自建 pi-agent-electron）：`/skill:setup-pstack` 弹窗 → 写 models → 开 built-ins；`/skill:poteto-mode` 后台 `poteto-agent` 回传；`explore` 不可写；`arena` 同轮并发 + worktree；`/skill:recall` 读到 sessions；`todo_write` widget 可见；profile 自写且不改用户文件。
- 本机依赖实测：bun 1.3.14 ✓、node 24 ✓、jq ✓、rg ✓、gh ✓；mise ✗、Lean 4.34.0（需 4.34.1）✗ → `statechart` 为 known-gap。

## 10. 范围与 known-gaps

- **v1 内**：用户级安装；60 个 skill；三个 profile；四个 bridge 模块；dist 分发；CI。
- **v1 外（known-gaps，v2 候选）**：项目级 `.pi/` 安装；npm 发布；原生多选卡片（`ctx.ui.custom`）；自动化 UI 冒烟（agent-browser）；宿主侧改进（`builtInEnabled` 默认、Pi 包 manifest 支持 `agents`、`ui.select` 多选）；`statechart` on Windows。
- **默认项**：settings.json 合并写；卸载不清 profile（README 注明）；语言——plan / ADR / GLOSSARY 中文，adapter / profile / README 英文。

## 11. 实施阶段（→ GitHub Issues）

仓库骨架与钉版 → 生成器核心 → adapter 注入与检查 → profile 转换 → bridge 注入 → profile 自写 → ask_question / todo_write → pstack_models 与 setup 流程 → CI 与 dist → README / 冒烟 / known-gaps。拆分见 to-tickets。

## 12. 事实来源

- 上游：`cursor/plugins@ecaecf2a`——`scripts/generate-pstack-harness-trees.mjs`、`pstack/docs/harness/claude-code.md`、`pstack/skills/**`、`pstack/agents/*.md`。
- 宿主：`pi-agent-electron main@ecb0b20a`——`pi-web/src/lib/{subagents,subagent-extension,subagent-runtime,subagent-input,subagent-skills,subagent-profile-precedence,subagent-settings,tool-presets,extension-ui-host,agent-session-wrapper,worktree}.ts`；pi SDK docs `extensions.md` / `packages.md` / `skills.md` / `configuration.md` / `security.md` / `session-format.md` / `windows.md` / `cli.md`。
