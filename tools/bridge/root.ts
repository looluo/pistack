/**
 * Where the bridge and its data live on disk.
 *
 *   packageRootFromModuleUrl  <packageRoot> from the entry module's URL: the build tree root
 *                             (`<packageRoot>/extensions/pstack-bridge.ts`, plan §3)
 *   profileSourcesDir         <packageRoot>/agents — the three Profiles the generator emits
 *   resolveAgentDir           the agent dir the bridge writes to (same rule as the host's `getAgentDir()`)
 *   defaultSessionDir         the cwd's default sessions directory, when the host reports none
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** `dirname(dirname(entry))`: the entry is `<packageRoot>/extensions/pstack-bridge.ts`. */
export function packageRootFromModuleUrl(url: string): string {
  return dirname(dirname(fileURLToPath(url)));
}
