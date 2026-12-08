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
import { BRIDGE_PATH, HOST_PROVIDED_PACKAGES } from "./manifest.ts";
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

/**
 * The bare packages a module loads at run time: every `import` / `export … from` whose specifier is
 * neither relative nor `node:`, minus the type-only ones (`import type`, and braces that hold
 * `type` names alone). A scan of the source, not a parser: it reads the import style of
 * `tools/bridge/`, `manifest.test.ts` pins the forms it must know, and a dynamic `import()` is not
 * seen. First-seen order, without repeats.
 */
export function runtimeImports(source: string): string[] {
  const found = new Set<string>();
  // (import | export) [type] <clause, which may span lines> "specifier". The clause holds identifiers,
  // braces, commas, `*` and spaces only, so `export default function f(x: T) {` never reaches a later quote.
  const statement = /^[ \t]*(?:import|export)\s+(type\s+)?([\w$*{},\s]*?)\s*["']([^"']+)["']/gm;
  for (const match of source.matchAll(statement)) {
    if (match[1]) continue; // `import type …`
    const clause = match[2]!.replace(/\s*from\s*$/, "").trim();
    if (clause && typeOnlyClause(clause)) continue;
    const specifier = match[3]!;
    if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("node:")) continue;
    found.add(specifier);
  }
  return [...found];
}

/** A clause that binds nothing at run time: braces whose every name is `type`-prefixed, with no default or namespace binding before them. */
function typeOnlyClause(clause: string): boolean {
  const open = clause.indexOf("{");
  const close = clause.lastIndexOf("}");
  if (open < 0 || close < open || clause.slice(0, open).trim() !== "") return false;
  const names = clause
    .slice(open + 1, close)
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length > 0 && names.every((name) => /^type\s/.test(name));
}

/**
 * A bridge module may import, at run time, only what Pi supplies (`docs/packages.md`), and each such
 * package must be declared a `"*"` peer of the build tree — never bundled, never installed. Anything
 * else fails the build here, with the module and the package named.
 */
export function assertBridgeImportsDeclared(bridge: readonly TreeFile[], peers: Readonly<Record<string, string>>): void {
  for (const file of bridge) {
    for (const specifier of runtimeImports(file.bytes.toString("utf8"))) {
      if (!(HOST_PROVIDED_PACKAGES as readonly string[]).includes(specifier)) {
        throw new BuildError(
          `${file.path} imports ${specifier} at run time: the bridge may import only what the host supplies (${HOST_PROVIDED_PACKAGES.join(", ")})`,
        );
      }
      if (!(specifier in peers)) {
        throw new BuildError(`${file.path} imports ${specifier} at run time, but the manifest does not declare it in peerDependencies (manifest.ts PEER_DEPENDENCIES)`);
      }
    }
  }
}
