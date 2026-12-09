## Agent skills

### Issue tracker

Issues are tracked in this repo's GitHub Issues (`looluo/pistack`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Repository

The repo root is a Pi package. `vendor/pstack/` is a byte-for-byte copy of upstream pstack: never edit it by hand — the one allowed patch, and how to bump, are in `docs/vendor-patches.md`. The host differences live in `extensions/pstack-bridge.ts`, `docs/harness/pi-electron.md` and `agents/`; the design is `docs/plan-v3.md`.

Verify with `npm test` and `npm run smoke` (the smoke stays inside `.tmp-agent/`, the tests inside a temp folder). Never run `pi` against the real `~/.pi/agent` from this repo: set `PI_CODING_AGENT_DIR` to a scratch dir first.
