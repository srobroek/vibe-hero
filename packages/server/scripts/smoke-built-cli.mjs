/**
 * @file smoke-built-cli.mjs — run the BUILT server on a Node version Vitest cannot run on.
 *
 * The published server declares `engines.node: >=18`, but the locked Vitest and
 * Vite need Node 20.19 or newer, so Node 18 cannot run the suite. CI therefore
 * builds once and runs this script under Node 18 and 20 with `mise exec`.
 * It exercises the shipped artifact the way `npx` does:
 *
 *   1. MCP handshake  — spawn `dist/cli/index.js`, `initialize` + `tools/list`
 *                       returns exactly EXPECTED_TOOL_COUNT tools.
 *   2. CLI one-shot   — `get-offer` prints one JSON object with an `offer` or
 *                       `suppressed` key and exits 0.
 *   3. Offline catalog — built `loadBundledCatalog` returns >=3 topics, 0 errors.
 *
 * Prerequisite: `pnpm --filter @vibe-hero/server build` (dist/ exists).
 * Run from anywhere: `node packages/server/scripts/smoke-built-cli.mjs`.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const execFileAsync = promisify(execFile);

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cliDist = join(pkgRoot, "dist", "cli", "index.js");
const bundledDist = join(pkgRoot, "dist", "catalog", "bundled", "index.js");

/** Expected MCP tool count; keep equal to EXPECTED_TOOL_COUNT in test/integration/packaging.test.ts. */
const EXPECTED_TOOL_COUNT = 12;

/** Minimum number of bundled topics the shipped catalog must hold. */
const MIN_BUNDLED_TOPICS = 3;

function fail(message) {
  console.error(`smoke-built-cli: FAIL: ${message}`);
  process.exit(1);
}

if (!existsSync(cliDist)) {
  fail(`${cliDist} is missing; run \`pnpm --filter @vibe-hero/server build\` first`);
}

console.log(`smoke-built-cli: node ${process.version}`);

const home = await mkdtemp(join(tmpdir(), "vibe-hero-smoke-"));
try {
  // 1. MCP handshake over stdio.
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cliDist],
    env: { ...process.env, VIBE_HERO_HOME: home },
  });
  const client = new Client({ name: "smoke-built-cli", version: "0.0.0" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    if (tools.length !== EXPECTED_TOOL_COUNT) {
      fail(`tools/list returned ${tools.length} tools, expected ${EXPECTED_TOOL_COUNT}`);
    }
    console.log(`smoke-built-cli: MCP handshake ok, ${tools.length} tools`);
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }

  // 2. One-shot CLI: one JSON line, exit 0 (an unconfigured profile suppresses the offer).
  const { stdout } = await execFileAsync(
    process.execPath,
    [cliDist, "get-offer", "--session", "smoke", "--tool", "claude-code"],
    { env: { ...process.env, VIBE_HERO_HOME: home }, timeout: 30_000 },
  );
  const lines = stdout.trim().split("\n").filter((l) => l.length > 0);
  if (lines.length !== 1) fail(`get-offer printed ${lines.length} lines, expected 1`);
  const parsed = JSON.parse(lines[0]);
  // A null or array would pass "valid JSON"; the offer shape is an object with offer or suppressed.
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail("get-offer did not print a JSON object");
  }
  if (!("offer" in parsed) && !("suppressed" in parsed)) {
    fail("get-offer output has neither an `offer` nor a `suppressed` key");
  }
  console.log("smoke-built-cli: get-offer ok");

  // 3. Offline bundled catalog, loaded from dist.
  const built = await import(pathToFileURL(bundledDist).href);
  const { topics, errors } = built.loadBundledCatalog();
  if (errors.length > 0) fail(`bundled catalog has ${errors.length} errors`);
  if (topics.length < MIN_BUNDLED_TOPICS) {
    fail(`bundled catalog has ${topics.length} topics, expected >=${MIN_BUNDLED_TOPICS}`);
  }
  console.log(`smoke-built-cli: offline catalog ok, ${topics.length} topics`);
} finally {
  await rm(home, { recursive: true, force: true });
}
