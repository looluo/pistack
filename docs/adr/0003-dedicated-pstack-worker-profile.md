# 用专属 Profile pstack-worker 承接 generalPurpose，不覆盖宿主内置的 general-purpose

宿主内置 `general-purpose` 是 `load_skills: false`、`mcp: "off"`，而 pstack 的 swarm / arena / recall worker 依赖 MCP 与 skill 导航（`recall:20`、`poteto-mode:88` 明写「agent mode 因为 readonly 剥 MCP」）。我们不按最初 plan 的建议在 `~/.pi/agent/agents/general-purpose.md` 全局覆盖内置 profile——那会影响用户所有非 pstack 的 Agent 调用——而是新建 `pstack-worker`，adapter 把 `generalPurpose` 与未指明类型映射过去。

## Consequences

- adapter 的 Subagent fields 表必须显式写「未指明 `subagent_type` 也用 `pstack-worker`」，否则 arena 候选会落到内置 profile。
