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

**Bridge**（每次 `before_agent_start`；子代理会话经 profile 的 `load_extensions: true` 加载会话扩展与 bridge 后同样触发，同时通过 `disallowed_tools` 屏蔽 `pi-memory` 与主线程工具）：

| 做什么 | 怎么做 |
|---|---|
| 注入 | 原地改 `event.systemPromptOptions.sections.pstack`（排在前面的扩展替换整段提示时追加返回）：adapter 提示、核心 pstack skill 防遮蔽清单、`<pstack-root>`、清洗并校验过陈旧模型 ID 与同厂商跨通道面板项的 `<pstack-models>`、`<pstack-session-dir>`；主线程追加直接 yield 等推送 / `get_subagent_result` 兜底（硬上限 240s）、`<pstack-runtime-hygiene>`（优先 `pi-fff` 与原生工具绝对路径/禁 worktree 下 bash 读改与内联 python 改文件、后台子代理与评审前免跑慢全量、120K 上下文分流阈值、`>4` 图先拼 `<=3` 张 contact sheet、普通 PR 默认不做双轮 `show-me-your-work`）与 built-ins 关提示，子代理内联 `worker.md` 与含 `pi-fff`/绝对路径编辑/拼图约束的精简速查表 |
| `tool_call` 硬护栏 | 拦截 `get_subagent_result` 与 `Agent` 的 `wait_timeout`，超过 `240` 秒时原地钳位到 `240` 秒；交互式 UI 会话（`hasUI`）中对 `poteto-agent`/`pstack-worker`/`comment-sicko`/`explore` 强制 `run_in_background: true`（无头/print 运行不改） |
| `tool_result` 轻提示 | 不改 system prompt、零 KV cache 破坏：每会话至多两次提示 `bash` 纯读/搜与内联 `python` 改文件反模式；主线程且 built-ins 开启时，在上下文越过 `120K` / `200K` tokens 水位时各追加一次外包分流提醒（压缩回落后自动复位） |
| Profile 自写与自升级 | `~/.pi/agent/agents/` 下三个文件缺失即写；已有旧版 `pistack_profile_rev` 或 legacy v1（`extensions: pstack-bridge`）且未手钉 `model:` 时原子升级，用户自定义 `model:` 或非 pistack Profile 保持不动 |
| 通知 | built-ins 关或 `pstack-models.md` 含陈旧模型且有 UI 时，主会话每类至多一次 `ctx.ui.notify` |
| `ask_question` | 单选 `ctx.ui.select`；多选一次 `ctx.ui.input` 按编号解析（`parseMultiSelection`）；子代理（header `parentSession` 且有 `pi-web:subagent` 条目）回文本；无 UI 回文本让模型正文提问 |
| `todo_write` | 主会话 `pi.appendEntry("pstack:todo", items)` + `ctx.ui.setWidget("pstack-todo", lines)`；子代理会话直接拦截并返回文本，不写条目不改 widget |
| `pstack_models` | 只读：`ctx.modelRegistry.getAvailable()` 每个模型给 `{ id, vendor, thinkingLevels, tiers }`，用于 `/skill:setup-pstack` 按真实底层厂商选跨厂商面板且不超预算，仅在 setup 或 `<pstack-models>` 缺失/陈旧时调用 |

**Adapter**（`docs/harness/pi-electron.md`）：Tools / Subagent fields / Models / setup-pstack / Paths / Cursor-only features。关键映射：`Task`→`Agent`；`generalPurpose` 与未指明类型→`pstack-worker`（ADR 0003）；`readonly: true`→`explore`；`environment: "cloud"`→`isolation: "worktree"`；slug→`<provider>/<model>:<level>`；sessions 路径与 slug 规则；Cursor-only 一律 `Skipped in pi-agent-electron: …`，TERMS 之外 skill 还会叫模型用的 Cursor 内置（`/loop`、`/deslop`、`control-ui`、`control-cli`、`create-skill`、Custom Mode、Plan Mode、`/add-plugin`）也各有去向；`cloud_base_branch` 让 worker 在自己的分支上 `reset --hard`，不建固定名字的分支。`setup-pstack` 的 Step 0 看系统提示里有没有「Agent 不可用」那行，有则 `ask_question` 后跑脚本；Detect 与 Budget 经 `pstack_models` 取 id 与向下钳位的 tiers。

**Profile**：三个都带 `pistack_profile_rev`（`poteto-agent`/`pstack-worker` 为 `2`，`comment-sicko` 为 `4`）、`load_extensions: true`、`run_in_background: true`、`tools: read, bash, edit, write, grep, find, ls, ext:*` 与 `disallowed_tools: ext:pi-memory, ext:pstack-bridge/ask_question, ext:pstack-bridge/todo_write, ext:pstack-bridge/pstack_models`（放开会话级扩展如 `pi-fff`/`pi-lsp`，同时屏蔽记忆与主线程工具）。`comment-sicko` 额外屏蔽 `ext:pi-web-access` 并设 `load_skills: false` 与 `mcp: off`。

## 4. 相对 v2 砍掉的

生成器与它的检查、CI 与 dist 分支、`upstream.lock.json`、往 23 个 SKILL.md 插 adapter 行（改为 bridge 注入）、profile 的 `generated_by` 版本比较（改为缺失即写）。`pstack_models` 曾被砍掉，interrogate 审查证实本机模型的档位稀疏到让预算梯子失效后恢复。

## 5. 验收

- `npm test`（13 个用例：agent dir 规则、profile 选了 bridge、多选解析、注入块、Profile 三态、handler、pi-memory 先加载替换整段提示后 section 仍送达、built-ins 开/关、ask_question 四种会话、todo_write、clampTier、describeModels、pstack_models）与 `npm run typecheck` 绿。
- `npm run smoke`：以 `<仓库>/.tmp-agent` 为 agent dir，用 settings.json 的 `packages` 装本地包，SDK `DefaultResourceLoader` 加载——无 extension 错误、60 个 skill、bridge 注入渲染、三个 Profile 自写、三个工具在宿主 typebox 与 pi-ai 下可调、脚本合并写且幂等、pi-memory 先替换整段提示后 section 仍发送，共 24 项。
- 应用内冒烟：`docs/verify/smoke.md`。

## 6. 事实来源

`D:/Test/pistack-notes/`（上游盘点、宿主 API）与 SDK 1.8.0 的 `docs/{extensions,packages,skills,session-format}.md`；上游参考克隆 `D:/TEMP/cursor-plugins@ecaecf2a`。
