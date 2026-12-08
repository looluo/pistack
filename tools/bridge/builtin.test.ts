import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBuiltInEnabled } from "./builtin.ts";

function agentDir(t: TestContext, settingsJson?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "pistack-builtin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (settingsJson !== undefined) {
    mkdirSync(join(dir, "agents"));
    writeFileSync(join(dir, "agents", "settings.json"), settingsJson);
  }
  return dir;
}

test("readBuiltInEnabled: true only when the agent dir's agents/settings.json has builtInEnabled === true", (t) => {
  assert.equal(readBuiltInEnabled(agentDir(t, JSON.stringify({ builtInEnabled: true, disabledBuiltIns: [], maxConcurrent: 10 }))), true);
  assert.equal(readBuiltInEnabled(agentDir(t, JSON.stringify({ builtInEnabled: "true" }))), false, "the string is not the boolean");
  assert.equal(readBuiltInEnabled(agentDir(t, JSON.stringify({ builtInEnabled: false, maxConcurrent: 4 }))), false);
  assert.equal(readBuiltInEnabled(agentDir(t, JSON.stringify({ maxConcurrent: 4 }))), false, "key absent");
  assert.equal(readBuiltInEnabled(agentDir(t, "{ not json")), false, "unparsable file is off, not an error");
});

test("readBuiltInEnabled: a missing settings.json means the host default — off", (t) => {
  assert.equal(readBuiltInEnabled(agentDir(t)), false);
});
