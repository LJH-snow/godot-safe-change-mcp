import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repositoryRoot = process.cwd();
const packageJson = JSON.parse(await readFile(path.join(repositoryRoot, "package.json"), "utf8"));
let consumerRoot = await mkdtemp(path.join(tmpdir(), "godot-safe-change-package-"));
// `npm run` exports its own settings (for example npm_config_allow_scripts from a
// global npmrc, or npm_config_loglevel=silent for `-s`) to child processes. Drop
// them so the nested pack and install depend only on npmrc files, not on how
// this script was launched. Uppercase NPM_CONFIG_* set deliberately (as CI does)
// is kept.
const nestedNpmEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith("npm_config_") && !key.startsWith("npm_package_") && !key.startsWith("npm_lifecycle_"),
  ),
);
let extractedPackageRoot;
let tarballPath;

try {
  const packOutput = execFileSync("npm", ["pack", "--json"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: nestedNpmEnvironment,
  });
  const jsonStart = packOutput.indexOf("[\n  {");
  if (jsonStart < 0) {
    throw new Error("npm pack did not return a JSON package manifest.");
  }
  const packed = JSON.parse(packOutput.slice(jsonStart));
  tarballPath = path.join(repositoryRoot, packed[0].filename);
  const packagedPaths = packed[0].files.map((file) => file.path);
  const allowedPackagePaths = new Set([
    ".env.example",
    ".mcp-use/build/index.js",
    ".mcp-use/build/manifest.json",
    ".mcp-use/build/views/public/icon.svg",
    "LICENSE",
    "README.en.md",
    "README.md",
    "README.zh-CN.md",
    "bin/mcp-server.mjs",
    "godot-plugin/review_dock.gd",
    "godot-plugin/playtest_runtime.gd",
    "godot-plugin/visual.gd",
    "godot-plugin/file_checkpoints.gd",
    "godot-plugin/bridge_server.gd",
    "godot-plugin/diagnostics_debugger.gd",
    "godot-plugin/plugin.cfg",
    "godot-plugin/plugin.gd",
    "godot-plugin/README.md",
    "package.json",
    "PRIVACY.md",
  ]);
  const missing = [...allowedPackagePaths].filter(file => !packagedPaths.includes(file));
  if (missing.length) throw new Error("Release files missing: " + missing.join(", "));
  const forbiddenPrefixes = [
    "tests/",
    "src/",
    ".agents/",
    ".git/",
    ".github/",
    "docs/",
    "scripts/",
    "task_plan.md",
    "findings.md",
    "progress.md",
    "package-lock.json",
  ];
  const forbiddenFiles = packagedPaths.filter((file) => forbiddenPrefixes.some((prefix) => file === prefix || file.startsWith(prefix)));
  if (forbiddenFiles.length > 0) {
    throw new Error("Package contains development-only files: " + forbiddenFiles.join(", "));
  }
  const unexpectedFiles = packagedPaths.filter((file) => !allowedPackagePaths.has(file));
  if (unexpectedFiles.length > 0) {
    throw new Error("Package contains files outside the release allowlist: " + unexpectedFiles.join(", "));
  }

  const install = spawnSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarballPath], {
    cwd: consumerRoot,
    encoding: "utf8",
    env: nestedNpmEnvironment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (install.status !== 0) {
    if (!`${install.stdout}\n${install.stderr}`.includes("EALLOWSCRIPTS")) {
      throw new Error(`Package installation failed.\n${install.stdout}\n${install.stderr}`);
    }
    await rm(consumerRoot, { recursive: true, force: true });
    consumerRoot = await mkdtemp(path.join(repositoryRoot, ".package-smoke-"));
    execFileSync("tar", ["-xzf", tarballPath, "-C", consumerRoot]);
    extractedPackageRoot = path.join(consumerRoot, "package");
  }

  const installedRoot = extractedPackageRoot ?? path.join(consumerRoot, "node_modules", packageJson.name);
  const requiredFiles = [
    "package.json",
    "bin/mcp-server.mjs",
    ".mcp-use/build/index.js",
    "godot-plugin/plugin.gd",
    "godot-plugin/review_dock.gd",
    "godot-plugin/playtest_runtime.gd",
    "godot-plugin/visual.gd",
    "godot-plugin/file_checkpoints.gd",
    "godot-plugin/plugin.cfg",
  ];
  await Promise.all(requiredFiles.map((file) => access(path.join(installedRoot, file))));
  const installedPackage = JSON.parse(await readFile(path.join(installedRoot, "package.json"), "utf8"));
  if (installedPackage.name !== packageJson.name || installedPackage.version !== packageJson.version) {
    throw new Error("Installed package metadata does not match the source package.");
  }
  const bundle = await import(pathToFileURL(path.join(installedRoot, ".mcp-use/build/index.js")).href);
  if (bundle.default === undefined) {
    throw new Error("The packaged MCP bundle does not expose a default server.");
  }
  const cfg = await readFile(path.join(installedRoot,"godot-plugin/plugin.cfg"),"utf8");
  if (!cfg.includes(`version="${packageJson.version}"`)) throw new Error("Packaged plugin version mismatch");
  if (packageJson.version.includes("-rc.")) {
    if (process.env.GODOT_BIN) execFileSync(process.execPath,["tests/orbit-smoke.mjs"],{
      env:{...nestedNpmEnvironment,ORBIT_PACKAGE_ROOT:installedRoot},stdio:"inherit"
    });
    await mkdir("dist", { recursive: true });
    await copyFile(tarballPath,path.join("dist",path.basename(tarballPath)));
  }
  console.log(`Package smoke passed: ${packageJson.name}@${packageJson.version}`);
} finally {
  await rm(consumerRoot, { recursive: true, force: true });
  if (tarballPath !== undefined) {
    await rm(tarballPath, { force: true });
  }
}
