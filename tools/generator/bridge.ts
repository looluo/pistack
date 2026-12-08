/**
 * The bridge step: the Bridge's own source modules, copied verbatim from `tools/bridge/` into
 * `extensions/` of the build tree (plan §3). The manifest loads `./extensions/pstack-bridge.ts`;
 * the entry imports its siblings by explicit `./x.ts` paths, so the whole set must land side by
 * side, byte-identical, with nothing else — tests and `testing/` helpers are not modules.
 *
 * Reading the directory is a deterministic input like the bare cache: the same sources build the
 * same bytes on every OS.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../upstream/paths.ts";
import { BuildError } from "./error.ts";
import { BRIDGE_PATH } from "./manifest.ts";
import { sortByPath } from "./tree.ts";
import type { TreeFile } from "./tree.ts";

/** `EXTENSIONS_DIR` of the tree, as a POSIX prefix. */
export const EXTENSIONS_DIR = "extensions";

/** Where `buildTree` reads the bridge from unless told otherwise. */
export function defaultBridgeDir(): string {
  return join(REPO_ROOT, "tools", "bridge");
}

/** A top-level TypeScript module that is not a test. */
export function isBridgeModule(name: string): boolean {
  return name.endsWith(".ts") && !name.endsWith(".test.ts");
}

/** Every bridge module as a tree file under `extensions/`, sorted; the entry must be among them. */
export function bridgeFiles(bridgeDir: string): TreeFile[] {
  if (!existsSync(bridgeDir)) {
    throw new BuildError(`${bridgeDir} is not a bridge source directory; it should hold pstack-bridge.ts and its modules (tools/bridge/)`);
  }
  const names = readdirSync(bridgeDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isBridgeModule(entry.name))
    .map((entry) => entry.name);
  if (!names.includes("pstack-bridge.ts")) {
    throw new BuildError(`${bridgeDir} has no pstack-bridge.ts: the manifest loads ./${BRIDGE_PATH}`);
  }
  return sortByPath(names.map((name) => ({ path: `${EXTENSIONS_DIR}/${name}`, mode: 0o644, bytes: readFileSync(join(bridgeDir, name)) })));
}
