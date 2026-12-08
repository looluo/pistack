/**
 * Headless smoke for a build tree: load it the way the host does — with the pi SDK's own
 * `DefaultResourceLoader` (jiti, SDK aliasing) — then fire the bridge's `before_agent_start`
 * handler once with a stand-in context and show what it changed. No Electron, no TTY, no LLM.
 *
 *   PI_CODING_AGENT_DIR=<scratch agent dir> node tools/bridge/testing/headless-smoke.ts [<build dir>] [<cwd>]
 *
 * Defaults: `<build dir>` = `build`, `<cwd>` = the build dir. Proves, and exits 1 otherwise:
 *   - the entry loads under the real loader with no extension errors;
 *   - the handler adds one `<pstack>` section (shown as the SDK's own `buildSystemPrompt` renders it)
 *     and returns nothing — no `systemPrompt` key;
 *   - with built-ins off (a fresh scratch dir): one warning, once; profiles are self-written when
 *     the tree ships `agents/*.md` (reported as `missing` until the generator emits them).
 *
 * Safety: the bridge writes into the agent dir, so the script refuses to run without
 * PI_CODING_AGENT_DIR or when it is the real `~/.pi/agent`. Redirect HOME / USERPROFILE into the
 * scratch dir as well, so nothing the SDK resolves from the home directory lands outside it.
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import type { BeforeAgentStartEvent, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BRIDGE_PATH } from "../../generator/manifest.ts";
import { PSTACK_SECTION } from "../inject.ts";
import { PROFILE_FILES } from "../profiles.ts";

// Not re-exported by the package root; read from the SDK's dist next to its entry, as the host does.
const sdkCore = new URL("./core/", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { buildSystemPrompt, normalizeBuildSystemPromptOptions } = await import(new URL("system-prompt.js", sdkCore).href);

function fail(message: string): never {
  console.error(`headless-smoke: ${message}`);
  process.exit(1);
}

const agentDir = process.env.PI_CODING_AGENT_DIR;
if (!agentDir) fail("set PI_CODING_AGENT_DIR to a scratch agent dir — the bridge writes Profiles into it");
if (resolve(agentDir) === resolve(homedir(), ".pi", "agent")) fail("PI_CODING_AGENT_DIR is the real ~/.pi/agent; use a scratch dir");

const buildDir = resolve(process.argv[2] ?? "build");
const cwd = resolve(process.argv[3] ?? buildDir);
const entry = join(buildDir, ...BRIDGE_PATH.split("/"));
if (!existsSync(entry)) fail(`${entry} not found: run \`npm run build\` first`);

const loader = new DefaultResourceLoader({ cwd, agentDir, additionalExtensionPaths: [entry] });
await loader.reload(); // lazy: nothing is loaded until reload()
const { extensions, errors, warnings } = loader.getExtensions();
const bridge = extensions.find((e) => resolve(e.path) === entry);
const handlers = bridge?.handlers.get("before_agent_start") ?? [];

const notifications: { message: string; type: string | undefined }[] = [];
const ctx = {
  hasUI: true,
  mode: "tui",
  cwd,
  ui: { notify: (message: string, type?: "info" | "warning" | "error") => void notifications.push({ message, type }) },
  sessionManager: { getSessionDir: () => "" }, // not persisted: the bridge falls back to the cwd's default dir
} as unknown as ExtensionContext;
const event: BeforeAgentStartEvent = {
  type: "before_agent_start",
  messageType: "user",
  prompt: "smoke",
  get systemPrompt() {
    return buildSystemPrompt(this.systemPromptOptions);
  },
  systemPromptOptions: normalizeBuildSystemPromptOptions({ cwd, selectedTools: ["read", "bash"] }),
};
const before = event.systemPrompt;
const result = handlers.length === 1 ? await handlers[0]!(event, ctx) : undefined;

const section: string | undefined = event.systemPromptOptions.sections[PSTACK_SECTION];
const rendered = event.systemPrompt;
const agentsDir = join(agentDir, "agents");
const profiles = PROFILE_FILES.map((name) => (existsSync(join(agentsDir, name)) ? name : null));

console.log(
  JSON.stringify(
    {
      buildDir,
      agentDir,
      loaded: extensions.map((e) => e.path),
      errors,
      warnings,
      handler: {
        registered: handlers.length,
        returned: result ?? null,
        returnedSystemPrompt: typeof result === "object" && result !== null && "systemPrompt" in result,
      },
      section,
      renderedBySdk: rendered.includes(`<${PSTACK_SECTION}>`) && rendered.includes(`</${PSTACK_SECTION}>`),
      promptChanged: rendered !== before,
      profilesOnDisk: profiles,
      profilesShipped: PROFILE_FILES.filter((name) => existsSync(join(buildDir, "agents", name))),
      notifications,
    },
    null,
    2,
  ),
);

const checks: [string, boolean][] = [
  ["no extension errors", errors.length === 0],
  ["bridge loaded", bridge !== undefined],
  ["one before_agent_start handler", handlers.length === 1],
  ["handler returned no systemPrompt", !(typeof result === "object" && result !== null && "systemPrompt" in result)],
  ["<pstack> section injected and rendered by the SDK", section !== undefined && rendered.includes(`<${PSTACK_SECTION}>`)],
  ["session dir and root blocks present", section?.includes("<pstack-session-dir path=") === true && section.includes("<pstack-root path=") === true],
  ["built-ins off: warned once", notifications.length === 1 && notifications[0]!.type === "warning"],
];
for (const [name, ok] of checks) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
