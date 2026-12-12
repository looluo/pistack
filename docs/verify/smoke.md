# 应用内冒烟清单

无头冒烟（`npm run smoke`）只能证明包装得对；下面这些要在 pi-agent-electron 里点一遍。前提：包已安装（README → Install），built-ins 尚未打开。

## 1. 装上、 reload

- [ ] `/reload` 后没有 extension 报错；`/skill:` 列表里有 pstack 的 60 个 skill（`poteto-mode`、`arena`、`recall`、`tdd`…）。若 `tdd`/`teach` 指向 `~/.agents/skills/`，那是同名压制（README 已知边界）。
- [ ] 发任意一条消息：右下/顶部出现一次警告「pistack: the Agent tool is off…」，带 `enable-builtins.mjs` 的完整路径。
- [ ] `~/.pi/agent/agents/` 下出现 `poteto-agent.md`、`comment-sicko.md`、`pstack-worker.md` 三个文件。
- [ ] 让模型复述系统提示里 `<pstack-root>` 与 `<pstack-adapter>` 的路径：应指向安装目录下的 `vendor/pstack` 与 `docs/harness/pi-electron.md`。

## 2. setup-pstack

- [ ] `/skill:setup-pstack`：第一个弹窗是 Step 0——模型先问是否打开 built-ins（单选，这是 `ask_question` 的 `ctx.ui.select`）。选是 → 它在 shell 跑 `node "<安装目录>/scripts/enable-builtins.mjs"` → 输出「enabled… kept: …」；`~/.pi/agent/agents/settings.json` 里 `"builtInEnabled": true`，其他键原样。模型说明：Agent 工具下一个会话才出现。
- [ ] 随后弹出单选框「Budget」（三个选项原样）。选 `medium`。
- [ ] Detect：模型调了 `pstack_models`（不是 `pi --list-models`），把 `<id>:<tier>` 写进角色行，档位都是该模型真实拥有的；`~/.pi/agent/pstack-models.md` 被整体覆盖，有 `# defaults: 3` 与 `# budget: medium (high)` 行。

## 3. 新会话：子代理与 widget

- [ ] 新开会话：没有「Agent tool is off」警告。
- [ ] `/skill:poteto-mode <一个小任务>`：编辑器上方出现 todolist widget（`[x]`/`[>]`/`[ ]` 行），随阶段更新；派出 `subagent_type: "poteto-agent"`，子代理回传报告，主线程汇报。
- [ ] 这一次开头的工具调用里没有对 `~/.cursor/rules/pstack-models.mdc` 的 `read`：模型先读 adapter，角色行取自系统提示里的 `<pstack-models>`。装了会整段替换系统提示的扩展（pi-memory 就是）时也必须成立。
- [ ] 子代理会话里若调用 `ask_question`，得到的是文本「You are a subagent; do not ask a human…」，没有弹窗。
- [ ] 子代理的系统提示里也有 `<pstack>` 节：在派给 `poteto-agent` 的 brief 里加一句「报告开头复述你系统提示里 `<pstack-root>` 的路径」，回报里应是安装目录下的 `vendor/pstack`（无头冒烟验不了这一点，只能在这里看）。
- [ ] `/skill:arena <一个 brief>`：N 个候选在**同一轮**并发派出（unstated `subagent_type` → 应写成 `pstack-worker`），judge 用 `explore` 或 `pstack-worker`；汇合后给出采纳结果。
- [ ] `/skill:no-comments`：派出 `comment-sicko`，只改注释。

## 4. 读会话

- [ ] `/skill:recall <主题>`：模型从 `<pstack-session-dir>`（系统提示里的那条）读 `.jsonl`，说出之前会话里做过什么；不是去 `~/.cursor/…`。
- [ ] 在一个有多个 worktree 的仓库跑 `bash <安装目录>/vendor/pstack/skills/poteto-mode/scripts/worktree-audit.sh`：表格里 `LAST_CHAT` 列有日期（Windows 上不是 `-`）。

## 5. 多选与取消

- [ ] `/skill:automate-me` 或任意触发 `allow_multiple: true` 的提问：出现的是文本输入框，标题带编号选项，提示「Reply with numbers separated by commas」；输入 `1,3` 回流两项。
- [ ] 单选框按 Esc：模型回复「cancelled」并不替用户作答，后续问题记为 not asked。

## 6. 收尾

- [ ] `pi remove git:github.com/looluo/pistack`（或从 settings.json 删掉那一行）：skill 消失；`~/.pi/agent/agents/` 的三个 profile 留着（README 已知边界），要清就手删。
- [ ] 再装一次：带用户自定义 `model:` 的 Profile 保留原样；旧版 `pistack_profile_rev` 或 legacy v1（`extensions: pstack-bridge`）在下次会话启动时自动原子升级到最新模板。
