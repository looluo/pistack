/**
 * Lock — the file that records the Upstream Ref. It is the only entry point for a Bump.
 *
 * Schema (GLOSSARY.md "Lock", plan §4):
 *   { "repo": "https://github.com/cursor/plugins", "ref": "<full 40-hex sha>", "version": "0.15.51", "piBuild": 1 }
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export interface Lock {
  /** Upstream repository. `cursor/plugins` in production; a local path in tests. */
  repo: string;
  /** Full 40-hex SHA of the Upstream commit. Upstream publishes no tags, so this is the only way to pin it. */
  ref: string;
  /** `version` of the Upstream's `pstack/plugin.json` at `ref`. */
  version: string;
  /** Build number N in the dist version `<version>-pi.<N>`. Incremented by every Bump. */
  piBuild: number;
}

export class LockError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LockError";
  }
}

const SHA1 = /^[0-9a-f]{40}$/i;

function describe(path: string | URL): string {
  return typeof path === "string" ? path : String(path);
}

/** Validate a parsed JSON value as a Lock. Unknown keys are kept so a Bump never drops them. */
export function parseLock(raw: unknown, source: string): Lock {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new LockError(`Lock ${source} must be a JSON object`);
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.repo !== "string" || o.repo.trim() === "") {
    throw new LockError(`Lock ${source}: "repo" must be a non-empty string`);
  }
  if (typeof o.ref !== "string" || !SHA1.test(o.ref)) {
    throw new LockError(`Lock ${source}: "ref" must be a full 40-hex commit SHA, got ${JSON.stringify(o.ref)}`);
  }
  if (typeof o.version !== "string" || o.version.trim() === "") {
    throw new LockError(`Lock ${source}: "version" must be a non-empty string, got ${JSON.stringify(o.version)}`);
  }
  if (typeof o.piBuild !== "number" || !Number.isSafeInteger(o.piBuild) || o.piBuild < 1) {
    throw new LockError(`Lock ${source}: "piBuild" must be an integer >= 1, got ${JSON.stringify(o.piBuild)}`);
  }
  return { ...o, repo: o.repo, ref: o.ref.toLowerCase(), version: o.version, piBuild: o.piBuild };
}

/** Read and validate the Lock at `path`. Throws {@link LockError} when it is missing or malformed. */
export function readLock(path: string | URL): Lock {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new LockError(`cannot read Lock ${describe(path)}: ${(err as Error).message}`, { cause: err });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new LockError(`Lock ${describe(path)} is not valid JSON: ${(err as Error).message}`, { cause: err });
  }
  return parseLock(raw, describe(path));
}

/**
 * Write a Lock atomically as 2-space JSON with a trailing newline, known keys first.
 * Writing the same Lock again yields byte-identical output, which is what makes a same-Sha Bump diff-free.
 */
export function writeLock(path: string, lock: Lock): void {
  const valid = parseLock(lock, "(lock)");
  const { repo, ref, version, piBuild, ...extras } = valid;
  const ordered: Lock = { repo, ref, version, piBuild, ...extras };
  const text = `${JSON.stringify(ordered, null, 2)}\n`;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}
