/**
 * `pstack_models` — read-only model discovery for `setup-pstack` (plan §7 row 5; plan §2 #14).
 *
 * `setup-pstack` step 1 wants "the model slugs you can pass to a `Task` subagent", and what it
 * writes is a model *and* its effort. `pi --list-models` says only whether a model thinks, never at
 * which levels, so the Bridge asks the host instead:
 *
 *   ctx.modelRegistry.getAvailable()  the list behind `pi --list-models`: the chat models of the
 *                                     providers whose credentials work, and nothing else
 *   getSupportedThinkingLevels(model) pi-ai's own answer to "which levels may this model run at",
 *                                     low to high in cost (`off` included when the model has it)
 *
 * The answer is one compact JSON text, so the model reads it at a glance:
 *
 *   { sessionDir, builtInEnabled, agentDir,
 *     budgetTiers: { large: "xhigh", medium: "high", small: "medium" },
 *     models: [{ id: "provider/modelId", thinkingLevels: [ … low → high ],
 *                tiers: { large, medium, small } }] }
 *
 * `tiers` is each budget pre-clamped for that model ({@link clampTier}): the highest reasoning level
 * the model supports *at or below* the budget's level. Pre-clamped on purpose, and downward: the host
 * clamps a level a model lacks the other way — up to the next one it has (pi-ai `clampThinkingLevel`,
 * which `AgentSession` applies) — so a role line holding an unsupported level would quietly run
 * *above* the user's budget. `null` means the model has no level that low and the role needs a choice.
 *
 * A host that exposes no registry to extensions (an old build) or whose registry fails gets clear
 * error text, never a throw and never a half report. Public SDK API only (ADR 0004): `pi-ai` is a
 * host-provided package (docs/packages.md → Declare dependencies), imported here for one function.
 */
import type { AgentToolResult, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import type { Static } from "typebox";
import { Type } from "typebox";
import { readBuiltInEnabled } from "./builtin.ts";
import { defaultSessionDir, resolveAgentDir, toSlashPath } from "./root.ts";

export const PSTACK_MODELS_TOOL = "pstack_models";

/**
 * pstack's budgets (Upstream `setup-pstack/SKILL.md:34-38`), each naming the effort a role with an
 * `xhigh` default lands at: `large` keeps it, `medium` lowers it one step, `small` two, on the ladder
 * `xhigh` > `high` > `medium` > `low`. No role runs above `xhigh`.
 */
export const BUDGET_TIERS = { large: "xhigh", medium: "high", small: "medium" } as const;
export type BudgetTier = keyof typeof BUDGET_TIERS;

/**
 * pi's thinking levels in ascending order of cost — pi-ai's `MODEL_THINKING_LEVELS`, the order
 * {@link getSupportedThinkingLevels} lists them in. `max` sits above pstack's ceiling, so a budget
 * never selects it; it is here so a model's `max` ranks above its `xhigh`.
 */
export const THINKING_LADDER: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The level a budget names, or `undefined` for a tier that is not one of pstack's budgets. */
function budgetLevel(tier: string): string | undefined {
  return Object.hasOwn(BUDGET_TIERS, tier) ? BUDGET_TIERS[tier as BudgetTier] : undefined;
}

/**
 * The level a model runs at under a budget: the highest level in `levels` — the host's list for that
 * model — that is at or below the budget's level. A model without `xhigh` under `large` runs one step
 * lower; one with it keeps it. `off` is never the answer: a budget always means some reasoning, so a
 * model whose only level that low is `off` gets `undefined`, as does an empty `levels`, a model with
 * nothing at or below the budget, or a tier pstack has no budget for. Reported by the caller, never thrown.
 */
export function clampTier(levels: readonly string[], tier: string): string | undefined {
  const target = budgetLevel(tier);
  if (target === undefined) return undefined;
  const ceiling = THINKING_LADDER.indexOf(target);
  let best: string | undefined;
  let bestRank = -1; // below `off`
  for (const level of levels) {
    const rank = THINKING_LADDER.indexOf(level);
    // Unknown to pi, `off`, or above the budget: not a candidate.
    if (rank <= 0 || rank > ceiling) continue;
    if (rank > bestRank) {
      best = level;
      bestRank = rank;
    }
  }
  return best;
}

/** One model as the answer lists it. */
export interface ModelReport {
  /** `provider/modelId`: what the `Agent` tool's `model` takes, before any `:<thinking>` suffix. */
  id: string;
  /** The levels the host lets this model run at, low to high — pi-ai's list verbatim, `off` included when supported. */
  thinkingLevels: string[];
  /** For each budget, the level the model runs at ({@link clampTier}); `null` when it has none that low. */
  tiers: Record<BudgetTier, string | null>;
}

/** The whole answer, before it is serialized. */
export interface PstackModelsReport {
  /** Where this session's files go: the host's directory, else the cwd's default. Forward slashes. */
  sessionDir: string;
  /** Whether the host's `Agent` tool is on in a new session (`<agentDir>/agents/settings.json`). */
  builtInEnabled: boolean;
  /** Forward slashes: the model copies it into paths it shows the user. */
  agentDir: string;
  budgetTiers: typeof BUDGET_TIERS;
  models: ModelReport[];
}

/** `models` of the answer: one entry per `provider/modelId` (repeats dropped), sorted by id. */
export function describeModels(available: readonly Model<Api>[]): ModelReport[] {
  const seen = new Set<string>();
  const report: ModelReport[] = [];
  for (const model of available) {
    const id = `${model.provider}/${model.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const thinkingLevels = getSupportedThinkingLevels(model);
    report.push({ id, thinkingLevels, tiers: tierLevels(thinkingLevels) });
  }
  // Code-unit order, as `sortByPath` sorts the tree: the same on every OS and locale.
  return report.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function tierLevels(thinkingLevels: readonly string[]): Record<BudgetTier, string | null> {
  return { large: clampTier(thinkingLevels, "large") ?? null, medium: clampTier(thinkingLevels, "medium") ?? null, small: clampTier(thinkingLevels, "small") ?? null };
}

/** The whole report from what the host and the environment say. */
export function buildReport(available: readonly Model<Api>[], ctx: Pick<ExtensionToolContext, "cwd" | "sessionManager">): PstackModelsReport {
  const agentDir = resolveAgentDir();
  // `""` when the session is not persisted: the cwd's default directory, as the entry computes it.
  const sessionDir = ctx.sessionManager.getSessionDir() || defaultSessionDir(ctx.cwd, agentDir);
  return {
    sessionDir: toSlashPath(sessionDir),
    builtInEnabled: readBuiltInEnabled(agentDir),
    agentDir: toSlashPath(agentDir),
    budgetTiers: BUDGET_TIERS,
    models: describeModels(available),
  };
}

export const PstackModelsParams = Type.Object({});

/** What the result keeps for renderers and scripts; `content` carries the JSON — or the reason there is none. */
export type PstackModelsDetails = { outcome: "listed"; report: PstackModelsReport } | { outcome: "unavailable"; reason: string };

function error(reason: string): AgentToolResult<PstackModelsDetails> {
  return { content: [{ type: "text", text: `pstack_models: ${reason}` }], details: { outcome: "unavailable", reason }, isError: true };
}

const NO_REGISTRY =
  "this host exposes no model registry to extensions (ctx.modelRegistry is missing), so the available models cannot be " +
  "listed here. Ask the user which <provider>/<modelId> to use; `pi --list-models` names them, but not their thinking levels.";

export const pstackModelsTool: ToolDefinition<typeof PstackModelsParams, PstackModelsDetails> = {
  name: PSTACK_MODELS_TOOL,
  label: "pstack models",
  description:
    "List the models this session can give a subagent, with the thinking levels each one supports and the level pstack " +
    "would use for it under each budget (large, medium, small). Read-only, no arguments. Returns compact JSON: " +
    "{ sessionDir, builtInEnabled, agentDir, budgetTiers, models: [{ id: \"provider/modelId\", thinkingLevels, tiers }] }. " +
    "Only models whose provider has working credentials appear. Use it for setup-pstack's Detect step and whenever a " +
    "pstack skill needs a model id with a thinking level; `pi --list-models` does not say which levels a model has.",
  promptSnippet: "List the models available for subagents with their thinking levels (pstack's setup-pstack uses it).",
  promptGuidelines: [
    "When a pstack skill asks for the available models or their thinking levels (setup-pstack step 1), call pstack_models; never shell out to `pi --list-models`.",
    "Write a model into a pstack role line as `<id>:<level>`, taking the level from that model's `tiers` for the chosen budget, so it never exceeds the budget or the model.",
  ],
  parameters: PstackModelsParams,

  async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
    // An old host, or a stand-in: no registry to ask. Reported, so the skill falls back to asking the user.
    const registry = ctx.modelRegistry;
    if (typeof registry?.getAvailable !== "function") return error(NO_REGISTRY);
    let available: unknown;
    try {
      available = registry.getAvailable();
    } catch (err) {
      return error(`the host's model registry failed: ${(err as Error).message}`);
    }
    if (!Array.isArray(available)) return error(`the host's model registry returned no model list (${typeof available}).`);
    const report = buildReport(available as Model<Api>[], ctx);
    return { content: [{ type: "text", text: JSON.stringify(report) }], details: { outcome: "listed", report } };
  },
};
