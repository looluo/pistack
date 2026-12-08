/**
 * System-prompt injection for `before_agent_start` (plan §7 row 1, plan §2 #2).
 *
 * The handler must *mutate* `event.systemPromptOptions` and return nothing: a returned
 * `systemPrompt` replaces the whole prompt for the turn. The mutable place for our content is
 * `systemPromptOptions.sections` — "custom XML-wrapped sections keyed by tag name"
 * (`docs/extensions.md` → before_agent_start) — so everything we add lives in one section the
 * host diffs on its own: `<pstack>` wrapping the blocks below.
 *
 *   <pstack-models>…</pstack-models>   contents of <agentDir>/pstack-models.md; omitted silently when missing
 *   <pstack-session-dir path="…"/>     where this session's .jsonl files go (skills such as recall read them)
 *   <pstack-root path="…"/>            the build tree root: skills/, docs/, agents/ (poteto-help reports it)
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BeforeAgentStartEvent, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";

/** `sections` key the host wraps as `<pstack>…</pstack>`. Must match `/^[a-z][a-z0-9_-]*$/`. */
export const PSTACK_SECTION = "pstack";

/** File `setup-pstack` writes (`~/.pi/agent/pstack-models.md`); the adapter's counterpart of pstack-models.mdc. */
export const MODELS_FILE = "pstack-models.md";

export interface InjectionInput {
  agentDir: string;
  /** Directory this session's files go to — the host's `ctx.sessionManager.getSessionDir()` when it has one. */
  sessionDir: string;
  /** Build tree root: `packageRootFromModuleUrl(import.meta.url)` of the entry. */
  packageRoot: string;
}

/** A path as the model should copy it into a shell or a `read` call: forward slashes on every platform. */
function slashes(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Self-closing tag. Only `"` needs escaping; `&` and `<` stay literal so the model copies the path verbatim. */
function tag(name: string, path: string): string {
  return `<${name} path="${slashes(path).replaceAll('"', "&quot;")}"/>`;
}

/** The blocks, in prompt order: models (when present), session dir, package root. */
export function buildInjectionBlocks(input: InjectionInput): string[] {
  const blocks: string[] = [];
  const models = join(input.agentDir, MODELS_FILE);
  if (existsSync(models)) {
    const content = readFileSync(models, "utf8").trim();
    if (content) blocks.push(`<pstack-models>\n${content}\n</pstack-models>`);
  }
  blocks.push(tag("pstack-session-dir", input.sessionDir));
  blocks.push(tag("pstack-root", input.packageRoot));
  return blocks;
}

/**
 * Put `blocks` into `event.systemPromptOptions.sections[PSTACK_SECTION]`, replacing that section's
 * previous content. Returns nothing — a handler that returns `systemPrompt` would replace the
 * whole prompt. With no blocks the section is left alone.
 */
export function applyBeforeAgentStart(
  event: Pick<BeforeAgentStartEvent, "systemPromptOptions">,
  blocks: readonly string[],
): void {
  if (blocks.length === 0) return;
  const options: NormalizedBuildSystemPromptOptions = event.systemPromptOptions;
  options.sections[PSTACK_SECTION] = blocks.join("\n");
}
