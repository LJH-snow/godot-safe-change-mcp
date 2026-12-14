// Build only from the Git index, never from untracked or unstaged inputs.
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
const cwd = mkdtempSync(join(tmpdir(), "safe-change-rc-"));
const output = resolve("dist");
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("npm_")),
);
const run = (cmd, ...args) =>
  execFileSync(cmd, args, { cwd, env, stdio: "inherit" });
try {
  execFileSync("git", ["checkout-index", "--all", "--prefix=" + cwd + "/"]);
  run("npm", "ci", "--no-audit", "--no-fund");
  run("npm", "run", "typecheck");
  run("npm", "test");
  run("npm", "run", "release:check");
  const version = "1.7.0-rc.1";
  for (const filename of ["package.json", "package-lock.json"]) {
    const file = join(cwd, filename);
    const json = JSON.parse(readFileSync(file, "utf8"));
    if (json.version !== "1.6.0")
      throw new Error("Update candidate target for the next release.");
    json.version = version;
    if (json.packages) json.packages[""].version = version;
    writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
  }
  const cfg = join(cwd, "godot-plugin/plugin.cfg");
  writeFileSync(
    cfg,
    readFileSync(cfg, "utf8").replace(
      /^version=".*"$/m,
      `version="${version}"`,
    ),
  );
  run("npm", "run", "package:check");

  mkdirSync(output, { recursive: true });
  const filename = `godot-safe-change-mcp-${version}.tgz`;
  const packed = join(output, filename);
  copyFileSync(join(cwd, "dist", filename), packed);
  const sha = createHash("sha256").update(readFileSync(packed)).digest("hex");
  writeFileSync(packed + ".sha256", `${sha}  ${filename}\n`);
  console.log("Candidate verified", packed, sha);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
