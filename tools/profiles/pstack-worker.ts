/**
 * `agents/pstack-worker.md` — pistack's own Profile (GLOSSARY "pstack-worker", ADR 0003).
 *
 * pstack's swarm / arena / recall workers are dispatched as `generalPurpose` or with no
 * `subagent_type`, and they need MCP servers and the skill catalog — which the host's built-in
 * `general-purpose` switches off. Rather than override that built-in globally (it would change
 * every non-pstack Agent call too), the adapter maps those dispatches to `pstack-worker`.
 *
 * The file is a template next to this module: `{{version}}` becomes the build-tree manifest
 * version inside the bridge marker. `tools` is deliberately absent, so the host's default set
 * applies. Nothing may precede the opening `---`: the host only sees frontmatter at byte 0.
 */
import { readFileSync } from "node:fs";
import type { TreeFile } from "../generator/tree.ts";
import { text } from "../generator/tree.ts";

export const PSTACK_WORKER_PATH = "agents/pstack-worker.md";

const TEMPLATE_URL = new URL("./pstack-worker.md", import.meta.url);
const VERSION_PLACEHOLDER = "{{version}}";

/** The whole Profile file as the build tree ships it. */
export function renderPstackWorker(packageVersion: string): string {
  // A Windows checkout with core.autocrlf=true must not put CR into the build tree.
  const template = readFileSync(TEMPLATE_URL, "utf8").replace(/\r\n/g, "\n");
  return template.replaceAll(VERSION_PLACEHOLDER, packageVersion);
}

/** {@link renderPstackWorker} as a {@link TreeFile} for the pipeline. */
export function pstackWorkerFile(packageVersion: string): TreeFile {
  return text(PSTACK_WORKER_PATH, renderPstackWorker(packageVersion));
}
