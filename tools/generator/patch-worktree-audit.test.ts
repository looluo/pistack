import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readLock } from "../upstream/lock.ts";
import { hasCachedCommit } from "../upstream/ensure.ts";
import { bareRepoPath, readBlobs } from "../upstream/git.ts";
import { defaultCacheDir, LOCK_FILE } from "../upstream/paths.ts";
import { patchWorktreeAudit, patchWorktreeAuditIn, PatchError, WORKTREE_AUDIT_PATH } from "./patch-worktree-audit.ts";
import type { TreeFile } from "./tree.ts";

/** The Upstream's lines around the Cursor transcripts dir (`:70-75`, `:113-118`), byte for byte, tabs included. */
const HEAD = '[ -s "$prs" ] || echo "[]" > "$prs"\n';
const CURSOR_DIR = [
  "# Transcripts dir: ~/.cursor/projects/<slugified-repo-path>/agent-transcripts.",
  "slug=$(printf '%s' \"$main_wt\" | sed 's#^/##; s#/#-#g')",
  "transcripts=\"$HOME/.cursor/projects/$slug/agent-transcripts\"",
].join("\n");
const NOW = "now=$(date +%s)\n";
const USE = [
  "\tlast=\"-\"; last_ts=0",
  "\tif [ -d \"$transcripts\" ]; then",
  "\t\tf=$(rg -l -e \"${wt}/\" -e \"${wt}\\\"\" \"$transcripts\" 2>/dev/null \\",
  "\t\t\t| xargs stat \"${stat_fmt[@]}\" 2>/dev/null | sort -rn | head -1)",
  "\t\tif [ -n \"$f\" ]; then last_ts=$(echo \"$f\" | awk '{print $1}')",
  "\t\t\tlast=$(fmt_day \"$last_ts\" 2>/dev/null); fi",
  "\tfi",
].join("\n");
const UPSTREAM_SCRIPT = `${HEAD}\n${CURSOR_DIR}\n${NOW}\necho "# base: $base"\n${USE}\n`;

/**
 * What the read of that dir becomes (`:115-116`). NUL-separated: on Windows ripgrep prints
 * `…/--<slug>--\\<file>.jsonl`, and `xargs` takes that backslash for an escape, so `stat` never
 * finds the file and LAST_CHAT stays "-" there. `rg -0` and `xargs -0` pass the path verbatim.
 */
const PI_USE = USE.replace("f=$(rg -l -e", "f=$(rg -0 -l -e").replace("| xargs stat ", "| xargs -0 stat ");

/** What the three Cursor lines become: the Pi sessions dir of the main worktree, under the agent dir Pi uses. */
const PI_DIR = [
  "# Sessions dir (pi-agent-electron): ${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/sessions/--<slug>--/,",
  "# where <slug> is the repo path with its leading separator dropped and \"/\", \"\\\" and \":\" changed to \"-\".",
  "agent_dir=\"${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}\"",
  "slug=$(printf '%s' \"$main_wt\" | sed 's#^/##; s#^\\\\##; s#/#-#g; s#\\\\#-#g; s#:#-#g')",
  "transcripts=\"$agent_dir/sessions/--$slug--\"",
].join("\n");

test("patchWorktreeAudit swaps the Cursor transcripts dir for the Pi sessions dir, makes the read NUL-separated, and touches nothing else", () => {
  const out = patchWorktreeAudit(Buffer.from(UPSTREAM_SCRIPT, "utf8")).toString("utf8");
  assert.equal(out, `${HEAD}\n${PI_DIR}\n${NOW}\necho "# base: $base"\n${PI_USE}\n`);
  assert.ok(!out.includes(".cursor"), "no Cursor path is left, not even outside the three lines");
  assert.equal(out.split("rg -0 -l").length, 2, "the rg line is rewritten once");
  assert.equal(out.split("xargs -0 stat").length, 2, "the xargs line is rewritten once");
  assert.ok(out.includes('"$transcripts" 2>/dev/null'), "the rg line still reads $transcripts");
  assert.ok(!out.includes("rg -l -e"), "the line-separated read is gone");
});

/** Pi's slug rule (session-manager.js:296): drop one leading separator, `/`, `\`, `:` → `-`. */
const SLUGS: readonly [string, string][] = [
  ["/Users/you/proj", "Users-you-proj"],
  ["/home/x/a.b", "home-x-a.b"],
  ["C:/Users/you/proj", "C--Users-you-proj"],
  ["D:\\Users\\you\\proj", "D--Users-you-proj"],
  ["//server/share/x", "-server-share-x"],
];

const bash = spawnSync("bash", ["-c", "exit 0"], { windowsHide: true });

test("the patched slug line, run under bash and sed as the script will run it, computes Pi's slug", (t: TestContext) => {
  if (bash.error || bash.status !== 0) {
    t.skip("bash is not on PATH");
    return;
  }
  const slugLine = patchWorktreeAudit(Buffer.from(UPSTREAM_SCRIPT, "utf8"))
    .toString("utf8")
    .split("\n")
    .find((line) => line.startsWith("slug=")) ?? "";
  assert.notEqual(slugLine, "", "the patched script derives slug=");
  for (const [mainWt, slug] of SLUGS) {
    // Fed as a script, not as a `bash -c` argument: a native program handing an MSYS bash an inline
    // script gets its `/` rewritten by the MSYS path conversion, a file on disk never does.
    const script = `${slugLine}\nprintf '%s' "$slug"\n`;
    const r = spawnSync("bash", [], { input: script, env: { ...process.env, main_wt: mainWt }, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, slug, `${mainWt} → ${slug}`);
  }
});

test("upstream drift: a moved, changed or duplicated line fails the build, naming the script and the line", () => {
  const lines = CURSOR_DIR.split("\n");
  const edits: [number, string][] = [
    [0, "# Transcripts dir: moved"],
    [1, lines[1].replace("s#^/##", "s#^##")],
    [2, lines[2].replace("projects/$slug", "projects/$project")],
  ];
  for (const [i, line] of edits) {
    const text = UPSTREAM_SCRIPT.replace(lines[i], line);
    assert.throws(
      () => patchWorktreeAudit(Buffer.from(text, "utf8")),
      (err: unknown) => err instanceof PatchError && err.message.includes(WORKTREE_AUDIT_PATH) && /occurs 0 times, expected 1/.test(err.message),
      line,
    );
  }
  const missing = UPSTREAM_SCRIPT.replace(`${lines[0]}\n`, "");
  assert.throws(() => patchWorktreeAudit(Buffer.from(missing, "utf8")), PatchError);
  const twice = UPSTREAM_SCRIPT.replace(CURSOR_DIR, `${lines[0]}\n${CURSOR_DIR}`);
  assert.throws(() => patchWorktreeAudit(Buffer.from(twice, "utf8")), /occurs 2 times, expected 1/);
  // The read of $transcripts moved, changed shape or was renamed: the new dir would never be searched.
  const use = USE.split("\n");
  const swaps: [string, string][] = [
    ['"$transcripts" 2>/dev/null', '"$sessions" 2>/dev/null'],
    ["rg -l -e", "rg --list -e"],
    ["xargs stat", "xargs -r stat"],
    [`${use[2]}\n${use[3]}`, `${use[2]}\n\t\t# a comment came between\n${use[3]}`],
  ];
  for (const [from, to] of swaps) {
    assert.ok(UPSTREAM_SCRIPT.includes(from), `the fixture has ${from}`);
    assert.throws(() => patchWorktreeAudit(Buffer.from(UPSTREAM_SCRIPT.replace(from, to), "utf8")), PatchError, to);
  }
  assert.throws(
    () => patchWorktreeAudit(Buffer.from(UPSTREAM_SCRIPT.replace(swaps[0][0], swaps[0][1]), "utf8")),
    (err: unknown) => err instanceof PatchError && err.message.includes(WORKTREE_AUDIT_PATH) && err.message.includes('rg -l -e') && err.message.includes('$transcripts'),
    "the error names the rg line that reads $transcripts",
  );
});

test("patchWorktreeAuditIn rewrites the script in the tree, keeping its mode; a missing script is drift", () => {
  const files: TreeFile[] = [
    { path: WORKTREE_AUDIT_PATH, mode: 0o755, bytes: Buffer.from(UPSTREAM_SCRIPT, "utf8") },
    { path: "skills/poteto-mode/SKILL.md", mode: 0o644, bytes: Buffer.from("# poteto-mode\n") },
  ];
  const out = patchWorktreeAuditIn(files);
  assert.equal(out[0].mode, 0o755);
  assert.ok(out[0].bytes.toString("utf8").startsWith(`${HEAD}\n${PI_DIR}`));
  assert.equal(out[1], files[1], "other files are passed through");
  assert.ok(files[0].bytes.toString("utf8").includes(".cursor/projects"), "the input is not mutated");
  assert.throws(() => patchWorktreeAuditIn([files[1]]), (err: unknown) => err instanceof PatchError && err.message.includes(WORKTREE_AUDIT_PATH) && /upstream:bump/.test(err.message));
});

/**
 * The real script at lock.ref patches cleanly, stays valid bash, and differs from the Upstream in
 * those lines only. Reads the bare cache only; skips on a cold machine.
 */
test("the pinned Upstream's worktree-audit.sh: patched, no .cursor/projects, still valid bash", (t: TestContext) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  const [blob] = readBlobs(bareRepoPath(cacheDir), lock.ref, [`pstack/${WORKTREE_AUDIT_PATH}`]);
  if (!blob) {
    t.skip(`${lock.ref} has no ${WORKTREE_AUDIT_PATH} in the bare cache; run "npm run upstream:fetch" first`);
    return;
  }
  const was = blob.toString("utf8").split("\n");
  assert.equal(was[71], "# Transcripts dir: ~/.cursor/projects/<slugified-repo-path>/agent-transcripts.", "line 72 is where the notes say");
  assert.ok(was[114].startsWith("\t\tf=$(rg -l -e"), "line 115 is the read");
  const now = patchWorktreeAudit(blob).toString("utf8");
  assert.ok(!now.includes(".cursor/projects"));
  assert.ok(now.includes('\ntranscripts="$agent_dir/sessions/--$slug--"\n'));
  const lines = now.split("\n");
  // Lines 72-74 became five and 115-116 gained their -0; everything else is byte-identical.
  assert.deepEqual(lines.slice(0, 71), was.slice(0, 71));
  assert.deepEqual(lines.slice(76, 116), was.slice(74, 114));
  assert.equal(lines[116], was[114].replace("rg -l -e", "rg -0 -l -e"));
  assert.equal(lines[117], was[115].replace("xargs stat", "xargs -0 stat"));
  assert.deepEqual(lines.slice(118), was.slice(116));
  if (!bash.error && bash.status === 0) {
    const r = spawnSync("bash", ["-n"], { input: now, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, `bash -n: ${r.stderr}`);
  }
});
