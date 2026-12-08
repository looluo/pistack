import test from "node:test";
import assert from "node:assert/strict";
import { packageRootFromModuleUrl } from "./root.ts";

test("packageRootFromModuleUrl: the package root is two directories above the entry module", () => {
  // As the host installs it: <packageRoot>/extensions/pstack-bridge.ts. Literals per platform.
  const [url, expected] =
    process.platform === "win32"
      ? ["file:///C:/Users/u/.pi/agent/git/github.com/looluo/pistack/extensions/pstack-bridge.ts", "C:\\Users\\u\\.pi\\agent\\git\\github.com\\looluo\\pistack"]
      : ["file:///home/u/.pi/agent/git/github.com/looluo/pistack/extensions/pstack-bridge.ts", "/home/u/.pi/agent/git/github.com/looluo/pistack"];
  assert.equal(packageRootFromModuleUrl(url), expected);
});
