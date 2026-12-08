import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../upstream/testing/fixture.ts";
import { bridgeFiles, bridgeScriptFile, defaultBridgeDir } from "./bridge.ts";
import { BuildError, buildTree } from "./build.ts";
import type { BuildTreeResult } from "./build.ts";
import type { TreeFile } from "./tree.ts";
import {
  BINARY_BYTES,
  BINARY_FILE,
  BRIDGE_ENTRY_TEXT,
  BRIDGE_HELPER_TEXT,
  BRIDGE_NOT_SHIPPED,
  BRIDGE_SCRIPT_TEXT,
  CRLF_BYTES,
  CRLF_FILE,
  ENABLE_BUILTINS_PATH,
  EXEC_FILE,
  EXPECTED_FILES,
  EXCLUDED,
  FIXTURE_VERSION,
  LICENSE_TEXT,
  PLAIN_FILE,
  SKILL_TEXT,
  createGeneratorFixture,
} from "./testing/fixture.ts";
import type { GeneratorFixture } from "./testing/fixture.ts";
import { WORKTREE_AUDIT_PATH } from "./patch-worktree-audit.ts";
import { paths, scanTree } from "./testing/scan.ts";

/** One fixture per process: it costs ~3 s of git calls, and every test but one treats it as read-only. */
let shared: GeneratorFixture | undefined;
function fixture(): GeneratorFixture {
  shared ??= createGeneratorFixture();
  return shared;
}
test.after(() => {
  shared?.cleanup();
  shared = undefined;
});

function build(fx: GeneratorFixture, outDir = join(fx.root, "build")): BuildTreeResult {
  return buildTree({ upstreamDir: fx.upstreamDir, lock: fx.lock, cacheDir: fx.cacheDir, outDir, bridgeDir: fx.bridgeDir });
}

function read(outDir: string, rel: string): Buffer {
  return readFileSync(join(outDir, ...rel.split("/")));
}

test("buildTree writes a Pi package root: manifest, skills, guide and LICENSE, and nothing else", () => {
  const fx = fixture();
  const outDir = join(fx.root, "build-a");
  const result = build(fx, outDir);

  assert.equal(result.outDir, outDir);
  assert.deepEqual(paths(scanTree(outDir)), EXPECTED_FILES);
  assert.equal(result.files, EXPECTED_FILES.length);

  assert.deepEqual(
    JSON.parse(read(outDir, "package.json").toString("utf8")),
    {
      name: "pistack",
      version: `${FIXTURE_VERSION}-pi.1`,
      type: "module",
      peerDependencies: { "@earendil-works/pi-ai": "*", typebox: "*" },
      pi: { extensions: ["./extensions/pstack-bridge.ts"], skills: ["./skills"], changelogPath: "./CHANGELOG.md" },
    },
    "manifest carries no dependencies: the host-provided packages are \"*\" peers",
  );
  assert.equal(read(outDir, "skills/alpha/SKILL.md").toString("utf8"), SKILL_TEXT);
  assert.equal(read(outDir, "LICENSE").toString("utf8"), LICENSE_TEXT);
  assert.ok(read(outDir, BINARY_FILE).equals(BINARY_BYTES), "binary bytes untouched");
  assert.ok(read(outDir, CRLF_FILE).equals(CRLF_BYTES), "CRLF bytes untouched");
});

test("Automations, assets, .cursor-plugin, plugin.json and the rest of pstack/ stay out of the tree", () => {
  const fx = fixture();
  for (const rel of EXCLUDED) {
    assert.ok(existsSync(join(fx.upstreamDir, ...rel.split("/"))), `fixture really has ${rel}`);
  }
  const outDir = join(fx.root, "build-b");
  build(fx, outDir);
  const written = paths(scanTree(outDir));
  for (const rel of EXCLUDED) {
    assert.ok(!written.includes(rel.replace(/^pstack\//, "")), `${rel} is excluded`);
  }
  for (const dir of ["automations", "assets", ".cursor-plugin", "agents"]) {
    assert.ok(!existsSync(join(outDir, dir)), `no ${dir}/ in the tree`);
  }
  // The Upstream's top-level scripts/ (its generator, `scripts/tool.sh`) stays out; the one script
  // in the tree is the bridge's own, under the same name.
  assert.deepEqual(readdirSync(join(outDir, "scripts")), ["enable-builtins.mjs"]);
});

test("the bridge's script ships as scripts/enable-builtins.mjs: byte-identical to tools/bridge/scripts/, mode 644, nothing else from scripts/", () => {
  const fx = fixture();
  const outDir = join(fx.root, "build-script");
  const { execBits } = build(fx, outDir);
  assert.equal(read(outDir, ENABLE_BUILTINS_PATH).toString("utf8"), BRIDGE_SCRIPT_TEXT, "verbatim");
  assert.equal(execBits[ENABLE_BUILTINS_PATH], 0o644, "run through node, never executed directly");
  for (const name of ["enable-builtins.d.mts", "enable-builtins.test.ts"]) {
    assert.ok(!existsSync(join(outDir, "scripts", name)), `${name} is not shipped`);
  }

  // The real one: what `setup-pstack` tells the model to run is exactly the source file.
  const real = bridgeScriptFile(defaultBridgeDir());
  assert.equal(real.path, ENABLE_BUILTINS_PATH);
  assert.equal(real.mode, 0o644);
  assert.ok(real.bytes.equals(readFileSync(join(defaultBridgeDir(), "scripts", "enable-builtins.mjs"))), "byte-identical to the source");
  assert.ok(real.bytes.toString("utf8").includes("export function mergeBuiltInEnabled"), "and it is the script, not a placeholder");
  assert.ok(!bridgeFiles(defaultBridgeDir()).some((file) => file.path === `extensions/${ENABLE_BUILTINS_PATH}`), "scripts/ are not bridge modules");
});

test("a bridge directory without scripts/enable-builtins.mjs fails the build with the fix named, before anything is written", (t) => {
  const fx = fixture();
  const bridgeDir = join(fx.root, "bridge-no-script");
  mkdirSync(bridgeDir);
  writeFileSync(join(bridgeDir, "pstack-bridge.ts"), BRIDGE_ENTRY_TEXT);
  t.after(() => rmSync(bridgeDir, { recursive: true, force: true }));
  const outDir = join(fx.root, "build-no-script");
  assert.throws(
    () => buildTree({ upstreamDir: fx.upstreamDir, lock: fx.lock, cacheDir: fx.cacheDir, outDir, bridgeDir }),
    (err: unknown) => err instanceof BuildError && /enable-builtins\.mjs/.test(err.message) && /tools\/bridge\/scripts/.test(err.message),
  );
  assert.ok(!existsSync(outDir));
});

test("the bridge ships as extensions/: every non-test module verbatim, the entry path the manifest names, so relative imports resolve in the tree", () => {
  const fx = fixture();
  const outDir = join(fx.root, "build-c");
  const { execBits } = build(fx, outDir);
  assert.equal(read(outDir, "extensions/pstack-bridge.ts").toString("utf8"), BRIDGE_ENTRY_TEXT, "entry bytes are the source's");
  assert.equal(read(outDir, "extensions/helper.ts").toString("utf8"), BRIDGE_HELPER_TEXT);
  for (const rel of BRIDGE_NOT_SHIPPED) {
    assert.ok(!existsSync(join(outDir, "extensions", ...rel.split("/"))), `${rel} is not shipped`);
  }
  assert.equal(execBits["extensions/pstack-bridge.ts"], 0o644);
  // The entry's `import { helper } from "./helper.ts"` must land on a file that is in the tree.
  for (const match of read(outDir, "extensions/pstack-bridge.ts").toString("utf8").matchAll(/from "(\.\/[^"]+)"/g)) {
    assert.ok(existsSync(join(outDir, "extensions", match[1]!)), `import ${match[1]} resolves inside extensions/`);
  }
});

test("a missing bridge directory fails the build with the fix named, before anything is written", (t) => {
  const fx = fixture();
  const outDir = join(fx.root, "build-c2");
  assert.throws(
    () => buildTree({ upstreamDir: fx.upstreamDir, lock: fx.lock, cacheDir: fx.cacheDir, outDir, bridgeDir: join(fx.root, "no-bridge") }),
    (err: unknown) => err instanceof BuildError && /bridge/.test(err.message) && /tools\/bridge/.test(err.message),
  );
  assert.ok(!existsSync(outDir));
});

test("exec bits come from git tree modes: the 755 file is 755, its 644 neighbour 644, generated files 644", () => {
  const fx = fixture();
  const outDir = join(fx.root, "build-d");
  const { execBits } = build(fx, outDir);

  // Independent source of truth: what git holds for the fixture (NTFS cannot store it).
  assert.match(git(["--git-dir", join(fx.cacheDir, "upstream.git"), "ls-tree", fx.lock.ref, `pstack/${EXEC_FILE}`], fx.root), /^100755 /);
  assert.match(git(["--git-dir", join(fx.cacheDir, "upstream.git"), "ls-tree", fx.lock.ref, `pstack/${PLAIN_FILE}`], fx.root), /^100644 /);

  assert.equal(execBits[EXEC_FILE], 0o755);
  assert.equal(execBits[PLAIN_FILE], 0o644);
  assert.equal(execBits[WORKTREE_AUDIT_PATH], 0o755, "the Upstream's script keeps its bit");
  assert.deepEqual(Object.keys(execBits), EXPECTED_FILES, "one entry per file, sorted");
  for (const [path, mode] of Object.entries(execBits)) {
    if (path !== EXEC_FILE && path !== WORKTREE_AUDIT_PATH) assert.equal(mode, 0o644, `${path} is not executable`);
  }
  if (process.platform === "win32") {
    assert.equal(scanTree(outDir).find((f) => f.path === EXEC_FILE)?.diskMode! & 0o111, 0, "on Windows the bit lives only in the map");
  } else {
    assert.notEqual(scanTree(outDir).find((f) => f.path === EXEC_FILE)?.diskMode! & 0o111, 0, "on POSIX the bit is chmod'ed");
    assert.equal(scanTree(outDir).find((f) => f.path === PLAIN_FILE)?.diskMode! & 0o111, 0);
  }
});

test("two runs are byte-identical, in two directories and when rebuilding in place", () => {
  const fx = fixture();
  const a = join(fx.root, "build-e1");
  const b = join(fx.root, "build-e2");
  const first = build(fx, a);
  const second = build(fx, b);
  assert.deepEqual(first.execBits, second.execBits);
  assert.deepEqual(paths(scanTree(a)), paths(scanTree(b)));
  for (const f of scanTree(a)) {
    const other = scanTree(b).find((o) => o.path === f.path);
    assert.ok(other && other.bytes.equals(f.bytes), `${f.path} identical`);
  }
  const again = build(fx, a); // previous build tree is replaced, not merged into
  assert.deepEqual(again, first);
  assert.deepEqual(paths(scanTree(a)), EXPECTED_FILES);
});

test("no host path and no Windows separator appears in any generated file or in the exec-bit map", () => {
  const fx = fixture();
  const outDir = join(fx.root, "build-f");
  const { execBits } = build(fx, outDir);
  for (const key of Object.keys(execBits)) assert.ok(!key.includes("\\"), `${key} is POSIX`);
  for (const rel of ["package.json", "CHANGELOG.md", "README.md", "extensions/pstack-bridge.ts", "extensions/helper.ts", ENABLE_BUILTINS_PATH]) {
    const text = read(outDir, rel).toString("utf8");
    assert.ok(!text.includes("\\"), `${rel} has no backslash`);
    assert.ok(!text.includes(outDir) && !text.includes(outDir.replaceAll("\\", "/")), `${rel} has no host path`);
    assert.ok(!/\r/.test(text), `${rel} is LF`);
  }
});

test("the checkout is not the byte source: stray files and local edits in it never reach the build tree", (t) => {
  const fx = fixture();
  const stray = join(fx.upstreamDir, "pstack", "skills", "alpha", "scripts", "node_modules", "x.js");
  const edited = join(fx.upstreamDir, "pstack", "skills", "alpha", "SKILL.md");
  mkdirSync(join(stray, ".."), { recursive: true });
  writeFileSync(stray, "module.exports = 1;\n");
  writeFileSync(edited, "---\nname: alpha\n---\n\n# edited on disk\r\n");
  t.after(() => {
    rmSync(join(stray, ".."), { recursive: true, force: true });
    writeFileSync(edited, SKILL_TEXT);
  });
  const outDir = join(fx.root, "build-g");
  build(fx, outDir);
  assert.deepEqual(paths(scanTree(outDir)), EXPECTED_FILES);
  assert.equal(read(outDir, "skills/alpha/SKILL.md").toString("utf8"), SKILL_TEXT);
});

test("refuses an outDir that is not empty and not a previous build tree", (t) => {
  const fx = fixture();
  const victim = join(fx.root, "victim");
  mkdirSync(victim);
  writeFileSync(join(victim, "precious.txt"), "keep me");
  t.after(() => rmSync(victim, { recursive: true, force: true }));
  assert.throws(() => build(fx, victim), (err: unknown) => err instanceof BuildError && /refusing to overwrite/.test(err.message));
  assert.equal(readFileSync(join(victim, "precious.txt"), "utf8"), "keep me");

  const aFile = join(fx.root, "a-file");
  writeFileSync(aFile, "still here");
  t.after(() => rmSync(aFile, { force: true }));
  assert.throws(() => build(fx, aFile), (err: unknown) => err instanceof BuildError && /cannot use/.test(err.message));
  assert.equal(readFileSync(aFile, "utf8"), "still here");

  // The source repo's package.json is also named "pistack"; it must never count as a build tree.
  const lookalikeRepo = join(fx.root, "repo-lookalike");
  mkdirSync(lookalikeRepo);
  writeFileSync(join(lookalikeRepo, "package.json"), readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url))));
  writeFileSync(join(lookalikeRepo, "upstream.lock.json"), "{}");
  t.after(() => rmSync(lookalikeRepo, { recursive: true, force: true }));
  assert.throws(() => build(fx, lookalikeRepo), (err: unknown) => err instanceof BuildError && /refusing to overwrite/.test(err.message));
  assert.ok(existsSync(join(lookalikeRepo, "upstream.lock.json")), "source repo shape is left alone");
});

test("fails with the fix named when the checkout or the bare cache is missing", (t) => {
  const fx = fixture();
  const outDir = join(fx.root, "build-h");
  assert.throws(
    () => buildTree({ upstreamDir: join(fx.root, "nope"), lock: fx.lock, cacheDir: fx.cacheDir, outDir, bridgeDir: fx.bridgeDir }),
    (err: unknown) => err instanceof BuildError && /upstream:fetch/.test(err.message),
  );
  const emptyCache = join(fx.root, "empty-cache");
  t.after(() => rmSync(emptyCache, { recursive: true, force: true }));
  assert.throws(
    () => buildTree({ upstreamDir: fx.upstreamDir, lock: fx.lock, cacheDir: emptyCache, outDir, bridgeDir: fx.bridgeDir }),
    (err: unknown) => err instanceof BuildError && /upstream.git/.test(err.message) && /upstream:fetch/.test(err.message),
  );
  assert.ok(!existsSync(outDir), "nothing is written on failure");
});

test("a bridge module may import at run time only a host-provided package, declared as a peer: anything else fails the build, named, before anything is written", (t) => {
  const fx = fixture();
  const bridgeDir = join(fx.root, "bridge-imports");
  const entry = 'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";\nexport default function (pi: ExtensionAPI) {}\n';
  const buildWith = (sibling: string, outDir: string) => {
    rmSync(bridgeDir, { recursive: true, force: true });
    mkdirSync(join(bridgeDir, "scripts"), { recursive: true });
    writeFileSync(join(bridgeDir, "pstack-bridge.ts"), entry);
    writeFileSync(join(bridgeDir, "schemas.ts"), sibling);
    writeFileSync(join(bridgeDir, "scripts", "enable-builtins.mjs"), BRIDGE_SCRIPT_TEXT);
    return buildTree({ upstreamDir: fx.upstreamDir, lock: fx.lock, cacheDir: fx.cacheDir, outDir, bridgeDir });
  };
  t.after(() => rmSync(bridgeDir, { recursive: true, force: true }));

  const ok = join(fx.root, "build-peers-ok");
  const result = buildWith('import { Type } from "typebox";\nexport const schema = Type.Object({});\n', ok);
  assert.equal(result.files, EXPECTED_FILES.length, "a declared peer builds, with the module in the tree");
  assert.equal(read(ok, "extensions/schemas.ts").toString("utf8"), 'import { Type } from "typebox";\nexport const schema = Type.Object({});\n');

  const undeclared = join(fx.root, "build-peers-undeclared");
  // Host-provided, so allowed in principle — but the manifest names only what the bridge imports today.
  assert.throws(
    () => buildWith('import type { AgentMessage } from "@earendil-works/pi-agent-core";\nimport { isAgentMessage } from "@earendil-works/pi-agent-core";\nexport const s = isAgentMessage;\n', undeclared),
    (err: unknown) =>
      err instanceof BuildError &&
      /^extensions\/schemas\.ts imports @earendil-works\/pi-agent-core at run time, but the manifest does not declare it in peerDependencies/.test(err.message),
  );
  assert.ok(!existsSync(undeclared), "nothing is written on failure");

  const foreign = join(fx.root, "build-peers-foreign");
  assert.throws(
    () => buildWith('import leftPad from "left-pad";\nexport const s = leftPad;\n', foreign),
    (err: unknown) =>
      err instanceof BuildError &&
      /^extensions\/schemas\.ts imports left-pad at run time: the bridge may import only what the host supplies \(@earendil-works\/pi-ai, @earendil-works\/pi-agent-core, @earendil-works\/pi-coding-agent, @earendil-works\/pi-tui, typebox\)/.test(
        err.message,
      ),
  );
  assert.ok(!existsSync(foreign), "nothing is written on failure");
});

test("a transform step rewrites copied files before they are written, and sees the Lock and cacheDir", () => {
  const fx = fixture();
  const outDir = join(fx.root, "build-i");
  const result = buildTree({
    upstreamDir: fx.upstreamDir,
    lock: fx.lock,
    cacheDir: fx.cacheDir,
    outDir,
    bridgeDir: fx.bridgeDir,
    transform: (files: TreeFile[], ctx) => {
      assert.deepEqual(ctx.lock, fx.lock);
      assert.equal(ctx.cacheDir, fx.cacheDir);
      return [
        ...files.map((f) => (f.path === "skills/alpha/SKILL.md" ? { ...f, bytes: Buffer.from(`${f.bytes.toString("utf8")}injected\n`) } : f)),
        { path: "docs/harness/pi-electron.md", mode: 0o644, bytes: Buffer.from("# adapter\n") },
      ];
    },
  });
  assert.equal(read(outDir, "skills/alpha/SKILL.md").toString("utf8"), `${SKILL_TEXT}injected\n`);
  assert.ok(existsSync(join(outDir, "docs", "harness", "pi-electron.md")));
  assert.equal(result.files, EXPECTED_FILES.length + 1);
  assert.equal(result.execBits["docs/harness/pi-electron.md"], 0o644);
  assert.equal(result.execBits[EXEC_FILE], 0o755, "modes survive a transform that spreads files");
});
