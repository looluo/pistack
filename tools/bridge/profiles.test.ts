import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureProfiles, generatedBy, PROFILE_FILES } from "./profiles.ts";

const VERSION = "1.2.3-pi.1";

/** Source profiles as the generator emits them (ticket #5): frontmatter carries the `generated_by` marker. */
const SOURCES: Record<string, string> = {
  "poteto-agent.md": `---\nname: poteto-agent\ndescription: pstack code delegate\ngenerated_by: ${generatedBy(VERSION)}\ntools: read, bash, edit, write\n---\n\nDelegate body.\n`,
  // CRLF line endings, as a Windows checkout of upstream may carry.
  "comment-sicko.md": `---\r\nname: comment-sicko\r\ngenerated_by: ${generatedBy(VERSION)}\r\n---\r\n\r\nSicko body.\r\n`,
  // Quoted YAML scalar.
  "pstack-worker.md": `---\nname: pstack-worker\ngenerated_by: "${generatedBy(VERSION)}"\n---\n\nWorker body.\n`,
};

interface Dirs {
  agentDir: string;
  sourcesDir: string;
  target: (name: string) => string;
}

function dirs(t: TestContext): Dirs {
  const root = mkdtempSync(join(tmpdir(), "pistack-profiles-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, "agent");
  const sourcesDir = join(root, "pkg", "agents");
  mkdirSync(sourcesDir, { recursive: true });
  for (const [name, body] of Object.entries(SOURCES)) writeFileSync(join(sourcesDir, name), body);
  return { agentDir, sourcesDir, target: (name: string) => join(agentDir, "agents", name) };
}

function writeTarget(dirs: Dirs, name: string, body: string): void {
  mkdirSync(join(dirs.agentDir, "agents"), { recursive: true });
  writeFileSync(dirs.target(name), body);
}

test("ensureProfiles: missing profiles are written byte-for-byte from the package sources, creating agents/ on demand", (t) => {
  const d = dirs(t);
  assert.deepEqual(ensureProfiles({ agentDir: d.agentDir, sourcesDir: d.sourcesDir }), {
    written: [...PROFILE_FILES],
    kept: [],
    missing: [],
  });
  for (const name of PROFILE_FILES) assert.ok(readFileSync(d.target(name)).equals(Buffer.from(SOURCES[name!])), `${name} copied verbatim`);
});

test("ensureProfiles: a profile whose generated_by differs from the source's (older version, or no marker at all) is overwritten", (t) => {
  const d = dirs(t);
  writeTarget(d, "poteto-agent.md", SOURCES["poteto-agent.md"]!.replace(generatedBy(VERSION), "pstack-bridge 0.9.0-pi.1"));
  writeTarget(d, "comment-sicko.md", "---\nname: comment-sicko\ndescription: written by hand, no marker\n---\nUser's own file.\n");
  assert.deepEqual(ensureProfiles({ agentDir: d.agentDir, sourcesDir: d.sourcesDir }), {
    written: ["poteto-agent.md", "comment-sicko.md", "pstack-worker.md"],
    kept: [],
    missing: [],
  });
  assert.ok(readFileSync(d.target("poteto-agent.md")).equals(Buffer.from(SOURCES["poteto-agent.md"]!)));
  assert.ok(readFileSync(d.target("comment-sicko.md")).equals(Buffer.from(SOURCES["comment-sicko.md"]!)), "CRLF source copied byte-for-byte");
});

test("ensureProfiles: a profile with the same generated_by is left untouched even when the user edited it", (t) => {
  const d = dirs(t);
  ensureProfiles({ agentDir: d.agentDir, sourcesDir: d.sourcesDir });
  const edited = readFileSync(d.target("pstack-worker.md"), "utf8").replace("Worker body.", "Worker body, edited by the user.\nExtra line.");
  writeTarget(d, "pstack-worker.md", edited);
  const older = SOURCES["poteto-agent.md"]!.replace(generatedBy(VERSION), "pstack-bridge 1.0.0-pi.1");
  writeTarget(d, "poteto-agent.md", older.replace("Delegate body.", "Local tweak that a version bump will lose."));

  const result = ensureProfiles({ agentDir: d.agentDir, sourcesDir: d.sourcesDir });
  assert.deepEqual(result, { written: ["poteto-agent.md"], kept: ["comment-sicko.md", "pstack-worker.md"], missing: [] });
  assert.equal(readFileSync(d.target("pstack-worker.md"), "utf8"), edited, "same version: user edits survive");
  assert.ok(readFileSync(d.target("poteto-agent.md")).equals(Buffer.from(SOURCES["poteto-agent.md"]!)), "other version: replaced");
});

test("ensureProfiles: a profile the package does not ship is reported missing and nothing is written or created for it", (t) => {
  const d = dirs(t);
  rmSync(join(d.sourcesDir, "pstack-worker.md"));
  const result = ensureProfiles({ agentDir: d.agentDir, sourcesDir: d.sourcesDir });
  assert.deepEqual(result, { written: ["poteto-agent.md", "comment-sicko.md"], kept: [], missing: ["pstack-worker.md"] });
  assert.ok(!existsSync(d.target("pstack-worker.md")));

  const empty = join(d.agentDir, "elsewhere");
  assert.deepEqual(ensureProfiles({ agentDir: empty, sourcesDir: join(d.sourcesDir, "..", "nope") }), {
    written: [],
    kept: [],
    missing: [...PROFILE_FILES],
  });
  assert.ok(!existsSync(join(empty, "agents")), "agents/ is not created when there is nothing to write");
});

test("generatedBy: the marker names the bridge and the package version", () => {
  assert.equal(generatedBy("0.15.51-pi.1"), "pstack-bridge 0.15.51-pi.1");
});
