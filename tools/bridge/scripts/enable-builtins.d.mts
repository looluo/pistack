/**
 * Types of `enable-builtins.mjs` for the tests in this repo. The build tree ships the `.mjs` alone
 * (plain Node, no TypeScript), so this file stays out of it.
 */

/** What {@link mergeBuiltInEnabled} did to the file. */
export interface MergeResult {
  /** The settings file, as the host names paths on this platform. */
  path: string;
  /** `created`: there was no file. `updated`: the switch changed. `unchanged`: the file already held the value; nothing written. */
  action: "created" | "updated" | "unchanged";
  /** The other keys of the file, in its order. */
  kept: string[];
}

/** `<agentDir>/agents/settings.json`, relative to the agent dir. */
export const SETTINGS_REL: "agents/settings.json";

/**
 * The agent dir by the host's rule: `PI_CODING_AGENT_DIR` (`~` expanded) else `~/.pi/agent` under `home`.
 */
export function resolveAgentDir(env?: NodeJS.ProcessEnv, home?: string): string;

/**
 * Set `builtInEnabled` in `<agentDir>/agents/settings.json`, keeping every other key and its order.
 * Rejects (nothing written) when the file exists and is not a JSON object.
 */
export function mergeBuiltInEnabled(agentDir: string, enabled?: boolean): MergeResult;

/** The CLI: 0 ok, 1 failure. */
export function main(argv?: string[], io?: { log(line: string): void; error(line: string): void }): number;
