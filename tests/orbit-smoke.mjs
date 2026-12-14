import { runRepairLoop } from "../scripts/repair-loop.mjs";
const rendered = process.env.GODOT_RENDERED_SMOKE === "1";
import assert from "node:assert/strict";
import {
  mkdir,
  cp,
  mkdtemp,
  realpath,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const repositoryRoot = process.cwd();
const packagedRoot = process.env.ORBIT_PACKAGE_ROOT;
const godotBinary = process.env.GODOT_BIN;
const primaryEndpoint = "http://127.0.0.1:3214/mcp";

const bridgeEndpoint = "http://127.0.0.1:8765";
const runRoot = await realpath(
  await mkdtemp(path.join(tmpdir(), "godot-safe-change-orbit-ci-")),
);
const projectRoot = path.join(runRoot, "orbit");
const stateDirectory = path.join(runRoot, "mcp-state");
let requestId = 1;
let godotProcess;
let primaryMcpProcess;

const output = {
  godot: { value: "" },
  primary: { value: "" },
};

if (!godotBinary) {
  throw new Error(
    "GODOT_BIN is required for the orbit multi-process smoke test.",
  );
}

function capture(processHandle, target) {
  processHandle.stdout.on("data", (chunk) => {
    target.value += chunk.toString();
  });
  processHandle.stderr.on("data", (chunk) => {
    target.value += chunk.toString();
  });
}

function waitFor(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function waitForExit(processHandle) {
  if (processHandle.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => processHandle.once("exit", resolve));
}

function signalProcess(processHandle, signal) {
  if (process.platform !== "win32" && processHandle.pid !== undefined) {
    try {
      process.kill(-processHandle.pid, signal);
      return;
    } catch {}
  }
  processHandle.kill(signal);
}

async function stopProcess(processHandle) {
  if (processHandle === undefined || processHandle.exitCode !== null) {
    return;
  }
  const termination = waitForExit(processHandle);
  signalProcess(processHandle, "SIGTERM");
  if (
    await Promise.race([
      termination.then(() => true),
      waitFor(3000).then(() => false),
    ])
  ) {
    return;
  }
  if (processHandle.exitCode === null) {
    signalProcess(processHandle, "SIGKILL");
    await Promise.race([waitForExit(processHandle), waitFor(3000)]);
  }
}

async function requestAt(endpoint, method, params) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId++, method, params }),
  });
  const text = await response.text();
  const match = text.match(/^data: (.*)$/m);
  if (!match) {
    throw new Error("Missing MCP SSE data: " + text);
  }
  const envelope = JSON.parse(match[1]);
  if (envelope.error) {
    throw new Error(JSON.stringify(envelope.error));
  }
  return envelope.result;
}

function structured(result) {
  if (result.isError) {
    throw new Error(result.content?.[0]?.text ?? "MCP tool error");
  }
  return (
    result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "null")
  );
}

async function waitForMcp(endpoint) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      await requestAt(endpoint, "tools/list", {});
      return;
    } catch {
      await waitFor(250);
    }
  }
  throw new Error(
    "The orbit MCP process did not become available: " + endpoint,
  );
}

async function waitForEditor() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(bridgeEndpoint + "/v1/context", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectRoot }),
      });
      const body = await response.json();
      if (
        body.ok &&
        body.context?.connection === "connected" &&
        body.context.currentScene?.nodes?.length > 0
      ) {
        return body.context;
      }
    } catch {
      await waitFor(250);
    }
  }
  throw new Error("The orbit Godot bridge did not become available.");
}

try {
  console.log("[orbit-smoke] prepare orbit project");
  await cp(path.join(repositoryRoot, "examples/orbit"), projectRoot, {
    recursive: true,
    force: true,
  });
  await cp(
    path.join(packagedRoot ?? repositoryRoot, "godot-plugin"),
    path.join(projectRoot, "addons/godot-safe-change-bridge"),
    {
      recursive: true,
      force: true,
    },
  );
  const main = path.join(projectRoot, "main.tscn");
  await writeFile(
    main,
    (await readFile(main, "utf8")).replace(
      "[connection ",
      '[node name="OrbitBeacon" type="Node2D" parent="."]\n\n[connection ',
    ),
  );
  const projectFile = path.join(projectRoot, "project.godot");
  await writeFile(
    projectFile,
    (await readFile(projectFile, "utf8")) +
      '\n[autoload]\nSafePlaytest="*res://addons/godot-safe-change-bridge/playtest_runtime.gd"\n[editor_plugins]\nenabled=PackedStringArray("res://addons/godot-safe-change-bridge/plugin.cfg")\n',
    "utf8",
  );

  godotProcess = spawn(
    godotBinary,
    [
      "--editor",
      ...(rendered ? [] : ["--headless"]),
      "--path",
      projectRoot,
      "--scene",
      "res://main.tscn",
    ],
    {
      cwd: projectRoot,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  capture(godotProcess, output.godot);
  const environment = {
    ...process.env,
    GODOT_SAFE_CHANGE_STATE_DIR: stateDirectory,
    HOST: "127.0.0.1",
    PORT: "3214",
    GODOT_BRIDGE_URL: bridgeEndpoint,
  };
  primaryMcpProcess = spawn(
    packagedRoot
      ? process.execPath
      : process.platform === "win32"
        ? "npm.cmd"
        : "npm",
    packagedRoot
      ? [path.join(packagedRoot, "bin/mcp-server.mjs")]
      : [
          "run",
          "dev",
          "--",
          "--no-open",
          "--host",
          "127.0.0.1",
          "--port",
          "3214",
        ],
    {
      cwd: repositoryRoot,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      env: environment,
    },
  );
  capture(primaryMcpProcess, output.primary);
  const ctx = await waitForEditor();
  await waitForMcp(primaryEndpoint);
  const listed = await requestAt(primaryEndpoint, "tools/list", {});
  const capabilities = await requestAt(primaryEndpoint, "resources/read", {
    uri: "godot://capabilities",
  });
  const expected = JSON.parse(capabilities.contents[0].text).tools;
  assert.deepEqual(listed.tools.map((t) => t.name).sort(), expected.sort());
  console.log(`Verified ${expected.length} tool registrations`);
  const screenshots = [];
  async function call(name, args = {}) {
    const result = await requestAt(primaryEndpoint, "tools/call", {
      name,
      arguments: { projectRoot, ...args },
    });
    for (const c of result.content ?? [])
      if (c.type === "image") screenshots.push(Buffer.from(c.data, "base64"));
    return structured(result);
  }
  const doctor = await call("project_doctor");
  console.log(doctor);
  assert.equal(doctor.playtestReady, true);
  const graph = await call("project_dependencies");
  assert.ok(
    graph.edges.some((e) => e.kind === "signal" && e.to.includes("_launch")),
  );
  assert.ok(
    (await call("preview_safe_rename", { nodePath: "Launch", newName: "Go" }))
      .blocked,
  );
  const safeRename = await call("preview_safe_rename", {
    nodePath: "OrbitBeacon",
    newName: "Beacon",
  });
  assert.equal(safeRename.blocked, false);
  assert.equal(safeRename.plan.diff[0].kind, "scene.rename_node");
  const task = await call("plan_feature", {
    title: "Verify launch",
    scenePath: "res://main.tscn",
    checks: [
      {
        nodePath: "Launch",
        expectedProperties: [{ property: "text", expected: "Launch" }],
      },
    ],
  });
  const taskId = task.taskId;
  assert.ok((await call("list_tasks")).tasks.some((t) => t.taskId === taskId));
  const original = await readFile(path.join(projectRoot, "main.tscn"));
  const shots = rendered ? [{ action: "capture" }] : [];
  const test = {
    scenePath: "res://main.tscn",
    steps: [
      { action: "wait_node", path: "Launch" },
      {
        action: "layout",
        width: 640,
        height: 360,
        paths: ["Mission", "Launch"],
      },
      ...shots,
      { action: "assert_text", path: "Launch", text: "Launch" },
      { action: "click", path: "Launch" },
      { action: "assert_text", path: "Mission", text: "IN ORBIT" },
      ...shots,
      { action: "profile", frames: 12 },
    ],
  };
  const report = await runRepairLoop({
    call,
    test,
    approve: async (plan) => {
      console.log("Preview", plan.diff);
      assert.equal(plan.diff.length, 1);
      assert.ok(
        ["scene.set_property", "scene.save"].includes(plan.diff[0].kind),
      );
      return true;
    },
    observe: async (r) =>
      console.log(
        r.passed,
        r.failure,
        r.steps?.map(({ image, ...s }) => s),
        r.error,
        r.diagnostics?.errors,
      ),
  });
  assert.equal(report.status, "passed");
  assert.deepEqual(
    report.runs.map((r) => r.passed),
    [false, true],
  );
  const verified = await call("advance_task", { taskId });
  assert.equal(verified.steps[0].status, "succeeded");
  assert.equal((await call("generate_task_report", { taskId })).passed, 1);
  if (rendered) {
    const matrix = await call("run_playtest", {
      scenePath: test.scenePath,
      steps: [
        [1280, 720],
        [1920, 1080],
        [2560, 1440],
        [3440, 1440],
        [1080, 1920],
        [2340, 1080],
      ].map(([width, height]) => ({
        action: "layout",
        width,
        height,
        paths: ["Mission", "Launch"],
      })),
    });
    console.log(matrix.steps);
    assert.equal(matrix.passed, true);
  }
  for (const planId of report.rollbackOrder)
    assert.equal(
      (await call("rollback_scene_change", { planId })).status,
      "rolled_back",
    );
  assert.deepEqual(
    await readFile(path.join(projectRoot, "main.tscn")),
    original,
  );
  assert.equal((await call("editor_context")).revision, ctx.revision);
  if (rendered) {
    assert.equal(
      (
        await call("run_playtest", {
          scenePath: test.scenePath,
          steps: [
            ...shots,
            { action: "assert_text", path: "Launch", text: "Lauch" },
          ],
        })
      ).passed,
      true,
    );
    assert.equal(screenshots.length, 4);
    if (process.env.ORBIT_OUTPUT) {
      const out = process.env.ORBIT_OUTPUT;
      await mkdir(out, { recursive: true });
      for (const [i, label] of [
        "before",
        "after",
        "playing",
        "restored",
      ].entries())
        await writeFile(path.join(out, label + ".png"), screenshots[i]);
    }
  }
  const probe = {
    scenePath: test.scenePath,
    steps: [{ action: "assert_text", path: "Launch", text: "Launch" }],
  };
  const failure = await call("preview_fix", probe);
  assert.equal(failure.repairPlan.diff[0].after, "Launch");
  assert.match(
    (
      await call("diagnose_failure", {
        action: failure.failure.action,
        diagnostics: failure.diagnostics,
      })
    ).advice,
    /text/,
  );
  let loop = await call("run_repair_loop", {
    request: { test: probe, maxRepairs: 1 },
  });
  for (const phase of ["repair", "save"]) {
    assert.equal(loop.phase, phase);
    const { planId, expectedRevision } = loop.plan;
    await call("confirm_scene_change", { planId, expectedRevision });
    loop = await call("run_repair_loop", {
      request: { confirmedPlanId: planId },
    });
  }
  assert.equal(loop.status, "passed");
  assert.equal((await call("verify_feature", probe)).passed, true);
  for (const planId of loop.rollbackOrder)
    await call("rollback_scene_change", { planId });
  assert.deepEqual(
    await readFile(path.join(projectRoot, "main.tscn")),
    original,
  );
  console.log("Orbit smoke passed");
} catch (error) {
  console.error(
    output.godot.value.slice(-2200),
    output.primary.value.slice(-600),
  );
  throw error;
} finally {
  await stopProcess(primaryMcpProcess);
  await stopProcess(godotProcess);
  await rm(runRoot, { recursive: true, force: true });
}
