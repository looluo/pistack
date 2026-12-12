# 用专属 Profile pstack-worker 承接 generalPurpose，不覆盖宿主内置的 general-purpose

宿主内置 `general-purpose` 是 `load_skills: false`、`mcp: "off"`，而 pstack 的 swarm / arena / recall worker 依赖 MCP 与 skill 导航（`recall:20`、`poteto-mode:88` 明写「agent mode 因为 readonly 剥 MCP」）。我们不按最初 plan 的建议在 `~/.pi/agent/agents/general-purpose.md` 全局覆盖内置 profile——那会影响用户所有非 pstack 的 Agent 调用——而是新建 `pstack-worker`，adapter 把 `generalPurpose` 与未指明类型映射过去。

## Consequences

- adapter 的 Subagent fields 表必须显式写「未指明 `subagent_type` 也用 `pstack-worker`」，否则 arena 候选会落到内置 profile。
- 三个 profile 都设 `load_extensions: true`、`tools: ..., ext:*` 与 `disallowed_tools: ext:pi-memory, ext:pstack-bridge/ask_question, ext:pstack-bridge/todo_write, ext:pstack-bridge/pstack_models`：放开会话级扩展（如 `pi-fff`、`pi-lsp`）并让子代理加载 bridge，同时屏蔽记忆写入与主线程专用工具。目录只广告 `setup-pstack`（其余 59 个 skill 上游带 `disable-model-invocation: true`），所以 profile 正文不说「目录列了 pstack skill」，而是给路径；`comment-sicko` 设 `load_skills: false` 省去全局技能目录开销。
