/**
 * The host's built-in subagents (`general-purpose`, `explore`, `plan`) are off until
 * `<agentDir>/agents/settings.json` holds `"builtInEnabled": true`; until then the `Agent`
 * tool is not registered at all (host `subagent-settings.ts`, `subagent-extension.ts`).
 * pstack's skills dispatch through `Agent`, so the bridge tells the model and the user.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { toSlashPath } from "./root.ts";

/** Path of the subagent settings file, relative to the agent dir. */
export const SUBAGENT_SETTINGS_REL = "agents/settings.json";

export function subagentSettingsPath(agentDir: string): string {
  return join(agentDir, ...SUBAGENT_SETTINGS_REL.split("/"));
}

/** `true` only when the file says `"builtInEnabled": true`; missing or unparsable means off. */
export function readBuiltInEnabled(agentDir: string): boolean {
  const file = subagentSettingsPath(agentDir);
  if (!existsSync(file)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  return typeof parsed === "object" && parsed !== null && (parsed as { builtInEnabled?: unknown }).builtInEnabled === true;
}

/** One prompt line while the `Agent` tool is missing, so skills do not wait for a delegate that cannot run. */
export function disabledPromptLine(agentDir: string): string {
  return `pstack: the Agent tool (subagents) is unavailable because Pi's built-in subagents are disabled; do not call Agent, run delegated steps in the main thread. The user enables it with "builtInEnabled": true in ${toSlashPath(subagentSettingsPath(agentDir))}.`;
}

/** What the user sees: the tool is off, and how to turn it on. */
export function disabledWarning(agentDir: string): string {
  return `pistack: the Agent tool is off — Pi's built-in subagents are disabled, so pstack skills cannot delegate. To enable: set "builtInEnabled": true in ${toSlashPath(subagentSettingsPath(agentDir))}, then reload.`;
}

/**
 * With built-ins off and a UI that shows notifications, tell the user how to enable them.
 * Returns whether a notification was shown (print mode has no UI: nothing is shown).
 */
export function notifyIfDisabled(ctx: Pick<ExtensionContext, "hasUI" | "ui">, builtInEnabled: boolean, agentDir: string): boolean {
  if (builtInEnabled || !ctx.hasUI) return false;
  ctx.ui.notify(disabledWarning(agentDir), "warning");
  return true;
}
