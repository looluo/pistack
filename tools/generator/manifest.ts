/**
 * Pi package manifest and the generated text files, rendered from the Lock.
 *
 * Everything here is a pure function of the Lock — no dates, no host paths, no locale — so two
 * builds of the same Lock are byte-identical on every OS (ticket #2, ADR 0002).
 */
import type { Lock } from "../upstream/lock.ts";

export const PACKAGE_NAME = "pistack";

/** Tree-internal POSIX paths of the files the generator writes itself. The bridge modules land next to it under `extensions/` (`bridge.ts`). */
export const BRIDGE_PATH = "extensions/pstack-bridge.ts";
export const CHANGELOG_PATH = "CHANGELOG.md";
export const README_PATH = "README.md";
export const SKILLS_DIR = "skills";

/**
 * The Adapter (GLOSSARY): authored in this repository, copied byte for byte into the build tree
 * at {@link ADAPTER_PATH} (ticket #4). Every skill that uses Cursor names is given a line after
 * its H1 linking to it, and the build fails for a TERMS key a skill uses that it does not spell.
 */
export const ADAPTER_SOURCE = "docs/adapter/pi-electron.md";
export const ADAPTER_PATH = "docs/harness/pi-electron.md";

/**
 * Packages Pi itself supplies to extensions and skills (`docs/packages.md` → Declare dependencies).
 * They are declared as `"*"` peers and never bundled: an installed copy would bypass the host's
 * module mapping and duplicate its classes and registries.
 */
export const HOST_PROVIDED_PACKAGES = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-tui",
  "typebox",
] as const;

/**
 * The host-provided packages the Bridge imports at run time, each as a `"*"` peer: `typebox` builds the
 * tool schemas, `pi-ai` answers which thinking levels a model supports (`pstack_models`).
 * `manifest.test.ts` holds this list to what `tools/bridge/*.ts` really imports, and `buildTree`
 * refuses a bridge module that imports a bare package the manifest does not declare (`bridge.ts`
 * `assertBridgeImportsDeclared`).
 */
export const PEER_DEPENDENCIES: Readonly<Record<string, string>> = { "@earendil-works/pi-ai": "*", typebox: "*" };

/** dist version: the Upstream version as a prerelease of pistack, e.g. `0.15.51-pi.1`. */
export function packageVersion(lock: Lock): string {
  return `${lock.version}-pi.${lock.piBuild}`;
}

/** `package.json` of the build tree as exact JSON: 2-space indent, fixed key order, trailing newline. */
export function renderManifest(lock: Lock): string {
  const manifest = {
    name: PACKAGE_NAME,
    version: packageVersion(lock),
    type: "module",
    peerDependencies: PEER_DEPENDENCIES,
    pi: {
      extensions: [`./${BRIDGE_PATH}`],
      skills: [`./${SKILLS_DIR}`],
      changelogPath: `./${CHANGELOG_PATH}`,
    },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * `CHANGELOG.md`. Headings use the `## [x.y.z]` form pi's changelog parser reads
 * (`packages.md` → "Show a changelog"); pi compares only major.minor.patch, so `-pi.N` is free.
 */
export function renderChangelog(lock: Lock): string {
  return ["# Changelog", "", `## [${packageVersion(lock)}]`, "", `- Pi build ${lock.piBuild} of pstack ${lock.version}, from ${commitRef(lock)}.`, ""].join("\n");
}

/** Short SHA, linked to the commit when `repo` is a URL. A local `repo` (tests, offline) is never written into the tree. */
function commitRef(lock: Lock): string {
  const short = lock.ref.slice(0, 7);
  return /^https?:\/\//.test(lock.repo) ? `[${short}](${lock.repo.replace(/\/+$/, "")}/commit/${lock.ref})` : `\`${short}\``;
}

/** README skeleton: title and an install placeholder. The real README is ticket #11. */
export function renderReadme(): string {
  return [
    "# pistack",
    "",
    "pstack for pi-agent-electron: the `pstack` skills from Cursor's `cursor/plugins`, packaged as a Pi package.",
    "",
    "## Install",
    "",
    "> Install instructions are being written. The installable tree is the root of the",
    "> [`dist`](https://github.com/looloo/pistack/tree/dist) branch of this repository.",
    "",
  ].join("\n");
}
