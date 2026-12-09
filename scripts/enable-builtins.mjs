/**
 * enable-builtins.mjs — turn Pi's built-in subagents on for the agent dir, or off again.
 *
 *   node <pistack>/scripts/enable-builtins.mjs            set "builtInEnabled": true
 *   node <pistack>/scripts/enable-builtins.mjs --disable  set "builtInEnabled": false
 *   node <pistack>/scripts/enable-builtins.mjs --help
 *
 * `setup-pstack` runs the first form (adapter → setup-pstack, Step 0) once the user agrees. The
 * host registers the `Agent` tool only when `<agentDir>/agents/settings.json` holds
 * `"builtInEnabled": true` — its default is off — and pstack's skills dispatch through `Agent`.
 *
 * The write is a merge, never a replacement: the same file holds `disabledBuiltIns` and
 * `maxConcurrent`, so every other key is kept as authored and in its order, the file and its
 * folder are created when missing, and a file that already holds the value is left byte for byte.
 * The format is the host's own (`JSON.stringify(…, null, 2)`), so the file reads the same whether
 * the switch was flipped here or in the host. A file that is not a JSON object is refused, with
 * nothing written: it is somebody's edit to look at, not ours to overwrite.
 *
 * Agent dir: `PI_CODING_AGENT_DIR` (set by `--agent-dir`; `~` is expanded) else `~/.pi/agent` —
 * the host's `getAgentDir()` rule, and the bridge's. Plain Node, zero dependencies (Node 18+).
 * The setting is read when a session starts, so the tool appears in the next session.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SETTINGS_REL = "agents/settings.json";

const USAGE = [
  "Usage: node enable-builtins.mjs [--disable]",
  "",
  'Merge-writes "builtInEnabled": true (false with --disable) into <agentDir>/agents/settings.json,',
  "keeping every other key. <agentDir> is PI_CODING_AGENT_DIR (~ expanded), else ~/.pi/agent.",
  "Pi reads the file when a session starts, so the Agent tool appears in the next session.",
].join("\n");

/**
 * The agent dir by the host's rule (`config.js` `getAgentDir()`): `PI_CODING_AGENT_DIR` — set by
 * `--agent-dir` — else `~/.pi/agent`; `~` is expanded, and on Windows a Git-Bash drive path
 * (`/d/scratch`) and a `file://` URL are accepted, as the host accepts them. Read per call, never
 * cached. The same rule as the bridge's (`extensions/pstack-bridge.ts` `resolveAgentDir`).
 */
export function resolveAgentDir(env = process.env, home = homedir()) {
  const fromEnv = env.PI_CODING_AGENT_DIR;
  if (!fromEnv) return join(home, ".pi", "agent");
  if (fromEnv === "~") return home;
  if (fromEnv.startsWith("~/") || (process.platform === "win32" && fromEnv.startsWith("~\\"))) return join(home, fromEnv.slice(2));
  const drive = process.platform === "win32" ? /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(fromEnv) : null;
  if (drive) return `${drive[1].toUpperCase()}:\\${drive[2]?.replaceAll("/", "\\") ?? ""}`;
  if (/^file:\/\//.test(fromEnv)) return fileURLToPath(fromEnv);
  return fromEnv;
}

const toSlash = (p) => p.replace(/\\/g, "/");

/**
 * Replace `path` with `contents`: the bytes land in a sibling temporary file that is renamed onto
 * the target, so a run killed mid-write leaves the old file whole (the host writes the same way).
 * A new file takes the host's 0600; an existing one keeps its mode. Windows indexers briefly hold
 * a just-written file, so the rename is retried.
 */
function writeFileAtomic(path, contents) {
  const temp = join(dirname(path), `.${Math.random().toString(36).slice(2)}-${randomUUID()}.tmp`);
  const existing = statSync(path, { throwIfNoEntry: false })?.mode;
  const mode = existing === undefined ? 0o600 : existing & 0o777;
  let failed = false;
  try {
    writeFileSync(temp, contents, { encoding: "utf8", flag: "wx", mode });
    chmodSync(temp, mode);
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(temp, path);
        return;
      } catch (error) {
        const held = error.code === "EPERM" || error.code === "EBUSY" || error.code === "EACCES";
        if (attempt >= 5 || !held) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * 2 ** attempt);
      }
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      unlinkSync(temp);
    } catch (error) {
      if (error.code !== "ENOENT" && !failed) throw error;
    }
  }
}

/** The stored settings: every key as authored. A file that is not a JSON object is refused before anything is written. */
function readStored(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not valid JSON (${error.message}); fix or remove it — nothing was written`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object; fix or remove it — nothing was written`);
  }
  return parsed;
}

/**
 * Set `builtInEnabled` in `<agentDir>/agents/settings.json`, keeping every other key.
 *
 * Returns `{ path, action, kept }`: `action` is `created` (there was no file), `updated` (the
 * value changed) or `unchanged` (the file already held it, so nothing was written); `kept` names
 * the other keys in the file's order. Throws, with nothing written, when the file exists and is
 * not a JSON object.
 */
export function mergeBuiltInEnabled(agentDir, enabled = true) {
  const path = join(agentDir, ...SETTINGS_REL.split("/"));
  const stored = readStored(path);
  if (stored === null) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileAtomic(path, JSON.stringify({ builtInEnabled: enabled }, null, 2));
    return { path, action: "created", kept: [] };
  }
  const kept = Object.keys(stored).filter((key) => key !== "builtInEnabled");
  if (stored.builtInEnabled === enabled) return { path, action: "unchanged", kept };
  // Same shape as the host's own writer: the stored keys in their order, then the switch.
  writeFileAtomic(path, JSON.stringify({ ...stored, builtInEnabled: enabled }, null, 2));
  return { path, action: "updated", kept };
}

/** Run the CLI. Returns the exit code: 0 ok, 1 failure (the reason is on stderr). */
export function main(argv = process.argv.slice(2), io = { log: console.log, error: console.error }) {
  let enabled = true;
  for (const arg of argv) {
    if (arg === "--disable") enabled = false;
    else if (arg === "--help" || arg === "-h") {
      io.log(USAGE);
      return 0;
    } else {
      io.error(`enable-builtins: unknown option ${arg}\n${USAGE}`);
      return 1;
    }
  }
  try {
    const result = mergeBuiltInEnabled(resolveAgentDir(), enabled);
    const what = enabled ? "enabled Pi's built-in subagents" : "disabled Pi's built-in subagents";
    const file = toSlash(result.path);
    if (result.action === "created") io.log(`pistack: ${what}: created ${file} with "builtInEnabled": ${enabled}`);
    else if (result.action === "updated") {
      io.log(`pistack: ${what}: set "builtInEnabled": ${enabled} in ${file}; kept: ${result.kept.length > 0 ? result.kept.join(", ") : "no other keys"}`);
    } else io.log(`pistack: "builtInEnabled" is already ${enabled} in ${file}; nothing written`);
    io.log(
      enabled
        ? "Pi reads the file when a session starts: start a new session, or reload, and the Agent tool is there for pstack skills."
        : "Pi reads the file when a session starts: the Agent tool is gone from the next session.",
    );
    return 0;
  } catch (error) {
    io.error(`enable-builtins: ${error.message}`);
    return 1;
  }
}

// Direct execution (`node enable-builtins.mjs`), not when imported by a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
