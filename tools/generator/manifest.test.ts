import test from "node:test";
import assert from "node:assert/strict";
import type { Lock } from "../upstream/lock.ts";
import { bridgeFiles, defaultBridgeDir, runtimeImports } from "./bridge.ts";
import { HOST_PROVIDED_PACKAGES, PEER_DEPENDENCIES, packageVersion, renderChangelog, renderManifest } from "./manifest.ts";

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
  "peerDependencies": {
    "@earendil-works/pi-ai": "*",
    "typebox": "*"
  },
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

test("runtimeImports names the bare packages a module loads at run time, and nothing type-only, relative or built in", () => {
  assert.deepEqual(
    runtimeImports(
      [
        'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";', // types only
        'import { type Static, Type } from "typebox";', // Type is a value
        'import { type A, type B } from "@earendil-works/pi-ai";', // inline types only
        'import { join } from "node:path";', // built in',
        'import { x } from "./root.ts";', // relative',
        'import fs from "node:fs";',
        'import "side-effect";',
        'import {',
        '  a,',
        '  b as c,',
        '} from "multi-line";',
        'export { re } from "re-exported";',
        'export type { gone } from "types-only";',
        '// import { nope } from "commented-out";',
        'const url = import.meta.url;',
        'export default function entry(pi: ExtensionAPI): void {', // a value export: its "clause" cannot reach the next quote
        '  pi.on("before_agent_start", () => {});',
      ].join("\n"),
    ),
    ["typebox", "side-effect", "multi-line", "re-exported"],
  );
});

test("peerDependencies are exactly the host-provided packages the bridge imports at runtime, each as a \"*\" range", () => {
  const imported = new Set(bridgeFiles(defaultBridgeDir()).flatMap((file) => runtimeImports(file.bytes.toString("utf8"))));
  assert.deepEqual([...imported].sort(), ["@earendil-works/pi-ai", "typebox"], "typebox for the schemas, pi-ai for the thinking levels");
  assert.deepEqual([...imported].sort(), Object.keys(PEER_DEPENDENCIES).sort());
  for (const [name, range] of Object.entries(PEER_DEPENDENCIES)) {
    assert.equal(range, "*");
    assert.ok((HOST_PROVIDED_PACKAGES as readonly string[]).includes(name), `${name} is host-provided (docs/packages.md)`);
  }
  assert.deepEqual(JSON.parse(renderManifest(LOCK)).peerDependencies, PEER_DEPENDENCIES);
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
