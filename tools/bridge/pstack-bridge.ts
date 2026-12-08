/**
 * pstack-bridge — the Bridge (GLOSSARY.md): the Pi extension that closes the gaps between the
 * host and pstack's skills. Loaded by the host as `extensions/pstack-bridge.ts` from the package
 * root named in the manifest; siblings are imported with explicit `.ts` paths so the tree the
 * generator copies keeps working as-is. Public SDK API only (ADR 0004); the SDK is imported for
 * types alone, never at runtime.
 *
 * Session start (`before_agent_start`, every turn — the host rebuilds `systemPromptOptions`
 * from its base each time, so nothing accumulates):
 *   1. Profiles  — copy the three the package ships into `<agentDir>/agents/` (same version: untouched)
 *   2. Prompt    — add one `<pstack>` section: models file, session dir, package root, and a line
 *                  saying the `Agent` tool is missing while the host's built-in subagents are off
 *   3. Notify    — tell the user how to enable the built-ins, once per session, when there is a UI
 *
 * Tickets #7/#8 add tools (`pi.registerTool`) and commands next to the handler below.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { askQuestionTool } from "./ask-question.ts";
import { disabledPromptLine, notifyIfDisabled, readBuiltInEnabled } from "./builtin.ts";
import { applyBeforeAgentStart, buildInjectionBlocks } from "./inject.ts";
import { ensureProfiles } from "./profiles.ts";
import { defaultSessionDir, packageRootFromModuleUrl, profileSourcesDir, resolveAgentDir } from "./root.ts";
import { todoWriteTool } from "./todo-write.ts";

export default function pstackBridge(pi: ExtensionAPI): void {
  const packageRoot = packageRootFromModuleUrl(import.meta.url);
  const sourcesDir = profileSourcesDir(packageRoot);
  let warnedBuiltIns = false;

  pi.on("before_agent_start", (event, ctx) => {
    const agentDir = resolveAgentDir();
    ensureProfiles({ agentDir, sourcesDir });

    const builtInEnabled = readBuiltInEnabled(agentDir);
    // `""` when the session is not persisted: fall back to the cwd's default directory.
    const sessionDir = ctx.sessionManager.getSessionDir() || defaultSessionDir(ctx.cwd, agentDir);
    const blocks = buildInjectionBlocks({ agentDir, sessionDir, packageRoot });
    if (!builtInEnabled) blocks.push(disabledPromptLine(agentDir));
    applyBeforeAgentStart(event, blocks);

    if (!warnedBuiltIns) warnedBuiltIns = notifyIfDisabled(ctx, builtInEnabled, agentDir);
  });

  // The interaction tools (plan §7 rows 3–4): Cursor's AskQuestion and the todolist, on Pi's UI.
  pi.registerTool(askQuestionTool);
  pi.registerTool(todoWriteTool(pi));
}
