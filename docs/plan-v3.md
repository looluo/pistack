# pstack on pi-agent-electron: plan v3

> **上游**：`cursor/plugins` → `pstack/`（MIT），`ecaecf2a4bcdf75d2e0ebfcd3a20dcdbcb2320a8`，版本 `0.15.51`，无 git tag。
> **宿主**：`looluo/pi-agent-electron`（pi-web 子代理扩展 + pi SDK 1.8.0）。零宿主改动（ADR 0004）。
> **取代**：v2 plan（薄 Overlay + 生成器 + CI + dist 分支，已废弃；理由见 ADR 0005）。

## 1. 一句话

仓库根就是可安装的 Pi 包：`vendor/pstack/` 逐字节拷贝上游，`package.json` 的 manifest 把 skill 指向它、扩展指向单文件 bridge。宿主差异只有三块——**Adapter**、**Bridge**、三个 **Profile**——没有生成器、没有 CI、没有 dist 分支，bump 就是重新拷贝。

## 2. 布局

```
package.json                 pi.skills = ["./vendor/pstack/skills"]，pi.extensions = ["./extensions/pstack-bridge.ts"]
vendor/pstack/               上游 pstack：60 skill、agents/、docs/guide、docs/harness/claude-code.md、README、LICENSE（627 文件，7.5 MB）
docs/harness/pi-electron.md  Adapter（英文）：上游 22 个 TERMS key 与路由行在文中字面出现，六节
agents/                      poteto-agent / comment-sicko / pstack-worker 三个 Profile
extensions/pstack-bridge.ts  Bridge（单文件）：注入、Profile 自写、ask_question、todo_write
scripts/enable-builtins.mjs  合并写 agents/settings.json 的 builtInEnabled
tests/                       单测（node --test）+ 无头冒烟（SDK DefaultResourceLoader）
```

不拷的上游内容：`automations/`（Cursor-only）、`assets/`、`plugin.json`、`.cursor-plugin/`、`.gitignore`。

## 3. 三块差异

**Bridge**（每次 `before_agent_start`；子代理会话经 profile 的 `extensions: pstack-bridge` 加载 bridge 后同样触发，宿主默认不给子会话加载任何扩展）：

| 做什么 | 怎么做 |
|---|---|
| 注入 | 原地改 `event.systemPromptOptions.sections.pstack`（返回 `systemPrompt` = 整段替换，所以平时不返回；排在前面的扩展已经替换过整段时，SDK 只发那段文本，bridge 把 `<pstack>` 追加其后并返回，pi-memory 接上自己的快照就是这样）：一句「pstack skill 用的是 Cursor 名词，先读 `<pstack-adapter>`」+ `<pstack-root>`（`vendor/pstack`）+ `<pstack-models>`（`~/.pi/agent/pstack-models.md`，缺则静默）+ `<pstack-session-dir>`；built-ins 关着时再加一行「Agent 不可用」并带上 enable 脚本的绝对路径 |
| Profile 自写 | `~/.pi/agent/agents/` 下三个文件缺失即写，已有则不动（用户从落地那一刻起拥有它；更新默认值要手删） |
| 通知 | built-ins 关且有 UI 时，每会话一次 `ctx.ui.notify` 告知开法 |
| `ask_question` | 单选 `ctx.ui.select`；多选一次 `ctx.ui.input` 按编号解析（`parseMultiSelection`）；子代理（header `parentSession` 且有 `pi-web:subagent` 条目）回文本；无 UI 回文本让模型正文提问 |
| `todo_write` | `pi.appendEntry("pstack:todo", items)` + `ctx.ui.setWidget("pstack-todo", lines)` |
| `pstack_models` | 只读：`ctx.modelRegistry.getAvailable()` 每个模型给 `{ id, thinkingLevels, tiers }`，tiers 是每个预算下不低于目标档位的最高档（向下取，宿主会向上钳位，`pi --list-models` 看不到档位） |

**Adapter**（`docs/harness/pi-electron.md`）：Tools / Subagent fields / Models / setup-pstack / Paths / Cursor-only features。关键映射：`Task`→`Agent`；`generalPurpose` 与未指明类型→`pstack-worker`（ADR 0003）；`readonly: true`→`explore`；`environment: "cloud"`→`isolation: "worktree"`；slug→`<provider>/<model>:<level>`；sessions 路径与 slug 规则；Cursor-only 一律 `Skipped in pi-agent-electron: …`，TERMS 之外 skill 还会叫模型用的 Cursor 内置（`/loop`、`/deslop`、`control-ui`、`control-cli`、`create-skill`、Custom Mode、Plan Mode、`/add-plugin`）也各有去向；`cloud_base_branch` 让 worker 在自己的分支上 `reset --hard`，不建固定名字的分支。`setup-pstack` 的 Step 0 看系统提示里有没有「Agent 不可用」那行，有则 `ask_question` 后跑脚本；Detect 与 Budget 经 `pstack_models` 取 id 与向下钳位的 tiers。

**Profile**：三个都带 `extensions: pstack-bridge`（子会话只加载 bridge）。`poteto-agent` 删 `model:`、`is_background`→`run_in_background: true`、加 `tools`/`load_skills: true`/`mcp: on`/`prompt_mode: append`，兜底链改为「父级路径 → `<pstack-root>/skills/poteto-mode/SKILL.md` → 搜 `~/.pi/agent/git/**`」，并明说目录不含这些 skill（59/60 带 `disable-model-invocation: true`，目录只广告 `setup-pstack`）；`comment-sicko` 加 `tools`/`load_skills`/`mcp: off`，正文原样；`pstack-worker` 是 pistack 自己的通用 worker。

## 4. 相对 v2 砍掉的

生成器与它的检查、CI 与 dist 分支、`upstream.lock.json`、往 23 个 SKILL.md 插 adapter 行（改为 bridge 注入）、profile 的 `generated_by` 版本比较（改为缺失即写）。`pstack_models` 曾被砍掉，interrogate 审查证实本机模型的档位稀疏到让预算梯子失效后恢复。

## 5. 验收

- `npm test`（13 个用例：agent dir 规则、profile 选了 bridge、多选解析、注入块、Profile 三态、handler、pi-memory 先加载替换整段提示后 section 仍送达、built-ins 开/关、ask_question 四种会话、todo_write、clampTier、describeModels、pstack_models）与 `npm run typecheck` 绿。
- `npm run smoke`：以 `<仓库>/.tmp-agent` 为 agent dir，用 settings.json 的 `packages` 装本地包，SDK `DefaultResourceLoader` 加载——无 extension 错误、60 个 skill、bridge 注入渲染、三个 Profile 自写、三个工具在宿主 typebox 与 pi-ai 下可调、脚本合并写且幂等、pi-memory 先替换整段提示后 section 仍发送，共 24 项。
- 应用内冒烟：`docs/verify/smoke.md`。

## 6. 事实来源

`D:/Test/pistack-notes/`（上游盘点、宿主 API）与 SDK 1.8.0 的 `docs/{extensions,packages,skills,session-format}.md`；上游参考克隆 `D:/TEMP/cursor-plugins@ecaecf2a`。
