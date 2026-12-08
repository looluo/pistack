/**
 * The host's built-in subagents (`general-purpose`, `explore`, `plan`) are off until
 * `<agentDir>/agents/settings.json` holds `"builtInEnabled": true`; until then the `Agent`
 * tool is not registered at all (host `subagent-settings.ts`, `subagent-extension.ts`).
 * pstack's skills dispatch through `Agent`, so the bridge tells the model and the user.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Path of the subagent settings file, relative to the agent dir. */
export const SUBAGENT_SETTINGS_REL = "agents/settings.json";

/** `true` only when the file says `"builtInEnabled": true`; missing or unparsable means off. */
export function readBuiltInEnabled(agentDir: string): boolean {
  const file = join(agentDir, ...SUBAGENT_SETTINGS_REL.split("/"));
  if (!existsSync(file)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  return typeof parsed === "object" && parsed !== null && (parsed as { builtInEnabled?: unknown }).builtInEnabled === true;
}
