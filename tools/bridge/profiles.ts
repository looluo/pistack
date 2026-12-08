/**
 * Profile self-write (plan §2 #6, plan §7 row 2). The host has no API to register Profiles and
 * re-reads `<agentDir>/agents/*.md` at every `Agent` call, so the bridge puts them there itself.
 *
 * The contract with the generator (ticket #5): every Profile the build tree ships in
 * `<packageRoot>/agents/` carries the frontmatter key `generated_by: pstack-bridge <version>`.
 * {@link ensureProfiles} copies each one into `<agentDir>/agents/` when it is missing or when the
 * target's `generated_by` differs from the source's (a version bump → overwrite); when the two
 * agree the target is left alone, user edits included.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The three Profiles the build tree ships (plan §6), in the order they are written and reported. */
export const PROFILE_FILES = ["poteto-agent.md", "comment-sicko.md", "pstack-worker.md"] as const;

/** Frontmatter key that marks a Profile as bridge-managed. Unrecognised keys survive the host's parser. */
export const GENERATED_BY_KEY = "generated_by";

/** The marker value for a package version — what the generator writes and {@link ensureProfiles} compares. */
export function generatedBy(packageVersion: string): string {
  return `pstack-bridge ${packageVersion}`;
}

export interface EnsureProfilesOptions {
  agentDir: string;
  /** `<packageRoot>/agents` of the build tree the bridge was loaded from. */
  sourcesDir: string;
}

export interface EnsureProfilesResult {
  /** Created or overwritten, in {@link PROFILE_FILES} order. */
  written: string[];
  /** Same `generated_by` as the source: left untouched. */
  kept: string[];
  /** Not shipped by this build tree: neither written nor kept. */
  missing: string[];
}

/**
 * `key:` from a Markdown frontmatter block, unquoted; undefined when the file has no frontmatter
 * or no such key. Only the flat `key: value` shape the generator writes is understood.
 */
export function frontmatterValue(source: string, key: string): string | undefined {
  const lines = source.split("\n");
  if (lines[0]?.trimEnd() !== "---") return undefined;
  for (const line of lines.slice(1)) {
    if (line.trimEnd() === "---") return undefined;
    const match = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(line.trimEnd());
    if (!match || match[1] !== key) continue;
    let value = (match[2] ?? "").trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    return value;
  }
  return undefined;
}

function readGeneratedBy(file: string): string | undefined {
  return frontmatterValue(readFileSync(file, "utf8"), GENERATED_BY_KEY);
}

/** Copy each shipped Profile into `<agentDir>/agents/` unless the same version is already there. */
export function ensureProfiles(opts: EnsureProfilesOptions): EnsureProfilesResult {
  const agentsDir = join(opts.agentDir, "agents");
  const result: EnsureProfilesResult = { written: [], kept: [], missing: [] };
  let created = false;
  for (const name of PROFILE_FILES) {
    const source = join(opts.sourcesDir, name);
    if (!existsSync(source)) {
      result.missing.push(name);
      continue;
    }
    const target = join(agentsDir, name);
    if (existsSync(target) && readGeneratedBy(target) === readGeneratedBy(source)) {
      result.kept.push(name);
      continue;
    }
    if (!created) {
      mkdirSync(agentsDir, { recursive: true });
      created = true;
    }
    copyFileSync(source, target);
    result.written.push(name);
  }
  return result;
}
