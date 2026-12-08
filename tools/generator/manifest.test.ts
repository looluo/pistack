import test from "node:test";
import assert from "node:assert/strict";
import type { Lock } from "../upstream/lock.ts";
import { packageVersion, renderChangelog, renderManifest } from "./manifest.ts";

const LOCK: Lock = {
  repo: "https://github.com/cursor/plugins",
  ref: "ecaecf2a4bcdf75d2e0ebfcd3a20dcdbcb2320a8",
  version: "0.15.51",
  piBuild: 1,
};

test("renderManifest renders the Pi package manifest as exact JSON", () => {
  assert.equal(
    renderManifest(LOCK),
    `{
  "name": "pistack",
  "version": "0.15.51-pi.1",
  "type": "module",
  "pi": {
    "extensions": [
      "./extensions/pstack-bridge.ts"
    ],
    "skills": [
      "./skills"
    ],
    "changelogPath": "./CHANGELOG.md"
  }
}
`,
  );
});

test("the version is the Lock's upstream version plus -pi.<piBuild>", () => {
  assert.equal(packageVersion({ ...LOCK, version: "1.2.3", piBuild: 7 }), "1.2.3-pi.7");
  assert.equal(packageVersion(LOCK), "0.15.51-pi.1");
});

test("renderChangelog heads the entry with the package version, as pi's changelog parser reads it", () => {
  const text = renderChangelog(LOCK);
  assert.equal(text.split("\n")[0], "# Changelog");
  assert.equal(text.split("\n")[2], "## [0.15.51-pi.1]");
  assert.match(text, /0\.15\.51/);
  assert.match(text, /ecaecf2a/);
  assert.ok(text.endsWith("\n"), "trailing newline");
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(text), "no dates: the changelog is a pure function of the Lock");
});

test("renderChangelog links the commit only for an http(s) repo and never writes a local repo path", () => {
  assert.match(renderChangelog(LOCK), /from \[ecaecf2\]\(https:\/\/github\.com\/cursor\/plugins\/commit\/ecaecf2a4bcdf75d2e0ebfcd3a20dcdbcb2320a8\)\./);
  const local = renderChangelog({ ...LOCK, repo: "D:\\somewhere\\upstream.git" });
  assert.match(local, /from `ecaecf2`\./);
  assert.ok(!local.includes("D:") && !local.includes("\\"), "no host path");
});
