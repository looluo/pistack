/**
 * Where the bridge and its data live on disk.
 *
 *   packageRootFromModuleUrl  <packageRoot> from the entry module's URL: the build tree root
 *                             (`<packageRoot>/extensions/pstack-bridge.ts`, plan §3)
 *   profileSourcesDir         <packageRoot>/agents — the three Profiles the generator emits
 *   resolveAgentDir           the agent dir the bridge writes to (same rule as the host's `getAgentDir()`)
 *   defaultSessionDir         the cwd's default sessions directory, when the host reports none
 *   toSlashPath               a path as the model should copy it: forward slashes on every platform
 */
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** `dirname(dirname(entry))`: the entry is `<packageRoot>/extensions/pstack-bridge.ts`. */
export function packageRootFromModuleUrl(url: string): string {
  return dirname(dirname(fileURLToPath(url)));
}

/** `<packageRoot>/agents`, where the generator puts the Profiles the bridge copies into the agent dir. */
export function profileSourcesDir(packageRoot: string): string {
  return join(packageRoot, "agents");
}

/**
 * The agent dir, by the host's own rule (`config.js` `getAgentDir()`, which pi-web uses too):
 * `PI_CODING_AGENT_DIR` — set by `--agent-dir` at startup, `~` expanded — else `~/.pi/agent`.
 * No SDK accessor for it exists on `pi` or `ctx`, so read the variable, and read it per call:
 * the host sets it after modules load.
 */
export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const fromEnv = env.PI_CODING_AGENT_DIR;
  if (fromEnv) {
    if (fromEnv === "~") return home;
    if (fromEnv.startsWith("~/") || (process.platform === "win32" && fromEnv.startsWith("~\\"))) return join(home, fromEnv.slice(2));
    return fromEnv;
  }
  return join(home, ".pi", "agent");
}

/**
 * The cwd's default sessions directory, `<agentDir>/sessions/--<cwd>--`, with the host's slug rule
 * (`session-manager.js` `getDefaultSessionDirPath`): drop the leading separator, then `/`, `\` and
 * `:` become `-` (so `D:\proj` → `--D--proj--`). Only for a session that reports no directory
 * (`getSessionDir()` is `""` when the session is not persisted); creates nothing.
 */
export function defaultSessionDir(cwd: string, agentDir: string): string {
  const slug = resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-");
  return join(resolve(agentDir), "sessions", `--${slug}--`);
}

/** Forward slashes on every platform, as the host renders `cwd` in the prompt. */
export function toSlashPath(p: string): string {
  return p.replace(/\\/g, "/");
}
