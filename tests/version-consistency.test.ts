import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

const repositoryRoot = process.cwd();

async function readText(relativePath: string): Promise<string> {
  return readFile(path.join(repositoryRoot, relativePath), "utf8");
}

test("package, lockfile, and Godot plugin report the same version", async () => {
  const packageJson = JSON.parse(await readText("package.json")) as { version: string };
  const lockfile = JSON.parse(await readText("package-lock.json")) as {
    version: string;
    packages: Record<string, { version?: string }>;
  };
  const pluginConfig = await readText("godot-plugin/plugin.cfg");
  const pluginVersion = /^version="([^"]+)"$/m.exec(pluginConfig)?.[1];

  assert.match(packageJson.version, /^\d+\.\d+\.\d+$/);
  assert.equal(lockfile.version, packageJson.version);
  assert.equal(lockfile.packages[""]?.version, packageJson.version);
  assert.equal(pluginVersion, packageJson.version);
});

test("the MCP server reads its version from package.json instead of a literal", async () => {
  const entry = await readText("index.ts");

  assert.match(entry, /import packageJson from "\.\/package\.json" with \{ type: "json" \};/);
  assert.match(entry, /version: packageJson\.version,/);
  assert.doesNotMatch(entry, /version: "\d+\.\d+\.\d+"/);
});
