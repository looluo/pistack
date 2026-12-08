import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SETTINGS_REL, main, mergeBuiltInEnabled, resolveAgentDir } from "./enable-builtins.mjs";
import { resolveAgentDir as bridgeAgentDir } from "../root.ts";

const SCRIPT = fileURLToPath(new URL("./enable-builtins.mjs", import.meta.url));
const SOURCE = readFileSync(SCRIPT, "utf8");

/** A temp dir standing in for the agent dir — never the real `~/.pi/agent`. */
function agentDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pistack-enable-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const settings = (dir: string) => join(dir, ...SETTINGS_REL.split("/"));

/** Put a settings file in the agent dir as a user or the host left it (the folder included). */
function withSettings(dir: string, bytes: string): void {
  mkdirSync(join(dir, "agents"), { recursive: true });
  writeFileSync(settings(dir), bytes);
}

/** The CLI as `setup-pstack` runs it, with the agent dir and the home directory pinned to temp dirs. */
function cli(args: string[], dir: string) {
  const home = join(dirname(dir), "pistack-enable-home");
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, PI_CODING_AGENT_DIR: dir, HOME: home, USERPROFILE: home },
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

test("a missing settings.json is created — with its folder — holding only builtInEnabled", (t) => {
  const dir = agentDir(t);
  assert.deepEqual(readdirSync(dir), [], "a bare agent dir: no agents/ yet");

  const result = mergeBuiltInEnabled(dir);

  assert.equal(result.path, settings(dir));
  assert.equal(result.action, "created");
  assert.deepEqual(result.kept, []);
  // The host's own format: two-space indent, no trailing newline.
  assert.equal(readFileSync(settings(dir), "utf8"), '{\n  "builtInEnabled": true\n}');
  assert.deepEqual(JSON.parse(readFileSync(settings(dir), "utf8")), { builtInEnabled: true });
});

test("an existing settings.json keeps every other key, in its order: version, disabledBuiltIns, maxConcurrent", (t) => {
  const dir = agentDir(t);
  withSettings(dir, JSON.stringify({ version: 1, disabledBuiltIns: ["plan"], maxConcurrent: 5 }, null, 2));

  const result = mergeBuiltInEnabled(dir);

  assert.equal(result.action, "updated");
  assert.deepEqual(result.kept, ["version", "disabledBuiltIns", "maxConcurrent"]);
  const after = JSON.parse(readFileSync(settings(dir), "utf8"));
  assert.deepEqual(after, { version: 1, disabledBuiltIns: ["plan"], maxConcurrent: 5, builtInEnabled: true });
  assert.deepEqual(Object.keys(after), ["version", "disabledBuiltIns", "maxConcurrent", "builtInEnabled"], "stored keys first, the switch appended");

  // A user's switch that is off moves in place, not to the end.
  withSettings(dir, JSON.stringify({ builtInEnabled: false, maxConcurrent: 2, note: "mine" }));
  const again = mergeBuiltInEnabled(dir);
  assert.equal(again.action, "updated");
  assert.deepEqual(again.kept, ["maxConcurrent", "note"]);
  assert.deepEqual(JSON.parse(readFileSync(settings(dir), "utf8")), { builtInEnabled: true, maxConcurrent: 2, note: "mine" });
});

test("idempotent: a second run finds the value already there and leaves the file byte-identical", (t) => {
  const dir = agentDir(t);
  withSettings(dir, JSON.stringify({ version: 1, maxConcurrent: 3 }, null, 2));
  assert.equal(mergeBuiltInEnabled(dir).action, "updated");
  const first = readFileSync(settings(dir));
  const mtime = statSync(settings(dir)).mtimeMs;

  const second = mergeBuiltInEnabled(dir);
  assert.equal(second.action, "unchanged");
  assert.deepEqual(second.kept, ["version", "maxConcurrent"]);
  assert.ok(readFileSync(settings(dir)).equals(first), "byte-identical");
  assert.equal(statSync(settings(dir)).mtimeMs, mtime, "not even rewritten");
  assert.deepEqual(readdirSync(join(dir, "agents")), ["settings.json"], "no temporary file left behind");

  // A file the user formatted their own way is not reformatted either.
  const theirs = JSON.stringify({ builtInEnabled: true, maxConcurrent: 8 }, null, 4);
  withSettings(dir, theirs);
  assert.equal(mergeBuiltInEnabled(dir).action, "unchanged");
  assert.equal(readFileSync(settings(dir), "utf8"), theirs);
});

test("--disable is the same merge with false: the switch turns off, the other keys stay", (t) => {
  const dir = agentDir(t);
  withSettings(dir, JSON.stringify({ version: 1, disabledBuiltIns: [], maxConcurrent: 10, builtInEnabled: true }));

  const result = mergeBuiltInEnabled(dir, false);

  assert.equal(result.action, "updated");
  assert.deepEqual(JSON.parse(readFileSync(settings(dir), "utf8")), { version: 1, disabledBuiltIns: [], maxConcurrent: 10, builtInEnabled: false });
  assert.equal(mergeBuiltInEnabled(dir, false).action, "unchanged", "and it is idempotent too");
});

test("a settings.json that is not a JSON object is refused, named, and left exactly as it was", (t) => {
  for (const [name, bytes] of [
    ["unparsable", "{ builtInEnabled: true,, "],
    ["an array", "[1, 2]"],
    ["a string", '"on"'],
    ["null", "null"],
  ] as const) {
    const dir = agentDir(t);
    withSettings(dir, bytes);
    assert.throws(() => mergeBuiltInEnabled(dir), (err: unknown) => err instanceof Error && err.message.startsWith(settings(dir)) && /nothing was written/.test(err.message), name);
    assert.equal(readFileSync(settings(dir), "utf8"), bytes, `${name}: untouched`);
    assert.deepEqual(readdirSync(join(dir, "agents")), ["settings.json"], `${name}: nothing else written`);
  }
});

test("the CLI: `node enable-builtins.mjs` creates the file, says what it did, and is a no-op the second time", (t) => {
  const dir = agentDir(t);
  const first = cli([], dir);
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(JSON.parse(readFileSync(settings(dir), "utf8")), { builtInEnabled: true });
  assert.equal(first.out, [
    `pistack: enabled Pi's built-in subagents: created ${settings(dir).replace(/\\/g, "/")} with "builtInEnabled": true`,
    "Pi reads the file when a session starts: start a new session, or reload, and the Agent tool is there for pstack skills.",
    "",
  ].join("\n"));

  const second = cli([], dir);
  assert.equal(second.code, 0, second.err);
  assert.equal(second.out.split("\n")[0], `pistack: "builtInEnabled" is already true in ${settings(dir).replace(/\\/g, "/")}; nothing written`);
  assert.deepEqual(JSON.parse(readFileSync(settings(dir), "utf8")), { builtInEnabled: true });

  withSettings(dir, JSON.stringify({ version: 1, disabledBuiltIns: ["explore"], maxConcurrent: 4, builtInEnabled: true }));
  const off = cli(["--disable"], dir);
  assert.equal(off.code, 0, off.err);
  assert.equal(
    off.out.split("\n")[0],
    `pistack: disabled Pi's built-in subagents: set "builtInEnabled": false in ${settings(dir).replace(/\\/g, "/")}; kept: version, disabledBuiltIns, maxConcurrent`,
  );
  assert.deepEqual(JSON.parse(readFileSync(settings(dir), "utf8")), { version: 1, disabledBuiltIns: ["explore"], maxConcurrent: 4, builtInEnabled: false });
});

test("the CLI: --help prints the usage; an unknown option is an error that writes nothing; a damaged file fails the run", (t) => {
  const dir = agentDir(t);
  const help = cli(["--help"], dir);
  assert.equal(help.code, 0);
  assert.equal(help.out.split("\n")[0], "Usage: node enable-builtins.mjs [--disable]");
  assert.ok(!exists(settings(dir)), "--help writes nothing");

  const unknown = cli(["--enable"], dir);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /^enable-builtins: unknown option --enable\nUsage: /);
  assert.ok(!exists(settings(dir)));

  withSettings(dir, "not json");
  const damaged = cli([], dir);
  assert.equal(damaged.code, 1);
  assert.match(damaged.err, /^enable-builtins: .*settings\.json is not valid JSON .*nothing was written/);
  assert.equal(readFileSync(settings(dir), "utf8"), "not json");
});

function exists(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}

test("the agent dir follows the host's rule, and the bridge's: PI_CODING_AGENT_DIR (~ expanded) else ~/.pi/agent", () => {
  const home = process.platform === "win32" ? "C:\\Users\\someone" : "/home/someone";
  const cases: [Record<string, string | undefined>, string][] = [
    [{}, join(home, ".pi", "agent")],
    [{ PI_CODING_AGENT_DIR: "" }, join(home, ".pi", "agent")],
    [{ PI_CODING_AGENT_DIR: "~" }, home],
    [{ PI_CODING_AGENT_DIR: "~/pi-alt" }, join(home, "pi-alt")],
    [{ PI_CODING_AGENT_DIR: process.platform === "win32" ? "D:\\scratch" : "/scratch/agent" }, process.platform === "win32" ? "D:\\scratch" : "/scratch/agent"],
  ];
  for (const [env, expected] of cases) {
    assert.equal(resolveAgentDir(env, home), expected, JSON.stringify(env));
    assert.equal(bridgeAgentDir(env, home), expected, `the bridge resolves ${JSON.stringify(env)} the same way`);
  }
});

test("the script is plain Node with zero dependencies: valid JavaScript, only node: imports, LF", () => {
  // Plain `node` runs it: so it must parse as JavaScript, with nothing only type-stripping accepts.
  const check = spawnSync(process.execPath, ["--check", SCRIPT], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);

  const specifiers = [...SOURCE.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!);
  assert.ok(specifiers.length >= 5, "imports are seen");
  for (const specifier of specifiers) assert.match(specifier, /^node:/, `${specifier} is built in`);
  assert.ok(!/\r/.test(SOURCE), "LF only");
  assert.ok(SOURCE.endsWith("\n"), "trailing newline");
});
