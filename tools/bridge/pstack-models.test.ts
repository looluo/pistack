import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { SUBAGENT_SETTINGS_REL } from "./builtin.ts";
import { BUDGET_TIERS, PSTACK_MODELS_TOOL, THINKING_LADDER, clampTier, describeModels, pstackModelsTool } from "./pstack-models.ts";
import { fakeCtx, fakePi, runTool, slashes, tempAgentDir, textOf, useEnv, type FakeModel } from "./testing/fake-pi.ts";

/** Every level pi knows, low to high: the host's answer for a reasoning model with no per-level mapping. */
const FULL = ["off", "minimal", "low", "medium", "high"];

/** An absolute cwd and the slug the host's rule gives it: leading separator dropped, `:` becomes `-` (Windows only here). */
const CWD = process.platform === "win32" ? "D:\\proj" : "/proj";
const SLUG = process.platform === "win32" ? "--D--proj--" : "--proj--";

/** A model as the scripted registry lists it, cast to the host's type for `describeModels`. */
function model(provider: string, id: string, fields: Pick<FakeModel, "reasoning" | "thinkingLevelMap">): Model<Api> {
  return { provider, id, ...fields } as unknown as Model<Api>;
}

test("clampTier: the highest level the model supports at or below the budget's level", () => {
  assert.equal(clampTier(["minimal", "low", "medium", "high"], "large"), "high", "no xhigh: one step down");
  assert.equal(clampTier(["off", "minimal", "low", "medium", "high", "xhigh", "max"], "large"), "xhigh", "has it: kept — and max is above pstack's ceiling");
  assert.equal(clampTier(["low", "medium"], "small"), "medium");
  assert.equal(clampTier(["low", "high", "max"], "large"), "high", "medium is unsupported: down to low's neighbour below xhigh, never up to max");
  assert.equal(clampTier(["low", "high", "max"], "small"), "low");
  assert.equal(clampTier(["medium", "high", "xhigh"], "small"), "medium");
  assert.equal(clampTier(["medium", "high", "low"], "small"), "medium", "the list need not be sorted");
  assert.equal(clampTier(["minimal", "low", "medium", "high"], "medium"), "high", "the `medium` budget names `high`: a model with it keeps it");
  assert.equal(clampTier(["low", "ultra", "high"], "small"), "low", "a level pi does not know is ignored, not chosen and not thrown on");
});

test("clampTier never answers `off`: a budget means some reasoning, so a model with none at or below it gets no tier", () => {
  // 58 catalog models support exactly ["off","high"]: `small` must not switch their thinking off.
  assert.equal(clampTier(["off", "high"], "small"), undefined);
  assert.equal(clampTier(["off", "high"], "medium"), "high");
  assert.equal(clampTier(["off", "low", "high"], "small"), "low");
  assert.equal(clampTier(["off"], "large"), undefined, "a model that cannot reason serves no budget");
});

test("clampTier reports instead of throwing: an empty list or a tier pstack has no budget for is `undefined`", () => {
  assert.equal(clampTier([], "large"), undefined);
  assert.equal(clampTier(["low", "medium", "high"], "unlimited"), undefined, "Cursor's retired `# budget: unlimited`");
  assert.equal(clampTier(["low"], ""), undefined);
  // A model with every level runs at exactly the level each budget names.
  for (const tier of Object.keys(BUDGET_TIERS)) assert.equal(clampTier(THINKING_LADDER, tier), BUDGET_TIERS[tier as keyof typeof BUDGET_TIERS]);
  assert.equal(clampTier(FULL, "large"), "high", "…while one without xhigh is lowered under large only");
});

test("the budget tiers are setup-pstack's three options, and the ladder is pi's own order", () => {
  assert.deepEqual(BUDGET_TIERS, { large: "xhigh", medium: "high", small: "medium" });
  assert.deepEqual(THINKING_LADDER, [...MODEL_THINKING_LEVELS], "pi-ai MODEL_THINKING_LEVELS, in its order");
});

test("the ladder orders every level the host reports for every model of the built-in catalog", () => {
  const catalog = getBuiltinProviders().flatMap((provider) => getBuiltinModels(provider));
  assert.ok(catalog.length > 1000, `the pi-ai catalog is loaded (${catalog.length} models)`);
  const shapes = new Set<string>();
  for (const entry of catalog) {
    const levels = getSupportedThinkingLevels(entry);
    shapes.add(JSON.stringify(levels));
    const ranks = levels.map((level) => THINKING_LADDER.indexOf(level));
    assert.ok(ranks.every((rank) => rank >= 0), `${entry.provider}/${entry.id}: ${levels.join(",")} are all on the ladder`);
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), `${entry.provider}/${entry.id}: low to high`);
  }
  assert.ok(shapes.size > 20, `the catalog exercises many shapes (${shapes.size})`);
});

test("describeModels: one entry per provider/modelId, sorted, with the host's levels and each budget pre-clamped", () => {
  const opus = model("anthropic", "claude-opus-5-5", { reasoning: true });
  const glm = model("zhipu", "glm-5", { reasoning: true, thinkingLevelMap: { xhigh: "max" } });
  const fast = model("openai", "gpt-5-mini", { reasoning: false });
  const report = describeModels([glm, opus, glm, fast, opus]);

  assert.deepEqual(report, [
    { id: "anthropic/claude-opus-5-5", thinkingLevels: FULL, tiers: { large: "high", medium: "high", small: "medium" } },
    { id: "openai/gpt-5-mini", thinkingLevels: ["off"], tiers: { large: null, medium: null, small: null } },
    { id: "zhipu/glm-5", thinkingLevels: [...FULL, "xhigh"], tiers: { large: "xhigh", medium: "high", small: "medium" } },
  ]);
  assert.deepEqual(describeModels([]), []);
});

/** Call the tool as the host does, with the agent dir in a temp folder and a scripted registry. */
async function listed(t: TestContext, opts: { models?: FakeModel[]; noRegistry?: boolean; cwd?: string; sessionDir?: string } = {}) {
  const agentDir = tempAgentDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const pi = fakePi();
  pi.registerTool(pstackModelsTool);
  const user = fakeCtx({ models: opts.models, noRegistry: opts.noRegistry, cwd: opts.cwd, sessionDir: opts.sessionDir });
  const result = await runTool(pi, PSTACK_MODELS_TOOL, {}, user.ctx);
  return { agentDir, result, text: textOf(result), user };
}

test("pstack_models takes no parameters and is a read-only listing for setup-pstack", () => {
  assert.equal(pstackModelsTool.name, PSTACK_MODELS_TOOL);
  assert.deepEqual((pstackModelsTool.parameters as { properties?: object }).properties, {});
  assert.match(pstackModelsTool.description, /setup-pstack/);
});

test("pstack_models answers compact JSON: session dir, builtInEnabled, agent dir, the budgets, and the available models with pre-clamped tiers", async (t) => {
  const opus = { provider: "anthropic", id: "claude-opus-5-5", reasoning: true };
  const glm = { provider: "zhipu", id: "glm-5", reasoning: true, thinkingLevelMap: { xhigh: "max" } };
  const { agentDir, text, user } = await listed(t, { models: [glm, opus, glm], cwd: "D:\\proj", sessionDir: "D:\\elsewhere\\sessions" });
  const report = JSON.parse(text);

  assert.deepEqual(report, {
    sessionDir: "D:/elsewhere/sessions",
    builtInEnabled: false,
    agentDir: slashes(agentDir),
    budgetTiers: { large: "xhigh", medium: "high", small: "medium" },
    models: [
      { id: "anthropic/claude-opus-5-5", thinkingLevels: FULL, tiers: { large: "high", medium: "high", small: "medium" } },
      { id: "zhipu/glm-5", thinkingLevels: [...FULL, "xhigh"], tiers: { large: "xhigh", medium: "high", small: "medium" } },
    ],
  });
  assert.deepEqual(user.registryCalls, ["getAvailable"], "asked once, and only the credentialed list");
  assert.equal(user.dialogs.length, 0, "no dialog");
});

test("only the credentialed list is reported: the registry's full catalogue never reaches the answer", async (t) => {
  const { text, user } = await listed(t, { models: [{ provider: "anthropic", id: "claude-opus-5-5", reasoning: true }] });
  assert.deepEqual(
    JSON.parse(text).models.map((m: { id: string }) => m.id),
    ["anthropic/claude-opus-5-5"],
  );
  assert.ok(!text.includes("gpt-never-credentialed"));
  assert.ok(!user.registryCalls.includes("getAll"), "getAll (every model, credentialed or not) is never read");
});

test("an ephemeral session gets the cwd's default sessions dir, and builtInEnabled follows the agent dir's settings.json", async (t) => {
  const agentDir = tempAgentDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const pi = fakePi();
  pi.registerTool(pstackModelsTool);
  const run = () => runTool(pi, PSTACK_MODELS_TOOL, {}, fakeCtx({ cwd: CWD }).ctx);

  const report = JSON.parse(textOf(await run()));
  assert.equal(report.sessionDir, `${slashes(agentDir)}/sessions/${SLUG}`);
  assert.equal(report.agentDir, slashes(agentDir));
  assert.equal(report.builtInEnabled, false, "no settings.json: off, the host default");

  mkdirSync(join(agentDir, "agents"));
  const settings = join(agentDir, ...SUBAGENT_SETTINGS_REL.split("/"));
  const written = JSON.stringify({ version: 1, builtInEnabled: true, disabledBuiltIns: ["plan"] });
  writeFileSync(settings, written);
  assert.equal(JSON.parse(textOf(await run())).builtInEnabled, true, "read again per call, as the host does per session");
  assert.equal(readFileSync(settings, "utf8"), written, "a read-only tool: the file is untouched");
});

test("no model with credentials is an empty list, not an error: the skill then asks the user for model ids", async (t) => {
  const { result, text } = await listed(t, {});
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(text).models, []);
});

test("a host without a model registry gets clear error text, and nothing is thrown", async (t) => {
  const { result, text } = await listed(t, { noRegistry: true });
  assert.equal(result.isError, true);
  assert.match(text, /^pstack_models: /);
  assert.match(text, /model registry/);
  assert.throws(() => JSON.parse(text), "error text, not a half report");
});

test("a registry that throws or answers nonsense is reported too", async (t) => {
  const agentDir = tempAgentDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const pi = fakePi();
  pi.registerTool(pstackModelsTool);
  const ctx = () => ({ hasUI: true, cwd: "/proj", sessionManager: { getSessionDir: () => "" } });

  const broken = await pi.tool(PSTACK_MODELS_TOOL).execute("call", {} as never, undefined, undefined as never, {
    ...ctx(),
    modelRegistry: { getAvailable: () => { throw new Error("models.json is not valid JSON"); } },
  } as never);
  assert.equal(broken.isError, true);
  assert.match(textOf(broken), /pstack_models: .*models\.json is not valid JSON/);

  const nonsense = await pi.tool(PSTACK_MODELS_TOOL).execute("call", {} as never, undefined, undefined as never, {
    ...ctx(),
    modelRegistry: { getAvailable: () => "all of them" },
  } as never);
  assert.equal(nonsense.isError, true);
  assert.match(textOf(nonsense), /pstack_models: /);
});
