import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, statSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";

const repositoryRoot = process.cwd();
const rendered = process.env.GODOT_RENDERED_SMOKE === "1";
const godotBinary = process.env.GODOT_BIN;
const endpoint = "http://127.0.0.1:3100/mcp";
const secondaryEndpoint = "http://127.0.0.1:3101/mcp";
const noSceneEndpoint = "http://127.0.0.1:3102/mcp";
const bridgeEndpoint = "http://127.0.0.1:8765";
const noSceneBridgeEndpoint = "http://127.0.0.1:8766";
const fixtureRoot = await mkdtemp(path.join(tmpdir(), "godot-safe-change-ci-"));
const noSceneRoot = path.join(
  path.dirname(fixtureRoot),
  `${path.basename(fixtureRoot)}-no-scene-fixture`,
);
const stateDirectory = path.join(fixtureRoot, ".mcp-state");
const noSceneStateDirectory = path.join(fixtureRoot, ".no-scene-mcp-state");
let canonicalFixtureRoot;
const scriptPath = path.join(fixtureRoot, "diagnostic_scene.gd");
let nextRequestId = 1;
let nextDirectPlanId = 1;
let godotProcess;
let mcpProcess;
let secondaryMcpProcess;
let noSceneGodotProcess;
let noSceneMcpProcess;
const godotOutputRef = { value: "" };
const mcpOutputRef = { value: "" };
const secondaryMcpOutputRef = { value: "" };
const noSceneGodotOutputRef = { value: "" };
const noSceneMcpOutputRef = { value: "" };

if (!godotBinary) {
  throw new Error("GODOT_BIN is required for the Godot runtime smoke test.");
}

function capture(processHandle, target) {
  processHandle.stdout.on("data", (chunk) => {
    target.value += chunk.toString();
  });
  processHandle.stderr.on("data", (chunk) => {
    target.value += chunk.toString();
  });
}

function stage(label) {
  console.log(`[godot-smoke] ${label}`);
}

function waitForExit(processHandle) {
  if (processHandle.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => processHandle.once("exit", resolve));
}

function waitFor(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function signalProcess(processHandle, signal) {
  if (process.platform !== "win32" && processHandle.pid !== undefined) {
    try {
      process.kill(-processHandle.pid, signal);
      return;
    } catch {
    }
  }
  processHandle.kill(signal);
}

async function stopProcess(processHandle) {
  if (processHandle === undefined || processHandle.exitCode !== null) {
    return;
  }
  const termination = waitForExit(processHandle);
  signalProcess(processHandle, "SIGTERM");
  const exited = await Promise.race([
    termination.then(() => true),
    waitFor(3000).then(() => false),
  ]);
  if (exited) {
    return;
  }
  if (processHandle.exitCode === null) {
    signalProcess(processHandle, "SIGKILL");
    await Promise.race([waitForExit(processHandle), waitFor(3000)]);
  }
}

async function requestAt(endpointValue, method, params) {
  const response = await fetch(endpointValue, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextRequestId++, method, params }),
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

async function request(method, params) {
  return requestAt(endpoint, method, params);
}

async function bridgeRequestAt(endpointValue, pathname, body, method = "POST") {
  const response = await fetch(endpointValue + pathname, {
    method,
    headers: { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function bridgeRequest(pathname, body, method = "POST") {
  const bridgeBody =
    canonicalFixtureRoot !== undefined &&
    body !== null &&
    typeof body === "object" &&
    body.projectRoot === fixtureRoot
      ? { ...body, projectRoot: canonicalFixtureRoot }
      : body;
  return bridgeRequestAt(bridgeEndpoint, pathname, bridgeBody, method);
}

function structured(result) {
  if (result.isError) {
    throw new Error(result.content?.[0]?.text ?? "MCP tool error");
  }
  return result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "null");
}

async function readEditorContext(projectRoot) {
  return structured(await request("tools/call", {
    name: "editor_context",
    arguments: { projectRoot },
  }));
}

async function waitForMcpEndpoint(endpointValue) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      await requestAt(endpointValue, "tools/list", {});
      return;
    } catch {
      await waitFor(250);
    }
  }
  throw new Error("The secondary MCP process did not become available.");
}

function sceneNode(context, nodePath) {
  return context.currentScene.nodes.find((node) => node.path === nodePath);
}

function fileRevision(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertValueClose(actual, expected, label) {
  if (typeof expected === "number") {
    assert.equal(typeof actual, "number", `${label} should be numeric.`);
    assert.ok(Math.abs(actual - expected) <= 1e-5, `${label} differed: ${actual} vs ${expected}`);
    return;
  }
  if (expected !== null && typeof expected === "object") {
    assert.ok(actual !== null && typeof actual === "object", `${label} should be an object.`);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
    for (const key of Object.keys(expected)) {
      assertValueClose(actual[key], expected[key], `${label}.${key}`);
    }
    return;
  }
  assert.deepEqual(actual, expected, label);
}

async function expectToolErrorAt(endpointValue, name, argumentsValue, pattern = null) {
  await assert.rejects(
    () => requestAt(endpointValue, "tools/call", { name, arguments: argumentsValue }).then(structured),
    (error) => pattern === null || pattern.test(error instanceof Error ? error.message : String(error)),
  );
}

async function expectToolError(name, argumentsValue, pattern = null) {
  return expectToolErrorAt(endpoint, name, argumentsValue, pattern);
}

async function assertDirectChangeRejected(operation, expectedCode) {
  const editorContext = await readEditorContext(fixtureRoot);
  const settingsPath = path.join(fixtureRoot, "project.godot");
  const settingsBefore = await readFile(settingsPath, "utf8");
  const nodePathsBefore = editorContext.currentScene.nodes.map((node) => node.path);
  const response = await bridgeRequest("/v1/changes/apply", {
    projectRoot: editorContext.projectRoot,
    planId: "direct-boundary-" + nextDirectPlanId++,
    expectedRevision: editorContext.revision,
    operations: [operation],
  });
  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.equal(response.body.ok, false);
  assert.equal(response.body.error.code, expectedCode);
  const editorContextAfter = await readEditorContext(fixtureRoot);
  assert.equal(editorContextAfter.revision, editorContext.revision);
  assert.deepEqual(editorContextAfter.currentScene.nodes.map((node) => node.path), nodePathsBefore);
  assert.equal(await readFile(settingsPath, "utf8"), settingsBefore);
}

async function assertDirectInputKeyReplacementRejected(actionName, fromPhysicalKeycode, toPhysicalKeycode, expectedStatus, expectedCode, expectedFileRevision = null) {
  const projectRoot = fixtureRoot;
  const editorContext = await readEditorContext(projectRoot);
  const bridgeProjectRoot = editorContext.projectRoot;
  const before = await bridgeRequest("/v1/input-actions/read", { projectRoot: bridgeProjectRoot, actionName });
  assert.equal(before.body.ok, true, JSON.stringify(before.body));
  const response = await bridgeRequest("/v1/changes/apply", {
    projectRoot: bridgeProjectRoot,
    planId: "direct-input-replace-" + actionName,
    expectedRevision: editorContext.revision,
    expectedFileRevision: expectedFileRevision ?? before.body.snapshot.revision,
    operations: [{ kind: "project.input_action.replace_key", actionName, fromPhysicalKeycode, toPhysicalKeycode }],
  });
  assert.equal(response.status, expectedStatus, JSON.stringify(response.body));
  assert.equal(response.body.ok, false);
  assert.equal(response.body.error.code, expectedCode);
  const after = await bridgeRequest("/v1/input-actions/read", { projectRoot: bridgeProjectRoot, actionName });
  assert.deepEqual(after.body.snapshot, before.body.snapshot);
}

async function previewConfirmApply(projectRoot, reason, operation) {
  const plan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: { projectRoot, reason, operation },
  }));
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot, planId: plan.planId, expectedRevision: plan.expectedRevision },
  }));
  const applied = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot, planId: plan.planId },
  }));
  assert.equal(applied.status, "applied");
  return { plan, applied };
}

async function rollbackPlan(projectRoot, planId) {
  const rollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot, planId },
  }));
  assert.equal(rollback.status, "rolled_back");
  return rollback;
}

async function roundTripSceneProperty(projectRoot, nodePath, property, value) {
  const beforeContext = await readEditorContext(projectRoot);
  const beforeNode = sceneNode(beforeContext, nodePath);
  assert.ok(beforeNode, `Expected ${nodePath} in the editor context.`);
  const beforeValue = beforeNode.properties[property];
  assert.notEqual(beforeValue, undefined, `Expected ${property} on ${nodePath}.`);

  const plan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot,
      reason: `CI ${property} apply and rollback smoke test.`,
      operation: { kind: "scene.set_property", nodePath, property, value },
    },
  }));
  assert.equal(plan.expectedRevision, beforeContext.revision);
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot, planId: plan.planId, expectedRevision: plan.expectedRevision },
  }));
  const applied = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot, planId: plan.planId },
  }));
  assert.equal(applied.status, "applied");
  assert.notEqual(applied.revision, beforeContext.revision);

  const appliedContext = await readEditorContext(projectRoot);
  assert.equal(appliedContext.revision, applied.revision);
  assertValueClose(sceneNode(appliedContext, nodePath)?.properties[property], value, `${nodePath}.${property}`);

  const rollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot, planId: plan.planId },
  }));
  assert.equal(rollback.status, "rolled_back");
  assert.equal(rollback.undoLabel, "Godot Safe Change: Set property");

  const restoredContext = await readEditorContext(projectRoot);
  assert.equal(restoredContext.revision, beforeContext.revision);
  assertValueClose(sceneNode(restoredContext, nodePath)?.properties[property], beforeValue, `${nodePath}.${property} restored`);
}

async function waitForEditorAt(endpointValue, projectRoot, godotOutputRef, expectScene) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const result = await requestAt(endpointValue, "tools/call", {
        name: "editor_context",
        arguments: { projectRoot },
      });
      const context = structured(result);
      const hasScene = context.currentScene.nodes.length > 0;
      if (context.connection === "connected" && hasScene === expectScene) {
        return context;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error("Godot EditorPlugin did not become available.\n" + godotOutputRef.value);
}

async function waitForEditor(projectRoot, godotOutputRef) {
  return waitForEditorAt(endpoint, projectRoot, godotOutputRef, true);
}

try {
  stage("prepare fixture");
  await cp(path.join(repositoryRoot, "tests/godot-fixture"), fixtureRoot, {
    recursive: true,
    force: true,
  });
  await cp(path.join(repositoryRoot, "godot-plugin"), path.join(fixtureRoot, "addons/godot-safe-change-bridge"), {
    recursive: true,
    force: true,
  });
  await writeFile(
    path.join(fixtureRoot, "project.godot"),
    (await readFile(path.join(fixtureRoot, "project.godot"), "utf8")) +
      '\n[autoload]\nSafePlaytest="*res://addons/godot-safe-change-bridge/playtest_runtime.gd"\n\n[editor_plugins]\nenabled=PackedStringArray("res://addons/godot-safe-change-bridge/plugin.cfg")\n',
    "utf8",
  );
  await cp(path.join(repositoryRoot, "tests/godot-fixture"), noSceneRoot, {
    recursive: true,
    force: true,
  });
  await rm(path.join(noSceneRoot, ".godot"), { recursive: true, force: true });
  await cp(path.join(repositoryRoot, "godot-plugin"), path.join(noSceneRoot, "addons/godot-safe-change-bridge"), {
    recursive: true,
    force: true,
  });
  const noSceneProjectFile = path.join(noSceneRoot, "project.godot");
  const noSceneProject = await readFile(noSceneProjectFile, "utf8");
  await writeFile(
    noSceneProjectFile,
    noSceneProject.replace(/^run\/main_scene=.*\r?\n/m, "") +
      '\n[editor_plugins]\nenabled=PackedStringArray("res://addons/godot-safe-change-bridge/plugin.cfg")\n' +
      "[godot_safe_change]\nbridge_port=8766\n",
    "utf8",
  );

  const dockCheck = execFileSync(godotBinary, ["--headless", "--path", fixtureRoot, "--script", "res://review_check.gd"], { encoding: "utf8", timeout: 15000 });
  assert.match(dockCheck, /Review dock checks passed/);
  godotProcess = spawn(
    godotBinary,
    [
      "--editor",
      ...(rendered ? [] : ["--headless"]),
      "--path",
      fixtureRoot,
      "--scene",
      "res://main.tscn",
    ],
    {
      cwd: fixtureRoot,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  capture(godotProcess, godotOutputRef);
  stage("wait for editor bridge");
  const mcpEnvironment = { ...process.env, GODOT_SAFE_CHANGE_STATE_DIR: stateDirectory };
  mcpProcess = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev", "--", "--no-open", "--host", "127.0.0.1", "--port", "3100"], {
    cwd: repositoryRoot,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: mcpEnvironment,
  });
  capture(mcpProcess, mcpOutputRef);
  secondaryMcpProcess = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev", "--", "--no-open", "--host", "127.0.0.1", "--port", "3101"], {
    cwd: repositoryRoot,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: mcpEnvironment,
  });
  capture(secondaryMcpProcess, secondaryMcpOutputRef);
  const context = await waitForEditor(fixtureRoot, godotOutputRef);
  canonicalFixtureRoot = context.projectRoot;
  await waitForMcpEndpoint(secondaryEndpoint);
  assert.equal(context.connection, "connected");
  assert.ok(context.currentScene.nodes.length > 0);

  stage("exercise review, layout, impact, checkpoint and playtest tools");
  const assist = async (name, args = {}) => structured(await request("tools/call", { name, arguments: { projectRoot:fixtureRoot, ...args } }));
  const layout = await assist("verify_ui_layout",{paths:["Canvas/Title","Canvas/ColorPanel"]});
  assert.equal(layout.passed,true);
  const impact = await assist("analyze_change_impact",{nodePath:"Canvas/Title"});
  assert.ok(impact.hits.some(hit=>hit.path==="res://main.tscn"));
  const menu = await assist("preview_ui_menu",{menu:{parentPath:"Canvas",name:"TestMenu",children:[{name:"Header",type:"Label",text:"Main menu"},{name:"Play",type:"Button",text:"Play"},{name:"Options",type:"Button",text:"Options"},{name:"Quit",type:"Button",text:"Quit"}]}});
  const dockReport = await assist("sync_editor_review");
  assert.equal(dockReport.planId,menu.planId);
  assert.equal(dockReport.decision,"pending");
  await expectToolError("sync_editor_review", {projectRoot:fixtureRoot,confirm:{planId:menu.planId,expectedRevision:menu.expectedRevision}}, /CONFIRMATION_REQUIRED/);
  await assist("confirm_scene_change",{planId:menu.planId,expectedRevision:menu.expectedRevision});
  await assist("apply_scene_change",{planId:menu.planId});
  await waitFor(100);
  assert.equal(sceneNode(await readEditorContext(fixtureRoot),"Canvas/TestMenu/Play").properties.text,"Play");
  assert.equal((await assist("sync_editor_review")).decision,"applied");
  assert.equal((await assist("verify_ui_layout",{paths:["Canvas/TestMenu/Play","Canvas/TestMenu/Options","Canvas/TestMenu/Quit"]})).passed,true);
  await expectToolError("preview_scene_change",{projectRoot:fixtureRoot, reason:"Container controls the size", operation:{kind:"scene.set_property",nodePath:"Canvas/TestMenu/Play",property:"size",value:{x:40,y:32}}},/VBoxContainer/);
  await assist("rollback_scene_change",{planId:menu.planId});
  assert.equal((await readEditorContext(fixtureRoot)).revision,context.revision);
  const copy = await assist("create_checkpoint",{scriptPath:"res://diagnostic_scene.gd"});
  assert.equal((await assist("list_checkpoints")).checkpoints[0].id,copy.id);
  const original = await readFile(scriptPath,"utf8");
  await writeFile(scriptPath,original+"\n# later change\n");
  const comparison = await assist("compare_checkpoint",{id:copy.id});
  assert.equal(comparison.changed,true);
  await expectToolError("preview_restore_checkpoint", {projectRoot:fixtureRoot,id:copy.id,currentRevision:copy.revision}, /REVISION_CONFLICT/);
  const restore = await assist("preview_restore_checkpoint",{id:copy.id,currentRevision:comparison.currentRevision});
  await assist("confirm_scene_change",{planId:restore.planId,expectedRevision:restore.expectedRevision});
  await assist("apply_scene_change",{planId:restore.planId});
  assert.equal(await readFile(scriptPath,"utf8"),original);
  await assist("accept_scene_change",{planId:restore.planId});
  await assist("delete_checkpoint",{id:copy.id});
  const played = await assist("run_playtest",{previewRepair:true,scenePath:"res://main.tscn",steps:[{action:"wait_node",path:"Canvas"},{action:"assert_text",path:"Canvas/Title",text:"Fixture label"}]});
  assert.equal(played.passed,true,JSON.stringify(played));
  assert.equal(played.repairPlan?.mode,"preview", JSON.stringify(played));
  assert.equal(played.repairPlan.operations[0].nodeName,"RepairMarker");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot),"RepairMarker"),undefined);
  await waitFor(300);
  const clicked = await assist("run_playtest",{scenePath:"res://playtest.tscn",steps:[
    {action:"wait_scene",scene:"res://playtest.tscn"},
    {action:"click",path:"Start"},{action:"assert_text",path:"Start",text:"Ready"},
    {action:"input",name:"ui_right"},{action:"assert_text",path:"Start",text:"Playing"}
  ]});
  assert.equal(clicked.passed,true,JSON.stringify(clicked));
  await waitFor(300);
  const negative = await assist("run_playtest",{scenePath:"res://main.tscn",steps:[{action:"assert_node",path:"MissingNode"},{action:"assert_node",path:"Canvas"}]});
  assert.equal(negative.passed,false);
  assert.equal(negative.steps.length,1);
  if (rendered) {
    await waitFor(350);
    const editorImage = await request("tools/call",{name:"capture_editor_viewport", arguments:{projectRoot:fixtureRoot}});
    const sample = structured(editorImage).sample;
    assert.ok(editorImage.content.some(item=>item.type==="image" && item.data.startsWith("iVBOR")));
    const game = await request("tools/call",{name:"run_playtest",arguments:{projectRoot:fixtureRoot,scenePath:"res://main.tscn",steps:[{action:"wait_node",path:"Canvas"},{action:"capture"},{action:"capture",path:"Canvas/Title"}]}});
    assert.equal(structured(game).passed,true);
    assert.equal(game.content.filter(item=>item.type==="image" && item.data.startsWith("iVBOR")).length,2);
    const diff = structured(await request("tools/call",{name:"compare_screenshots",arguments:{before:sample,after:structured(game).steps[1].image.sample}}));
    assert.ok(diff.changedPixels>0);
    stage("rendered viewport, game and region captures passed");
  } else {
    await expectToolError("capture_editor_viewport",{projectRoot:fixtureRoot},/OPERATION_REJECTED/);
  }
  stage("review, layout, impact, checkpoint and playtest complete");
  stage("start no-scene editor bridge");
  noSceneGodotProcess = spawn(
    godotBinary,
    ["--editor", "--headless", "--path", noSceneRoot],
    {
      cwd: noSceneRoot,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  capture(noSceneGodotProcess, noSceneGodotOutputRef);
  const noSceneMcpEnvironment = {
    ...process.env,
    GODOT_BRIDGE_URL: noSceneBridgeEndpoint,
    GODOT_SAFE_CHANGE_STATE_DIR: noSceneStateDirectory,
  };
  noSceneMcpProcess = spawn(
    process.platform === "win32" ? "npm.cmd" : "npm",
    ["run", "dev", "--", "--no-open", "--host", "127.0.0.1", "--port", "3102"],
    {
      cwd: repositoryRoot,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      env: noSceneMcpEnvironment,
    },
  );
  capture(noSceneMcpProcess, noSceneMcpOutputRef);
  const noSceneContext = await waitForEditorAt(noSceneEndpoint, noSceneRoot, noSceneGodotOutputRef, false);
  await waitForMcpEndpoint(noSceneEndpoint);
  assert.equal(noSceneContext.connection, "connected");
  assert.equal(noSceneContext.currentScene.path, null);
  assert.deepEqual(noSceneContext.currentScene.nodes, []);
  const noSceneProjectRoot = noSceneContext.projectRoot;

  stage("exercise no-scene project setting lifecycle");
  const noSceneProjectSettingsFile = path.join(noSceneRoot, "project.godot");
  const noSceneInitialBytes = await readFile(noSceneProjectSettingsFile);
  const noSceneInitialText = noSceneInitialBytes.toString("utf8");
  const noSceneMainSceneBefore = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
    projectRoot: noSceneProjectRoot,
    settingKey: "application/run/main_scene",
  });
  assert.equal(noSceneMainSceneBefore.status, 200, JSON.stringify(noSceneMainSceneBefore.body));
  assert.deepEqual(noSceneMainSceneBefore.body.snapshot, {
    settingKey: "application/run/main_scene",
    exists: false,
    value: null,
    revision: noSceneMainSceneBefore.body.snapshot.revision,
  });
  const noSceneViewportBefore = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
    projectRoot: noSceneProjectRoot,
    settingKey: "display/window/size/viewport_width",
  });
  assert.equal(noSceneViewportBefore.body.snapshot.value, 640);
  assert.equal(noSceneViewportBefore.body.snapshot.revision, noSceneMainSceneBefore.body.snapshot.revision);

  const noSceneViewportPlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      reason: "Exercise project setting persistence without an open scene.",
      operation: {
        kind: "project.setting.set",
        settingKey: "display/window/size/viewport_width",
        value: 1280,
      },
    },
  }));
  assert.equal(noSceneViewportPlan.expectedRevision, noSceneViewportBefore.body.snapshot.revision);
  assert.equal(await readFile(noSceneProjectSettingsFile, "utf8"), noSceneInitialText);
  await expectToolErrorAt(noSceneEndpoint, "apply_scene_change", {
    projectRoot: noSceneRoot,
    planId: noSceneViewportPlan.planId,
  }, /CONFIRMATION_REQUIRED/);
  await requestAt(noSceneEndpoint, "tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      planId: noSceneViewportPlan.planId,
      expectedRevision: noSceneViewportPlan.expectedRevision,
    },
  });
  const noSceneViewportApply = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneViewportPlan.planId },
  }));
  assert.equal(noSceneViewportApply.status, "applied");
  const noSceneAppliedBytes = await readFile(noSceneProjectSettingsFile);
  assert.notDeepEqual(noSceneAppliedBytes, noSceneInitialBytes);
  assert.match(noSceneAppliedBytes.toString("utf8"), /viewport_width=1280/);
  assert.equal(fileRevision(noSceneAppliedBytes).length, 64);
  const noSceneViewportAfterApply = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
    projectRoot: noSceneProjectRoot,
    settingKey: "display/window/size/viewport_width",
  });
  assert.equal(noSceneViewportAfterApply.body.snapshot.value, 1280);
  assert.equal(noSceneViewportAfterApply.body.snapshot.revision, noSceneViewportApply.fileRevision);
  assert.equal(fileRevision(noSceneAppliedBytes), noSceneViewportApply.fileRevision);

  const noSceneViewportRollback = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneViewportPlan.planId },
  }));
  assert.equal(noSceneViewportRollback.status, "rolled_back");
  const noSceneViewportRestoredBytes = await readFile(noSceneProjectSettingsFile);
  assert.deepEqual(noSceneViewportRestoredBytes, noSceneInitialBytes);
  assert.equal(fileRevision(noSceneViewportRestoredBytes), fileRevision(noSceneInitialBytes));
  const noSceneMainSceneAfterViewportRollback = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
    projectRoot: noSceneProjectRoot,
    settingKey: "application/run/main_scene",
  });
  assert.equal(noSceneMainSceneAfterViewportRollback.body.snapshot.exists, false);
  assert.equal(noSceneMainSceneAfterViewportRollback.body.snapshot.value, null);

  const noSceneMainScenePlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      reason: "Set and roll back a main scene from an unconfigured project.",
      operation: {
        kind: "project.setting.set",
        settingKey: "application/run/main_scene",
        value: "res://instance_source.tscn",
      },
    },
  }));
  assert.equal(noSceneMainScenePlan.diff[0].before, null);
  await requestAt(noSceneEndpoint, "tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      planId: noSceneMainScenePlan.planId,
      expectedRevision: noSceneMainScenePlan.expectedRevision,
    },
  });
  const noSceneMainSceneApply = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneMainScenePlan.planId },
  }));
  assert.equal(noSceneMainSceneApply.status, "applied");
  const noSceneMainSceneAfterApply = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
    projectRoot: noSceneProjectRoot,
    settingKey: "application/run/main_scene",
  });
  assert.deepEqual(noSceneMainSceneAfterApply.body.snapshot, {
    settingKey: "application/run/main_scene",
    exists: true,
    value: "res://instance_source.tscn",
    revision: noSceneMainSceneAfterApply.body.snapshot.revision,
  });
  const noSceneMainSceneRollback = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneMainScenePlan.planId },
  }));
  assert.equal(noSceneMainSceneRollback.status, "rolled_back");
  assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
  const noSceneMainSceneAfterRollback = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
    projectRoot: noSceneProjectRoot,
    settingKey: "application/run/main_scene",
  });
  assert.equal(noSceneMainSceneAfterRollback.body.snapshot.exists, false);
  assert.equal(noSceneMainSceneAfterRollback.body.snapshot.value, null);
  assert.equal(noSceneMainSceneAfterRollback.body.snapshot.revision, noSceneMainScenePlan.expectedFileRevision);
  assert.equal(fileRevision(await readFile(noSceneProjectSettingsFile)), fileRevision(noSceneInitialBytes));
  stage("no-scene project setting lifecycle complete");

  stage("exercise uid:// main scene setting");
  const noSceneUid = "uid://cl4wq1e801cq5";
  const noSceneUidPlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      reason: "Set the main scene through a project scene UID reference.",
      operation: {
        kind: "project.setting.set",
        settingKey: "application/run/main_scene",
        value: noSceneUid,
      },
    },
  }));
  assert.equal(noSceneUidPlan.diff[0].after, noSceneUid);
  await requestAt(noSceneEndpoint, "tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      planId: noSceneUidPlan.planId,
      expectedRevision: noSceneUidPlan.expectedRevision,
    },
  });
  const noSceneUidApply = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneUidPlan.planId },
  }));
  assert.equal(noSceneUidApply.status, "applied");
  assert.match(await readFile(noSceneProjectSettingsFile, "utf8"), /run\/main_scene="uid:\/\/cl4wq1e801cq5"/);
  const noSceneUidSnapshot = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
    projectRoot: noSceneProjectRoot,
    settingKey: "application/run/main_scene",
  });
  assert.equal(noSceneUidSnapshot.body.snapshot.exists, true);
  assert.equal(noSceneUidSnapshot.body.snapshot.value, noSceneUid);
  const noSceneUidRollback = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneUidPlan.planId },
  }));
  assert.equal(noSceneUidRollback.status, "rolled_back");
  assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);

  const noSceneUnknownUidPlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      reason: "Reject a uid reference the editor cannot resolve to a project scene.",
      operation: {
        kind: "project.setting.set",
        settingKey: "application/run/main_scene",
        value: "uid://zz9invalid000",
      },
    },
  }));
  await requestAt(noSceneEndpoint, "tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      planId: noSceneUnknownUidPlan.planId,
      expectedRevision: noSceneUnknownUidPlan.expectedRevision,
    },
  });
  await expectToolErrorAt(noSceneEndpoint, "apply_scene_change", {
    projectRoot: noSceneRoot,
    planId: noSceneUnknownUidPlan.planId,
  }, /VALIDATION_FAILED/);
  assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
  stage("uid main scene setting complete");

  if (process.platform !== "win32") {
    stage("exercise permission-driven project setting save failure");
    const noSceneRootMode = statSync(noSceneRoot).mode & 0o777;
    try {
      chmodSync(noSceneRoot, 0o555);
      const noSceneSaveFailurePlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
        name: "preview_scene_change",
        arguments: {
          projectRoot: noSceneRoot,
          reason: "Inject a real ProjectSettings.save() failure through a read-only project directory.",
          operation: {
            kind: "project.setting.set",
            settingKey: "display/window/size/viewport_width",
            value: 800,
          },
        },
      }));
      await requestAt(noSceneEndpoint, "tools/call", {
        name: "confirm_scene_change",
        arguments: {
          projectRoot: noSceneRoot,
          planId: noSceneSaveFailurePlan.planId,
          expectedRevision: noSceneSaveFailurePlan.expectedRevision,
        },
      });
      await expectToolErrorAt(noSceneEndpoint, "apply_scene_change", {
        projectRoot: noSceneRoot,
        planId: noSceneSaveFailurePlan.planId,
      }, /"phase": "save"/);
      await expectToolErrorAt(noSceneEndpoint, "apply_scene_change", {
        projectRoot: noSceneRoot,
        planId: noSceneSaveFailurePlan.planId,
      }, /"recoveryRequired": false/);
      assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
      const noSceneSaveFailureRecovery = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/recovery", {
        projectRoot: noSceneProjectRoot,
      });
      assert.equal(noSceneSaveFailureRecovery.status, 200, JSON.stringify(noSceneSaveFailureRecovery.body));
      assert.equal(noSceneSaveFailureRecovery.body.recovery.pending, false);
      chmodSync(noSceneRoot, noSceneRootMode);
      const noSceneSaveFailureRetry = structured(await requestAt(noSceneEndpoint, "tools/call", {
        name: "apply_scene_change",
        arguments: { projectRoot: noSceneRoot, planId: noSceneSaveFailurePlan.planId },
      }));
      assert.equal(noSceneSaveFailureRetry.status, "applied");
      const noSceneSaveFailureRollback = structured(await requestAt(noSceneEndpoint, "tools/call", {
        name: "rollback_scene_change",
        arguments: { projectRoot: noSceneRoot, planId: noSceneSaveFailurePlan.planId },
      }));
      assert.equal(noSceneSaveFailureRollback.status, "rolled_back");
      assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
      stage("save-failure injection complete");

      stage("exercise permission-driven rollback restore failure");
      const noSceneRollbackFailurePlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
        name: "preview_scene_change",
        arguments: {
          projectRoot: noSceneRoot,
          reason: "Apply a viewport change before injecting a rollback restore failure.",
          operation: {
            kind: "project.setting.set",
            settingKey: "display/window/size/viewport_width",
            value: 832,
          },
        },
      }));
      await requestAt(noSceneEndpoint, "tools/call", {
        name: "confirm_scene_change",
        arguments: {
          projectRoot: noSceneRoot,
          planId: noSceneRollbackFailurePlan.planId,
          expectedRevision: noSceneRollbackFailurePlan.expectedRevision,
        },
      });
      const noSceneRollbackFailureApply = structured(await requestAt(noSceneEndpoint, "tools/call", {
        name: "apply_scene_change",
        arguments: { projectRoot: noSceneRoot, planId: noSceneRollbackFailurePlan.planId },
      }));
      assert.equal(noSceneRollbackFailureApply.status, "applied");
      try {
        chmodSync(noSceneRoot, 0o555);
        await expectToolErrorAt(noSceneEndpoint, "rollback_scene_change", {
          projectRoot: noSceneRoot,
          planId: noSceneRollbackFailurePlan.planId,
        }, /"phase": "rollback"/);
        await expectToolErrorAt(noSceneEndpoint, "rollback_scene_change", {
          projectRoot: noSceneRoot,
          planId: noSceneRollbackFailurePlan.planId,
        }, /"recoveryRequired": true/);
        const noSceneRollbackFailureRecovery = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/recovery", {
          projectRoot: noSceneProjectRoot,
        });
        assert.equal(noSceneRollbackFailureRecovery.status, 200, JSON.stringify(noSceneRollbackFailureRecovery.body));
        assert.deepEqual(noSceneRollbackFailureRecovery.body.recovery, {
          pending: true,
          settingKey: "display/window/size/viewport_width",
          phase: "rollback",
          journalPresent: true,
        });
        const noSceneRollbackFailureSnapshot = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
          projectRoot: noSceneProjectRoot,
          settingKey: "display/window/size/viewport_width",
        });
        assert.equal(noSceneRollbackFailureSnapshot.body.snapshot.value, 832);
      } finally {
        chmodSync(noSceneRoot, noSceneRootMode);
      }
      const noSceneRollbackFailureRetry = structured(await requestAt(noSceneEndpoint, "tools/call", {
        name: "rollback_scene_change",
        arguments: { projectRoot: noSceneRoot, planId: noSceneRollbackFailurePlan.planId },
      }));
      assert.equal(noSceneRollbackFailureRetry.status, "rolled_back");
      assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
      const noSceneRollbackFailureClean = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/recovery", {
        projectRoot: noSceneProjectRoot,
      });
      assert.equal(noSceneRollbackFailureClean.status, 200, JSON.stringify(noSceneRollbackFailureClean.body));
      assert.deepEqual(noSceneRollbackFailureClean.body.recovery, {
        pending: false,
        settingKey: null,
        phase: null,
        journalPresent: false,
      });
      stage("rollback-failure injection complete");
    } finally {
      chmodSync(noSceneRoot, noSceneRootMode);
    }
  } else {
    stage("permission-failure injection skipped on win32");
  }

  stage("exercise cross-editor change lock rejection");
  const noSceneChangeLockDirectory = path.join(noSceneRoot, ".godot", "godot-safe-change", "change-owner.lock");
  const writeChangeLockOwner = async (ownerId, expiresInSeconds) => {
    await mkdir(noSceneChangeLockDirectory, { recursive: true });
    await writeFile(path.join(noSceneChangeLockDirectory, "owner.json"), JSON.stringify({
      schemaVersion: "0.1",
      ownerId,
      purpose: "apply",
      acquiredAt: Math.floor(Date.now() / 1000) - 5,
      expiresAt: Math.floor(Date.now() / 1000) + expiresInSeconds,
    }));
  };
  await writeChangeLockOwner("foreign-editor:9999", 300);
  const noSceneForeignLockPlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      reason: "Apply a viewport change while a foreign editor holds the change lock.",
      operation: {
        kind: "project.setting.set",
        settingKey: "display/window/size/viewport_width",
        value: 848,
      },
    },
  }));
  await requestAt(noSceneEndpoint, "tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      planId: noSceneForeignLockPlan.planId,
      expectedRevision: noSceneForeignLockPlan.expectedRevision,
    },
  });
  await expectToolErrorAt(noSceneEndpoint, "apply_scene_change", {
    projectRoot: noSceneRoot,
    planId: noSceneForeignLockPlan.planId,
  }, /PROJECT_BUSY/);
  await expectToolErrorAt(noSceneEndpoint, "apply_scene_change", {
    projectRoot: noSceneRoot,
    planId: noSceneForeignLockPlan.planId,
  }, /foreign-editor:9999/);
  assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
  await rm(noSceneChangeLockDirectory, { recursive: true, force: true });
  const noSceneForeignLockApply = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneForeignLockPlan.planId },
  }));
  assert.equal(noSceneForeignLockApply.status, "applied");
  const noSceneForeignLockRollback = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneForeignLockPlan.planId },
  }));
  assert.equal(noSceneForeignLockRollback.status, "rolled_back");
  assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
  stage("cross-editor change lock rejection complete");

  stage("exercise stale change lock takeover");
  await writeChangeLockOwner("foreign-editor:9999", -60);
  const noSceneStaleLockPlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      reason: "Take over a stale change lock left behind by a crashed editor.",
      operation: {
        kind: "project.setting.set",
        settingKey: "display/window/size/viewport_width",
        value: 864,
      },
    },
  }));
  await requestAt(noSceneEndpoint, "tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      planId: noSceneStaleLockPlan.planId,
      expectedRevision: noSceneStaleLockPlan.expectedRevision,
    },
  });
  const noSceneStaleLockApply = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneStaleLockPlan.planId },
  }));
  assert.equal(noSceneStaleLockApply.status, "applied");
  assert.equal(existsSync(noSceneChangeLockDirectory), false);
  const noSceneStaleLockRollback = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: noSceneRoot, planId: noSceneStaleLockPlan.planId },
  }));
  assert.equal(noSceneStaleLockRollback.status, "rolled_back");
  assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
  stage("stale change lock takeover complete");

  stage("exercise persistent project setting recovery journal");
  const noSceneRecoveryJournalDirectory = path.join(noSceneRoot, ".godot", "godot-safe-change");
  const noSceneRecoveryJournalFile = path.join(noSceneRecoveryJournalDirectory, "project-settings-recovery.json");
  const noSceneRecoveryClean = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/recovery", {
    projectRoot: noSceneProjectRoot,
  });
  assert.equal(noSceneRecoveryClean.status, 200, JSON.stringify(noSceneRecoveryClean.body));
  assert.deepEqual(noSceneRecoveryClean.body.recovery, {
    pending: false,
    settingKey: null,
    phase: null,
    journalPresent: false,
  });

  const writeNoSceneRecoveryJournal = async (originalBytes, appliedBytes, planId) => {
    await mkdir(noSceneRecoveryJournalDirectory, { recursive: true });
    await writeFile(noSceneRecoveryJournalFile, JSON.stringify({
      schemaVersion: "0.1",
      projectRoot: noSceneProjectRoot,
      settingKey: "display/window/size/viewport_width",
      originalExists: true,
      originalValue: 640,
      originalEffectiveValue: 640,
      originalRevision: fileRevision(originalBytes),
      originalBytes: originalBytes.toString("base64"),
      appliedValue: 1280,
      appliedRevision: fileRevision(appliedBytes),
      appliedBytes: appliedBytes.toString("base64"),
      phase: "save",
      planId,
      savedAt: Math.floor(Date.now() / 1000),
    }));
  };
  const noSceneJournalAppliedBytes = Buffer.from(
    noSceneInitialText.replace("viewport_width=640", "viewport_width=1280"),
    "utf8",
  );

  await writeFile(noSceneProjectSettingsFile, noSceneJournalAppliedBytes);
  await writeNoSceneRecoveryJournal(noSceneInitialBytes, noSceneJournalAppliedBytes, "smoke-journal-restore");
  const noSceneJournalScan = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/recovery", {
    projectRoot: noSceneProjectRoot,
    action: "scan",
  });
  assert.equal(noSceneJournalScan.status, 200, JSON.stringify(noSceneJournalScan.body));
  assert.deepEqual(noSceneJournalScan.body.recovery, {
    pending: false,
    settingKey: null,
    phase: null,
    journalPresent: false,
  });
  assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneInitialBytes);
  const noSceneJournalRestored = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/read", {
    projectRoot: noSceneProjectRoot,
    settingKey: "display/window/size/viewport_width",
  });
  assert.equal(noSceneJournalRestored.body.snapshot.value, 640);
  assert.equal(noSceneJournalRestored.body.snapshot.revision, fileRevision(noSceneInitialBytes));

  const noSceneExternallyEditedBytes = Buffer.concat([
    noSceneJournalAppliedBytes,
    Buffer.from("# external smoke edit\n", "utf8"),
  ]);
  await writeFile(noSceneProjectSettingsFile, noSceneExternallyEditedBytes);
  await writeNoSceneRecoveryJournal(noSceneInitialBytes, noSceneJournalAppliedBytes, "smoke-journal-external");
  const noSceneExternalScan = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/project-settings/recovery", {
    projectRoot: noSceneProjectRoot,
    action: "scan",
  });
  assert.equal(noSceneExternalScan.status, 200, JSON.stringify(noSceneExternalScan.body));
  assert.deepEqual(noSceneExternalScan.body.recovery, {
    pending: true,
    settingKey: "display/window/size/viewport_width",
    phase: "external-edit",
    journalPresent: true,
  });
  assert.deepEqual(await readFile(noSceneProjectSettingsFile), noSceneExternallyEditedBytes);
  const noSceneExternalContext = await bridgeRequestAt(noSceneBridgeEndpoint, "/v1/context", {
    projectRoot: noSceneProjectRoot,
  });
  assert.deepEqual(noSceneExternalContext.body.context.projectSettingRecovery, {
    pending: true,
    settingKey: "display/window/size/viewport_width",
    phase: "external-edit",
  });
  const noSceneBlockedPlan = structured(await requestAt(noSceneEndpoint, "tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      reason: "A new apply must stay blocked while journal recovery is pending.",
      operation: {
        kind: "project.setting.set",
        settingKey: "application/run/main_scene",
        value: "res://instance_source.tscn",
      },
    },
  }));
  await requestAt(noSceneEndpoint, "tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: noSceneRoot,
      planId: noSceneBlockedPlan.planId,
      expectedRevision: noSceneBlockedPlan.expectedRevision,
    },
  });
  await expectToolErrorAt(noSceneEndpoint, "apply_scene_change", {
    projectRoot: noSceneRoot,
    planId: noSceneBlockedPlan.planId,
  }, /PROJECT_BUSY/);
  await rm(noSceneRecoveryJournalFile, { force: true });
  await writeFile(noSceneProjectSettingsFile, noSceneInitialBytes);
  stage("persistent recovery journal complete");
  await stopProcess(noSceneMcpProcess);
  await stopProcess(noSceneGodotProcess);
  await stopProcess(noSceneMcpProcess);
  await stopProcess(noSceneGodotProcess);
  noSceneMcpProcess = undefined;
  noSceneGodotProcess = undefined;

  stage("exercise pre-mutation recovery journal adoption");
  const fixtureRecoveryDirectory = path.join(fixtureRoot, ".godot", "godot-safe-change");
  const fixtureRecoveryJournalFile = path.join(fixtureRecoveryDirectory, "project-settings-recovery.json");
  const fixtureSettingsFile = path.join(fixtureRoot, "project.godot");
  const fixturePrescanInitialBytes = await readFile(fixtureSettingsFile);
  const fixturePrescanSnapshot = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: fixtureRoot,
    settingKey: "display/window/size/viewport_width",
  });
  assert.equal(fixturePrescanSnapshot.body.snapshot.exists, true);
  assert.equal(fixturePrescanSnapshot.body.snapshot.value, 640);
  const fixturePrescanAppliedBytes = Buffer.concat([
    fixturePrescanInitialBytes,
    Buffer.from("# pending prescan journal edit\n", "utf8"),
  ]);
  const fixturePrescanExternalBytes = Buffer.concat([
    fixturePrescanAppliedBytes,
    Buffer.from("# external prescan edit\n", "utf8"),
  ]);
  await mkdir(fixtureRecoveryDirectory, { recursive: true });
  await writeFile(fixtureRecoveryJournalFile, JSON.stringify({
    schemaVersion: "0.1",
    projectRoot: canonicalFixtureRoot ?? fixtureRoot,
    settingKey: "display/window/size/viewport_width",
    originalExists: true,
    originalValue: 640,
    originalEffectiveValue: 640,
    originalRevision: fileRevision(fixturePrescanInitialBytes),
    originalBytes: fixturePrescanInitialBytes.toString("base64"),
    appliedValue: 1152,
    appliedRevision: fileRevision(fixturePrescanAppliedBytes),
    appliedBytes: fixturePrescanAppliedBytes.toString("base64"),
    phase: "save",
    planId: "smoke-prescan-external",
    savedAt: Math.floor(Date.now() / 1000),
  }));
  await writeFile(fixtureSettingsFile, fixturePrescanExternalBytes);
  const fixturePrescanPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "A mutation must adopt a pending recovery journal before applying.",
      operation: {
        kind: "project.setting.set",
        settingKey: "display/window/size/viewport_width",
        value: 800,
      },
    },
  }));
  await request("tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      planId: fixturePrescanPlan.planId,
      expectedRevision: fixturePrescanPlan.expectedRevision,
    },
  });
  await expectToolError("apply_scene_change", {
    projectRoot: fixtureRoot,
    planId: fixturePrescanPlan.planId,
  }, /"phase": "external-edit"/);
  const fixturePrescanRecovery = await bridgeRequest("/v1/project-settings/recovery", {
    projectRoot: fixtureRoot,
  });
  assert.equal(fixturePrescanRecovery.body.recovery.pending, true);
  assert.equal(fixturePrescanRecovery.body.recovery.phase, "external-edit");
  await writeFile(fixtureSettingsFile, fixturePrescanInitialBytes);
  const fixturePrescanResolve = await bridgeRequest("/v1/project-settings/recovery", {
    projectRoot: fixtureRoot,
    action: "scan",
  });
  assert.equal(fixturePrescanResolve.status, 200, JSON.stringify(fixturePrescanResolve.body));
  assert.deepEqual(fixturePrescanResolve.body.recovery, {
    pending: false,
    settingKey: null,
    phase: null,
    journalPresent: false,
  });
  const fixturePrescanRetryPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Apply the viewport change after the adopted recovery was resolved.",
      operation: {
        kind: "project.setting.set",
        settingKey: "display/window/size/viewport_width",
        value: 800,
      },
    },
  }));
  await request("tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      planId: fixturePrescanRetryPlan.planId,
      expectedRevision: fixturePrescanRetryPlan.expectedRevision,
    },
  });
  const fixturePrescanApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: fixturePrescanRetryPlan.planId },
  }));
  assert.equal(fixturePrescanApply.status, "applied");
  const fixturePrescanRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: fixturePrescanRetryPlan.planId },
  }));
  assert.equal(fixturePrescanRollback.status, "rolled_back");
  assert.deepEqual(await readFile(fixtureSettingsFile), fixturePrescanInitialBytes);
  stage("pre-mutation recovery journal adoption complete");

  stage("validate direct plugin input");

  const directInvalidChange = await bridgeRequest("/v1/changes/apply", {
    projectRoot: context.projectRoot,
    planId: "direct-plugin-validation",
    expectedRevision: context.revision,
    operations: [{
      kind: "scene.set_property",
      nodePath: "../Canvas",
      property: "size",
      value: { x: 10, y: 10 },
    }],
  });
  assert.equal(directInvalidChange.status, 400);
  assert.equal(directInvalidChange.body.ok, false);
  assert.equal(directInvalidChange.body.error.code, "VALIDATION_FAILED");
  const directInvalidOperations = [
    { operation: { kind: "scene.create_node", parentPath: ".", nodeName: "UnsafeType", nodeType: "Object" }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.delete_node", nodePath: "." }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.delete_node", nodePath: "../Canvas" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.delete_node", nodePath: "Canvas/Missing" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.reparent_node", nodePath: ".", newParentPath: "Canvas", keepGlobalTransform: true }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.reparent_node", nodePath: "../Canvas", newParentPath: ".", keepGlobalTransform: true }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.reparent_node", nodePath: "Canvas", newParentPath: "Canvas/Title", keepGlobalTransform: true }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.reparent_node", nodePath: "Canvas/Title", newParentPath: "Canvas/Missing", keepGlobalTransform: true }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.reparent_node", nodePath: "Canvas/Title", newParentPath: "Canvas", keepGlobalTransform: true }, errorCode: "OPERATION_REJECTED" },
    { operation: { kind: "scene.rename_node", nodePath: ".", newName: "RenamedRoot" }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.rename_node", nodePath: "Canvas/Missing", newName: "Renamed" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.rename_node", nodePath: "Canvas", newName: "Scriptless" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.rename_node", nodePath: "Canvas", newName: "bad/name" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.duplicate_node", nodePath: ".", newParentPath: "Scriptless", newName: "RootCopy", keepGlobalTransform: true }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.duplicate_node", nodePath: "Canvas/Missing", newParentPath: "Scriptless", newName: "Copy", keepGlobalTransform: true }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.duplicate_node", nodePath: "Canvas", newParentPath: "Canvas/Title", newName: "Copy", keepGlobalTransform: true }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.instantiate_scene", parentPath: "../", scenePath: "res://instance_source.tscn", nodeName: "Copy" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.instantiate_scene", parentPath: ".", scenePath: "res://../outside.tscn", nodeName: "Copy" }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.connect_signal", sourcePath: "Canvas/Missing", signalName: "visibility_changed", targetPath: ".", methodName: "_ready" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.add_group", nodePath: "Canvas/Missing", group: "ci_group_probe" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.add_group", nodePath: "Canvas/Title", group: "bad/group" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.remove_group", nodePath: "Canvas/Title", group: "bad/group" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "project.autoload.add", name: "bad/name", scriptPath: "res://diagnostic_scene.gd" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "project.autoload.add", name: "CiAutoload", scriptPath: "res://../outside.gd" }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "project.autoload.remove", name: "bad/name" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "script.create_file", scriptPath: "res://../outside.gd", content: "extends Node\n" }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "script.create_file", scriptPath: "res://diagnostic_scene.gd", content: "extends Node\n" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "script.create_file", scriptPath: "res://empty.gd", content: "" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "scene.set_property", nodePath: ".", property: "script", value: null }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.attach_script", nodePath: ".", scriptPath: "res://../outside.gd" }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "scene.detach_script", nodePath: "Scriptless" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "resource.replace_reference", resourcePath: "res://../outside.tres", from: "res://old.tres", to: "res://new.tres" }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "script.replace_range", scriptPath: "res://../outside.gd", startLine: 1, endLine: 1, replacement: "safe" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "project.input_action.add_key", actionName: "bad/name", physicalKeycode: 70 }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "project.setting.set", settingKey: "editor/unsafe", value: true }, errorCode: "UNSAFE_OPERATION" },
    { operation: { kind: "project.setting.set", settingKey: "display/window/size/viewport_width", value: 0 }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "project.setting.set", settingKey: "display/window/size/viewport_height", value: 16385 }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "project.setting.set", settingKey: "display/window/size/viewport_width", value: 640, extra: "reject" }, errorCode: "VALIDATION_FAILED" },
    { operation: { kind: "project.setting.set", settingKey: "application/run/main_scene", value: "res://../outside.tscn" }, errorCode: "VALIDATION_FAILED" },
  ];
  for (const invalidOperation of directInvalidOperations) {
    await assertDirectChangeRejected(invalidOperation.operation, invalidOperation.errorCode);
  }
  await assertDirectInputKeyReplacementRejected("remove_binding", 74, 74, 400, "VALIDATION_FAILED");
  await assertDirectInputKeyReplacementRejected("logical_binding", 74, 75, 409, "OPERATION_REJECTED");
  await assertDirectInputKeyReplacementRejected("duplicate_binding", 74, 75, 409, "OPERATION_REJECTED");
  await assertDirectInputKeyReplacementRejected("occupied_binding", 74, 75, 400, "VALIDATION_FAILED");
  await assertDirectInputKeyReplacementRejected("remove_binding", 74, 75, 409, "REVISION_CONFLICT", "stale-settings-revision");

  const nodeSearch = structured(await request("tools/call", {
    name: "search_project",
    arguments: { projectRoot: fixtureRoot, query: "Main", kinds: ["node"] },
  }));
  assert.ok(nodeSearch.results.some((result) => result.nodePath === "."));
  stage("search complete");

  const scriptSearch = structured(await request("tools/call", {
    name: "search_project",
    arguments: { projectRoot: fixtureRoot, query: "diagnostic", kinds: ["script"] },
  }));
  assert.ok(scriptSearch.results.length > 0);
  const signalPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI signal connection preview validation smoke test.",
      operation: {
        kind: "scene.connect_signal",
        sourcePath: "Canvas/Title",
        signalName: "visibility_changed",
        targetPath: ".",
        methodName: "_ready",
      },
    },
  }));
  assert.deepEqual(signalPlan.diff[0], {
    kind: "scene.connect_signal",
    target: "res://main.tscn:Canvas/Title.visibility_changed -> ._ready",
    summary: "Connect Canvas/Title.visibility_changed to ._ready in res://main.tscn",
    sourcePath: "Canvas/Title",
    signalName: "visibility_changed",
    targetPath: ".",
    methodName: "_ready",
  });
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: signalPlan.planId, expectedRevision: signalPlan.expectedRevision },
  }));
  const signalApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: signalPlan.planId },
  }));
  assert.equal(signalApply.status, "applied");
  assert.equal(signalApply.undoLabel, "Godot Safe Change: Connect signal");
  const signalAfterApply = await bridgeRequest("/v1/signals/read", { projectRoot: fixtureRoot });
  assert.equal(signalAfterApply.body.ok, true, JSON.stringify(signalAfterApply.body));
  const appliedSignalNode = signalAfterApply.body.snapshot.nodes.find((node) => node.nodePath === "Canvas/Title");
  assert.ok(appliedSignalNode?.connections.some((connection) =>
    connection.signalName === "visibility_changed" &&
    connection.targetPath === "." &&
    connection.methodName === "_ready",
  ));
  const signalRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: signalPlan.planId },
  }));
  assert.equal(signalRollback.status, "rolled_back");
  assert.equal(signalRollback.undoLabel, "Godot Safe Change: Connect signal");
  const signalAfterRollback = await bridgeRequest("/v1/signals/read", { projectRoot: fixtureRoot });
  const restoredSignalNode = signalAfterRollback.body.snapshot.nodes.find((node) => node.nodePath === "Canvas/Title");
  assert.equal(restoredSignalNode?.connections.some((connection) =>
    connection.signalName === "visibility_changed" &&
    connection.targetPath === "." &&
    connection.methodName === "_ready",
  ), false);
  const disconnectPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Disconnect one exact signal connection through UndoRedo.",
      operation: {
        kind: "scene.disconnect_signal",
        sourcePath: "Canvas/Title",
        signalName: "tree_entered",
        targetPath: ".",
        methodName: "_ready",
      },
    },
  }));
  assert.deepEqual(disconnectPlan.diff[0], {
    kind: "scene.disconnect_signal",
    target: "res://main.tscn:Canvas/Title.tree_entered -> ._ready",
    summary: "Disconnect Canvas/Title.tree_entered from ._ready in res://main.tscn",
    sourcePath: "Canvas/Title",
    signalName: "tree_entered",
    targetPath: ".",
    methodName: "_ready",
  });
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: disconnectPlan.planId, expectedRevision: disconnectPlan.expectedRevision },
  }));
  const disconnectApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: disconnectPlan.planId },
  }));
  assert.equal(disconnectApply.status, "applied");
  assert.equal(disconnectApply.undoLabel, "Godot Safe Change: Disconnect signal");
  const signalAfterDisconnect = await bridgeRequest("/v1/signals/read", { projectRoot: fixtureRoot });
  const disconnectedSignalNode = signalAfterDisconnect.body.snapshot.nodes.find((node) => node.nodePath === "Canvas/Title");
  assert.equal(disconnectedSignalNode?.connections.some((connection) =>
    connection.signalName === "tree_entered" &&
    connection.targetPath === "." &&
    connection.methodName === "_ready",
  ), false);
  const disconnectRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: disconnectPlan.planId },
  }));
  assert.equal(disconnectRollback.status, "rolled_back");
  assert.equal(disconnectRollback.undoLabel, "Godot Safe Change: Disconnect signal");
  const signalAfterDisconnectRollback = await bridgeRequest("/v1/signals/read", { projectRoot: fixtureRoot });
  const restoredDisconnectNode = signalAfterDisconnectRollback.body.snapshot.nodes.find((node) => node.nodePath === "Canvas/Title");
  assert.ok(restoredDisconnectNode?.connections.some((connection) =>
    connection.signalName === "tree_entered" &&
    connection.targetPath === "." &&
    connection.methodName === "_ready",
  ));
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject an unknown signal.",
    operation: {
      kind: "scene.connect_signal",
      sourcePath: "Canvas/Title",
      signalName: "missing_signal",
      targetPath: ".",
      methodName: "_ready",
    },
  }, /VALIDATION_FAILED/);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject an absent exact signal connection.",
    operation: {
      kind: "scene.disconnect_signal",
      sourcePath: "Canvas/Title",
      signalName: "tree_entered",
      targetPath: ".",
      methodName: "missing_method",
    },
  }, /VALIDATION_FAILED/);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject a missing target method.",
    operation: {
      kind: "scene.connect_signal",
      sourcePath: "Canvas/Title",
      signalName: "visibility_changed",
      targetPath: ".",
      methodName: "missing_method",
    },
  }, /VALIDATION_FAILED/);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject an unsafe signal source path.",
    operation: {
      kind: "scene.connect_signal",
      sourcePath: "../Canvas/Title",
      signalName: "visibility_changed",
      targetPath: ".",
      methodName: "_ready",
    },
  });
  stage("signal preview validation complete");
  stage("scene group membership");
  const addGroupPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Add a gameplay group through UndoRedo.",
      operation: { kind: "scene.add_group", nodePath: "Canvas/Title", group: "ci_group_probe" },
    },
  }));
  assert.deepEqual(addGroupPlan.diff[0], {
    kind: "scene.add_group",
    target: "res://main.tscn:Canvas/Title:ci_group_probe",
    summary: "Add group ci_group_probe to Canvas/Title in res://main.tscn",
    nodePath: "Canvas/Title",
    group: "ci_group_probe",
  });
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: addGroupPlan.planId, expectedRevision: addGroupPlan.expectedRevision },
  }));
  const addGroupApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: addGroupPlan.planId },
  }));
  assert.equal(addGroupApply.status, "applied");
  assert.equal(addGroupApply.undoLabel, "Godot Safe Change: Add group");
  const contextAfterAdd = structured(await request("tools/call", {
    name: "editor_context",
    arguments: { projectRoot: fixtureRoot },
  }));
  const titleAfterAdd = contextAfterAdd.currentScene.nodes.find((node) => node.path === "Canvas/Title");
  assert.ok(titleAfterAdd?.groups?.includes("ci_group_probe"));
  const addGroupRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: addGroupPlan.planId },
  }));
  assert.equal(addGroupRollback.status, "rolled_back");
  assert.equal(addGroupRollback.undoLabel, "Godot Safe Change: Add group");
  const contextAfterRollback = structured(await request("tools/call", {
    name: "editor_context",
    arguments: { projectRoot: fixtureRoot },
  }));
  const titleAfterRollback = contextAfterRollback.currentScene.nodes.find((node) => node.path === "Canvas/Title");
  assert.equal(titleAfterRollback?.groups?.includes("ci_group_probe"), false);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject removing a group the node does not belong to.",
    operation: { kind: "scene.remove_group", nodePath: "Canvas/Title", group: "ci_group_probe" },
  }, /OPERATION_REJECTED/);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject a group operation on a missing node.",
    operation: { kind: "scene.add_group", nodePath: "Canvas/Missing", group: "ci_group_probe" },
  }, /VALIDATION_FAILED/);
  stage("scene group membership complete");
  stage("project autoload registration");
  const autoloadReadBefore = await bridgeRequest("/v1/autoloads/read", { projectRoot: fixtureRoot, name: "CiAutoload" });
  assert.equal(autoloadReadBefore.body.ok, true, JSON.stringify(autoloadReadBefore.body));
  assert.equal(autoloadReadBefore.body.snapshot.exists, false);
  const addAutoloadPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Register a CI autoload singleton.",
      operation: { kind: "project.autoload.add", name: "CiAutoload", scriptPath: "res://diagnostic_scene.gd" },
    },
  }));
  assert.deepEqual(addAutoloadPlan.diff[0], {
    kind: "project.autoload.add",
    target: "project.godot:autoload/CiAutoload",
    summary: "Register res://diagnostic_scene.gd as autoload CiAutoload",
    name: "CiAutoload",
    scriptPath: "res://diagnostic_scene.gd",
  });
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: addAutoloadPlan.planId, expectedRevision: addAutoloadPlan.expectedRevision },
  }));
  const addAutoloadApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: addAutoloadPlan.planId },
  }));
  assert.equal(addAutoloadApply.status, "applied");
  const autoloadAfterApply = await bridgeRequest("/v1/autoloads/read", { projectRoot: fixtureRoot, name: "CiAutoload" });
  assert.equal(autoloadAfterApply.body.snapshot.exists, true);
  assert.equal(autoloadAfterApply.body.snapshot.scriptPath, "res://diagnostic_scene.gd");
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject a duplicate autoload registration.",
    operation: { kind: "project.autoload.add", name: "CiAutoload", scriptPath: "res://diagnostic_scene.gd" },
  }, /VALIDATION_FAILED/);
  const addAutoloadRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: addAutoloadPlan.planId },
  }));
  assert.equal(addAutoloadRollback.status, "rolled_back");
  const autoloadAfterRollback = await bridgeRequest("/v1/autoloads/read", { projectRoot: fixtureRoot, name: "CiAutoload" });
  assert.equal(autoloadAfterRollback.body.snapshot.exists, false);
  stage("project autoload registration complete");
  stage("scene node reorder");
  const contextBeforeReorder = structured(await request("tools/call", {
    name: "editor_context",
    arguments: { projectRoot: fixtureRoot },
  }));
  const canvasChildrenBefore = contextBeforeReorder.currentScene.nodes.filter((node) =>
    node.path.startsWith("Canvas/") && !node.path.slice("Canvas/".length).includes("/"));
  const titleIndexBefore = canvasChildrenBefore.findIndex((node) => node.path === "Canvas/Title");
  assert.equal(titleIndexBefore, 0);
  const reorderPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Reorder a node through UndoRedo.",
      operation: { kind: "scene.reorder_node", nodePath: "Canvas/Title", index: 1 },
    },
  }));
  assert.deepEqual(reorderPlan.diff[0], {
    kind: "scene.reorder_node",
    target: "res://main.tscn:Canvas/Title",
    summary: "Reorder Canvas/Title from sibling index 0 to 1 in res://main.tscn",
    nodePath: "Canvas/Title",
    fromIndex: 0,
    toIndex: 1,
  });
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: reorderPlan.planId, expectedRevision: reorderPlan.expectedRevision },
  }));
  const reorderApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: reorderPlan.planId },
  }));
  assert.equal(reorderApply.status, "applied");
  assert.equal(reorderApply.undoLabel, "Godot Safe Change: Reorder node");
  const contextAfterReorder = structured(await request("tools/call", {
    name: "editor_context",
    arguments: { projectRoot: fixtureRoot },
  }));
  const canvasChildrenAfter = contextAfterReorder.currentScene.nodes.filter((node) =>
    node.path.startsWith("Canvas/") && !node.path.slice("Canvas/".length).includes("/"));
  assert.equal(canvasChildrenAfter.findIndex((node) => node.path === "Canvas/Title"), 1);
  const reorderRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: reorderPlan.planId },
  }));
  assert.equal(reorderRollback.status, "rolled_back");
  const contextAfterReorderRollback = structured(await request("tools/call", {
    name: "editor_context",
    arguments: { projectRoot: fixtureRoot },
  }));
  const canvasChildrenRestored = contextAfterReorderRollback.currentScene.nodes.filter((node) =>
    node.path.startsWith("Canvas/") && !node.path.slice("Canvas/".length).includes("/"));
  assert.equal(canvasChildrenRestored.findIndex((node) => node.path === "Canvas/Title"), 0);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject a reorder that changes nothing.",
    operation: { kind: "scene.reorder_node", nodePath: "Canvas/Title", index: 0 },
  }, /OPERATION_REJECTED/);
  stage("scene node reorder complete");
  stage("scene unique name");
  const uniqueNamePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Expose a node to scripts through a unique name.",
      operation: { kind: "scene.set_unique_name", nodePath: "Scriptless", enabled: true },
    },
  }));
  assert.deepEqual(uniqueNamePlan.diff[0], {
    kind: "scene.set_unique_name",
    target: "res://main.tscn:Scriptless",
    summary: "Enable the unique name %Scriptless on Scriptless in res://main.tscn",
    nodePath: "Scriptless",
    enabled: true,
    previous: false,
  });
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: uniqueNamePlan.planId, expectedRevision: uniqueNamePlan.expectedRevision },
  }));
  const uniqueNameApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: uniqueNamePlan.planId },
  }));
  assert.equal(uniqueNameApply.status, "applied");
  assert.equal(uniqueNameApply.undoLabel, "Godot Safe Change: Set unique name");
  const contextAfterUniqueName = structured(await request("tools/call", {
    name: "editor_context",
    arguments: { projectRoot: fixtureRoot },
  }));
  const scriptlessAfterApply = contextAfterUniqueName.currentScene.nodes.find((node) => node.path === "Scriptless");
  assert.equal(scriptlessAfterApply?.uniqueNameInOwner, true);
  const uniqueNameRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: uniqueNamePlan.planId },
  }));
  assert.equal(uniqueNameRollback.status, "rolled_back");
  const contextAfterUniqueNameRollback = structured(await request("tools/call", {
    name: "editor_context",
    arguments: { projectRoot: fixtureRoot },
  }));
  const scriptlessAfterRollback = contextAfterUniqueNameRollback.currentScene.nodes.find((node) => node.path === "Scriptless");
  assert.equal(scriptlessAfterRollback?.uniqueNameInOwner, false);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject a unique name toggle that changes nothing.",
    operation: { kind: "scene.set_unique_name", nodePath: "Scriptless", enabled: false },
  }, /OPERATION_REJECTED/);
  stage("scene unique name complete");
  stage("script file creation");
  const createScriptPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Bootstrap a new gameplay script.",
      operation: {
        kind: "script.create_file",
        scriptPath: "res://ci_created_script.gd",
        content: "extends Node\n\nfunc _ready() -> void:\n\tprint(\"ci script ready\")\n",
      },
    },
  }));
  assert.equal(createScriptPlan.diff[0]?.kind, "script.create_file");
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: createScriptPlan.planId, expectedRevision: createScriptPlan.expectedRevision },
  }));
  const createScriptApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: createScriptPlan.planId },
  }));
  assert.equal(createScriptApply.status, "applied");
  const createdScriptRead = await bridgeRequest("/v1/scripts/read", { projectRoot: fixtureRoot, scriptPath: "res://ci_created_script.gd" });
  assert.equal(createdScriptRead.body.ok, true, JSON.stringify(createdScriptRead.body));
  assert.ok(createdScriptRead.body.snapshot.content.includes("ci script ready"));
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject creating a script that already exists.",
    operation: {
      kind: "script.create_file",
      scriptPath: "res://ci_created_script.gd",
      content: "extends Node\n",
    },
  }, /VALIDATION_FAILED/);
  const createScriptRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: createScriptPlan.planId },
  }));
  assert.equal(createScriptRollback.status, "rolled_back");
  assert.equal(createScriptRollback.undoLabel, "Godot Safe Change: Delete created script");
  const createdScriptReadAfterRollback = await bridgeRequest("/v1/scripts/read", { projectRoot: fixtureRoot, scriptPath: "res://ci_created_script.gd" });
  assert.equal(createdScriptReadAfterRollback.body.ok, false, JSON.stringify(createdScriptReadAfterRollback.body));
  assert.equal(createdScriptReadAfterRollback.body.error.code, "PROJECT_NOT_FOUND");
  stage("script file creation complete");
  stage("expanded node types");
  for (const nodeType of ["Sprite2D", "Timer"]) {
    const expandedPlan = structured(await request("tools/call", {
      name: "preview_scene_change",
      arguments: {
        projectRoot: fixtureRoot,
        reason: "Create a gameplay scaffolding node of an expanded type.",
        operation: { kind: "scene.create_node", parentPath: ".", nodeName: "Ci" + nodeType, nodeType },
      },
    }));
    assert.equal(expandedPlan.diff[0]?.kind, "scene.add_node");
    structured(await request("tools/call", {
      name: "confirm_scene_change",
      arguments: { projectRoot: fixtureRoot, planId: expandedPlan.planId, expectedRevision: expandedPlan.expectedRevision },
    }));
    const expandedApply = structured(await request("tools/call", {
      name: "apply_scene_change",
      arguments: { projectRoot: fixtureRoot, planId: expandedPlan.planId },
    }));
    assert.equal(expandedApply.status, "applied");
    const expandedContext = await readEditorContext(fixtureRoot);
    assert.equal(sceneNode(expandedContext, "Ci" + nodeType)?.type, nodeType);
    const expandedRollback = structured(await request("tools/call", {
      name: "rollback_scene_change",
      arguments: { projectRoot: fixtureRoot, planId: expandedPlan.planId },
    }));
    assert.equal(expandedRollback.status, "rolled_back");
    assert.equal(sceneNode(await readEditorContext(fixtureRoot), "Ci" + nodeType), undefined);
  }
  stage("expanded node types complete");
  const initialCurrentSceneRun = structured(await request("tools/call", {
    name: "run_current_scene",
    arguments: { projectRoot: fixtureRoot, timeoutMs: 30000 },
  }));
  assert.equal(initialCurrentSceneRun.status, "stopped");
  stage("current scene run complete");

  const originalScript = await readFile(scriptPath, "utf8");
  const scenePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI scene apply and rollback smoke test.",
      operation: { kind: "scene.create_node", parentPath: ".", nodeName: "CiMarker", nodeType: "Node2D" },
    },
  }));
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: scenePlan.planId, expectedRevision: scenePlan.expectedRevision },
  }));
  const sceneApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: scenePlan.planId },
  }));
  assert.equal(sceneApply.status, "applied");
  const appliedSceneContext = await readEditorContext(fixtureRoot);
  assert.ok(sceneNode(appliedSceneContext, "CiMarker"));
  const forgedRollback = await bridgeRequest("/v1/changes/rollback", {
    projectRoot: appliedSceneContext.projectRoot,
    planId: "direct-foreign-plan",
    expectedRevision: appliedSceneContext.revision,
  });
  assert.equal(forgedRollback.status, 400);
  assert.equal(forgedRollback.body.error.code, "PLAN_NOT_APPLIED");
  const afterForgedRollback = await readEditorContext(fixtureRoot);
  assert.equal(afterForgedRollback.revision, appliedSceneContext.revision);
  assert.ok(sceneNode(afterForgedRollback, "CiMarker"));
  const staleRollback = await bridgeRequest("/v1/changes/rollback", {
    projectRoot: appliedSceneContext.projectRoot,
    planId: scenePlan.planId,
    expectedRevision: "stale-scene-revision",
  });
  assert.equal(staleRollback.status, 409);
  assert.equal(staleRollback.body.error.code, "REVISION_CONFLICT");
  const afterStaleRollback = await readEditorContext(fixtureRoot);
  assert.equal(afterStaleRollback.revision, appliedSceneContext.revision);
  assert.ok(sceneNode(afterStaleRollback, "CiMarker"));
  const sceneRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: scenePlan.planId },
  }));
  assert.equal(sceneRollback.status, "rolled_back");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), "CiMarker"), undefined);
  stage("scene create rollback complete");

  const beforeDeleteContext = await readEditorContext(fixtureRoot);
  const directChildrenBeforeDelete = beforeDeleteContext.currentScene.nodes
    .filter((node) => node.path !== "." && !node.path.includes("/"))
    .map((node) => node.path);
  const canvasSubtreeBefore = beforeDeleteContext.currentScene.nodes
    .filter((node) => node.path === "Canvas" || node.path.startsWith("Canvas/"))
    .map(({ path: nodePath, name, type, properties }) => ({ path: nodePath, name, type, properties }));
  assert.deepEqual(canvasSubtreeBefore.map((node) => node.path), ["Canvas", "Canvas/Title", "Canvas/ColorPanel"]);
  const deleteNodePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI scene subtree deletion apply and rollback smoke test.",
      operation: { kind: "scene.delete_node", nodePath: "Canvas" },
    },
  }));
  assert.deepEqual(deleteNodePlan.diff[0]?.deletedNodes.map((node) => node.path), canvasSubtreeBefore.map((node) => node.path));
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: deleteNodePlan.planId, expectedRevision: deleteNodePlan.expectedRevision },
  }));
  const deleteNodeApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: deleteNodePlan.planId },
  }));
  assert.equal(deleteNodeApply.status, "applied");
  assert.equal(deleteNodeApply.undoLabel, "Godot Safe Change: Delete node");
  const afterDeleteContext = await readEditorContext(fixtureRoot);
  assert.equal(afterDeleteContext.currentScene.nodes.some((node) => node.path === "Canvas" || node.path.startsWith("Canvas/")), false);
  assert.deepEqual(
    afterDeleteContext.currentScene.nodes.filter((node) => node.path !== "." && !node.path.includes("/")).map((node) => node.path),
    directChildrenBeforeDelete.filter((nodePath) => nodePath !== "Canvas"),
  );
  const staleDeleteRollback = await bridgeRequest("/v1/changes/rollback", {
    projectRoot: afterDeleteContext.projectRoot,
    planId: deleteNodePlan.planId,
    expectedRevision: "stale-delete-scene-revision",
  });
  assert.equal(staleDeleteRollback.status, 409);
  assert.equal(staleDeleteRollback.body.error.code, "REVISION_CONFLICT");
  const afterStaleDeleteRollback = await readEditorContext(fixtureRoot);
  assert.equal(afterStaleDeleteRollback.revision, afterDeleteContext.revision);
  assert.equal(afterStaleDeleteRollback.currentScene.nodes.some((node) => node.path === "Canvas" || node.path.startsWith("Canvas/")), false);
  const deleteNodeRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: deleteNodePlan.planId },
  }));
  assert.equal(deleteNodeRollback.status, "rolled_back");
  const afterDeleteRollback = await readEditorContext(fixtureRoot);
  const restoredCanvasSubtree = afterDeleteRollback.currentScene.nodes
    .filter((node) => node.path === "Canvas" || node.path.startsWith("Canvas/"))
    .map(({ path: nodePath, name, type, properties }) => ({ path: nodePath, name, type, properties }));
  assert.deepEqual(restoredCanvasSubtree, canvasSubtreeBefore);
  assert.deepEqual(
    afterDeleteRollback.currentScene.nodes.filter((node) => node.path !== "." && !node.path.includes("/")).map((node) => node.path),
    directChildrenBeforeDelete,
  );
  stage("scene subtree delete apply and rollback complete");

  const beforeReparentContext = await readEditorContext(fixtureRoot);
  const reparentPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI scene reparent apply and rollback smoke test.",
      operation: { kind: "scene.reparent_node", nodePath: "Canvas", newParentPath: "Scriptless" },
    },
  }));
  assert.equal(reparentPlan.diff[0]?.fromNodePath, "Canvas");
  assert.equal(reparentPlan.diff[0]?.toNodePath, "Scriptless/Canvas");
  assert.equal(reparentPlan.diff[0]?.fromIndex, 0);
  assert.equal(reparentPlan.diff[0]?.toIndex, 0);
  assert.equal(reparentPlan.diff[0]?.keepGlobalTransform, true);
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: reparentPlan.planId, expectedRevision: reparentPlan.expectedRevision },
  }));
  const reparentApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: reparentPlan.planId },
  }));
  assert.equal(reparentApply.status, "applied");
  assert.equal(reparentApply.undoLabel, "Godot Safe Change: Reparent node");
  const afterReparentContext = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(afterReparentContext, "Canvas"), undefined);
  assert.equal(sceneNode(afterReparentContext, "Scriptless/Canvas/Title")?.properties.text, "Fixture label");
  const reparentRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: reparentPlan.planId },
  }));
  assert.equal(reparentRollback.status, "rolled_back");
  const afterReparentRollback = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(afterReparentRollback, "Scriptless/Canvas"), undefined);
  assert.deepEqual(afterReparentRollback.currentScene.nodes, beforeReparentContext.currentScene.nodes);
  stage("scene reparent apply and rollback complete");

  const beforeRenameContext = await readEditorContext(fixtureRoot);
  const renamePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI scene rename apply and rollback smoke test.",
      operation: { kind: "scene.rename_node", nodePath: "Canvas", newName: "HUD" },
    },
  }));
  assert.deepEqual(renamePlan.diff[0]?.affectedPaths, [
    { from: "Canvas", to: "HUD" },
    { from: "Canvas/Title", to: "HUD/Title" },
    { from: "Canvas/ColorPanel", to: "HUD/ColorPanel" },
  ]);
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: renamePlan.planId, expectedRevision: renamePlan.expectedRevision },
  }));
  const renameApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: renamePlan.planId },
  }));
  assert.equal(renameApply.status, "applied");
  assert.equal(renameApply.undoLabel, "Godot Safe Change: Rename node");
  const afterRenameContext = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(afterRenameContext, "Canvas"), undefined);
  assert.equal(sceneNode(afterRenameContext, "HUD/Title")?.properties.text, "Fixture label");
  const renameRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: renamePlan.planId },
  }));
  assert.equal(renameRollback.status, "rolled_back");
  const afterRenameRollback = await readEditorContext(fixtureRoot);
  assert.deepEqual(afterRenameRollback.currentScene.nodes, beforeRenameContext.currentScene.nodes);
  stage("scene rename apply and rollback complete");

  const beforeDuplicateContext = await readEditorContext(fixtureRoot);
  const duplicateSubtreeBefore = beforeDuplicateContext.currentScene.nodes
    .filter((node) => node.path === "Canvas" || node.path.startsWith("Canvas/"))
    .map(({ path: nodePath, name, type, properties }) => ({ path: nodePath, name, type, properties }));
  const duplicatePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI scene subtree duplication apply and rollback smoke test.",
      operation: { kind: "scene.duplicate_node", nodePath: "Canvas", newParentPath: "Scriptless", newName: "CanvasCopy" },
    },
  }));
  assert.deepEqual(duplicatePlan.diff[0]?.duplicatedNodes.map((node) => node.to), [
    "Scriptless/CanvasCopy",
    "Scriptless/CanvasCopy/Title",
    "Scriptless/CanvasCopy/ColorPanel",
  ]);
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: duplicatePlan.planId, expectedRevision: duplicatePlan.expectedRevision },
  }));
  const duplicateApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: duplicatePlan.planId },
  }));
  assert.equal(duplicateApply.status, "applied");
  assert.equal(duplicateApply.undoLabel, "Godot Safe Change: Duplicate node");
  const afterDuplicateContext = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(afterDuplicateContext, "Scriptless/CanvasCopy/Title")?.properties.text, "Fixture label");
  assert.equal(sceneNode(afterDuplicateContext, "Scriptless/CanvasCopy/ColorPanel")?.properties.color.a, 1);
  const duplicateRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: duplicatePlan.planId },
  }));
  assert.equal(duplicateRollback.status, "rolled_back");
  const afterDuplicateRollback = await readEditorContext(fixtureRoot);
  assert.deepEqual(
    afterDuplicateRollback.currentScene.nodes
      .filter((node) => node.path === "Canvas" || node.path.startsWith("Canvas/"))
      .map(({ path: nodePath, name, type, properties }) => ({ path: nodePath, name, type, properties })),
    duplicateSubtreeBefore,
  );
  assert.equal(sceneNode(afterDuplicateRollback, "Scriptless/CanvasCopy"), undefined);
  stage("scene subtree duplicate apply and rollback complete");

  const beforeInstantiateContext = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(beforeInstantiateContext, "InstanceCopy"), undefined);
  const instanceSourcePath = path.join(fixtureRoot, "instance_source.tscn");
  const originalInstanceSource = await readFile(instanceSourcePath, "utf8");
  const staleInstantiatePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Reject a stale instanced scene source.",
      operation: {
        kind: "scene.instantiate_scene",
        parentPath: ".",
        scenePath: "res://instance_source.tscn",
        nodeName: "StaleInstance",
      },
    },
  }));
  await writeFile(instanceSourcePath, originalInstanceSource + "\n; external source edit\n", "utf8");
  await expectToolError("confirm_scene_change", {
    projectRoot: fixtureRoot,
    planId: staleInstantiatePlan.planId,
    expectedRevision: staleInstantiatePlan.expectedRevision,
  }, /REVISION_CONFLICT/);
  await writeFile(instanceSourcePath, originalInstanceSource, "utf8");
  const instantiatePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI scene instantiation apply and rollback smoke test.",
      operation: {
        kind: "scene.instantiate_scene",
        parentPath: ".",
        scenePath: "res://instance_source.tscn",
        nodeName: "InstanceCopy",
      },
    },
  }));
  assert.ok(instantiatePlan.expectedFileRevision);
  assert.deepEqual(instantiatePlan.diff[0], {
    kind: "scene.instantiate_scene",
    target: "res://main.tscn:InstanceCopy",
    summary: "Instantiate res://instance_source.tscn under . as InstanceCopy in res://main.tscn",
    parentPath: ".",
    scenePath: "res://instance_source.tscn",
    instancePath: "InstanceCopy",
    nodeName: "InstanceCopy",
  });
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: instantiatePlan.planId, expectedRevision: instantiatePlan.expectedRevision },
  }));
  const instantiateApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: instantiatePlan.planId },
  }));
  assert.equal(instantiateApply.status, "applied");
  assert.equal(instantiateApply.undoLabel, "Godot Safe Change: Instantiate scene");
  const afterInstantiateContext = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(afterInstantiateContext, "InstanceCopy")?.type, "Node2D");
  assert.equal(sceneNode(afterInstantiateContext, "InstanceCopy/Badge")?.properties.text, "Instanced fixture");
  const instantiateRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: instantiatePlan.planId },
  }));
  assert.equal(instantiateRollback.status, "rolled_back");
  assert.equal(instantiateRollback.undoLabel, "Godot Safe Change: Instantiate scene");
  const afterInstantiateRollback = await readEditorContext(fixtureRoot);
  assert.deepEqual(afterInstantiateRollback.currentScene.nodes, beforeInstantiateContext.currentScene.nodes);
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: instantiatePlan.planId,
  }, /PLAN_NOT_APPLIED|PLAN_ALREADY_ROLLED_BACK/);
  stage("scene instantiation apply and rollback complete");

  await roundTripSceneProperty(fixtureRoot, ".", "visible", false);
  await roundTripSceneProperty(fixtureRoot, ".", "position", { x: 12, y: 8 });
  await roundTripSceneProperty(fixtureRoot, ".", "rotation_degrees", 22.5);
  await roundTripSceneProperty(fixtureRoot, ".", "scale", { x: 1.25, y: 0.8 });
  await roundTripSceneProperty(fixtureRoot, "Canvas", "size", { x: 400, y: 220 });
  await roundTripSceneProperty(fixtureRoot, "Canvas/Title", "text", "Updated fixture title");
  await roundTripSceneProperty(fixtureRoot, "Canvas/ColorPanel", "color", { r: 0.8, g: 0.1, b: 0.3, a: 0.75 });
  stage("property round trips complete");

  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject an incomplete property value.",
    operation: { kind: "scene.set_property", nodePath: "Canvas", property: "size", value: { x: 10 } },
  });
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject an out-of-range property value.",
    operation: { kind: "scene.set_property", nodePath: "Canvas", property: "size", value: { x: 1000001, y: 10 } },
  });
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject an unsafe scene node path.",
    operation: { kind: "scene.set_property", nodePath: "../Canvas", property: "size", value: { x: 10, y: 10 } },
  });

  const resourceFile = path.join(fixtureRoot, "resources/theme.tres");
  const originalResource = await readFile(resourceFile, "utf8");
  const resourcePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI resource reference apply and rollback smoke test.",
      operation: {
        kind: "resource.replace_reference",
        resourcePath: "res://resources/theme.tres",
        from: "res://resources/old_theme.tres",
        to: "res://resources/new_theme.tres",
      },
    },
  }));
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: resourcePlan.planId, expectedRevision: resourcePlan.expectedRevision },
  }));
  const resourceApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: resourcePlan.planId },
  }));
  assert.equal(resourceApply.status, "applied");
  const appliedResource = await readFile(resourceFile, "utf8");
  assert.notEqual(appliedResource, originalResource);
  await writeFile(resourceFile, appliedResource + "\n; user edit after apply\n", "utf8");
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: resourcePlan.planId,
  }, /REVISION_CONFLICT/);
  assert.match(await readFile(resourceFile, "utf8"), /user edit after apply/);
  await writeFile(resourceFile, appliedResource, "utf8");
  const resourceRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: resourcePlan.planId },
  }));
  assert.equal(resourceRollback.status, "rolled_back");
  assert.equal(await readFile(resourceFile, "utf8"), originalResource);
  stage("resource rollback complete");

  const projectSettingsFile = path.join(fixtureRoot, "project.godot");
  const initialProjectSettings = await readFile(projectSettingsFile, "utf8");
  const initialViewportWidth = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "display/window/size/viewport_width",
  });
  const initialViewportHeight = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "display/window/size/viewport_height",
  });
  assert.equal(initialViewportWidth.status, 200, JSON.stringify(initialViewportWidth.body));
  assert.equal(initialViewportHeight.status, 200, JSON.stringify(initialViewportHeight.body));
  assert.equal(initialViewportWidth.body.ok, true);
  assert.equal(initialViewportHeight.body.ok, true);
  assert.deepEqual(initialViewportWidth.body.snapshot, {
    settingKey: "display/window/size/viewport_width",
    exists: true,
    value: 640,
    revision: initialViewportWidth.body.snapshot.revision,
  });
  assert.deepEqual(initialViewportHeight.body.snapshot, {
    settingKey: "display/window/size/viewport_height",
    exists: true,
    value: 360,
    revision: initialViewportHeight.body.snapshot.revision,
  });
  assert.equal(initialViewportWidth.body.snapshot.revision, initialViewportHeight.body.snapshot.revision);

  const viewportPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI bounded viewport project setting preview, apply and rollback smoke test.",
      operation: {
        kind: "project.setting.set",
        settingKey: "display/window/size/viewport_width",
        value: 1280,
      },
    },
  }));
  assert.equal(viewportPlan.expectedFileRevision, initialViewportWidth.body.snapshot.revision);
  assert.deepEqual(viewportPlan.diff[0], {
    kind: "project.setting.set",
    target: "project.godot:display/window/size/viewport_width",
    settingKey: "display/window/size/viewport_width",
    before: 640,
    after: 1280,
    summary: viewportPlan.diff[0].summary,
  });
  assert.equal(await readFile(projectSettingsFile, "utf8"), initialProjectSettings);
  const viewportBeforeApply = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "display/window/size/viewport_width",
  });
  assert.equal(viewportBeforeApply.body.snapshot.value, 640);

  await expectToolError("apply_scene_change", {
    projectRoot: fixtureRoot,
    planId: viewportPlan.planId,
  }, /CONFIRMATION_REQUIRED/);
  const viewportConfirmation = structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      planId: viewportPlan.planId,
      expectedRevision: viewportPlan.expectedRevision,
    },
  }));
  assert.equal(viewportConfirmation.status, "confirmed");
  const viewportApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: viewportPlan.planId },
  }));
  assert.equal(viewportApply.status, "applied");
  assert.ok(viewportApply.fileRevision);
  const appliedViewportSettings = await readFile(projectSettingsFile, "utf8");
  assert.notEqual(appliedViewportSettings, initialProjectSettings);
  assert.match(appliedViewportSettings, /viewport_width=1280/);
  const viewportAfterApply = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "display/window/size/viewport_width",
  });
  assert.equal(viewportAfterApply.body.snapshot.value, 1280);
  assert.equal(viewportAfterApply.body.snapshot.revision, viewportApply.fileRevision);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject a viewport setting no-op after readback.",
    operation: {
      kind: "project.setting.set",
      settingKey: "display/window/size/viewport_width",
      value: 1280,
    },
  }, /OPERATION_REJECTED/);

  await writeFile(projectSettingsFile, appliedViewportSettings + "\n; external edit after viewport setting apply\n", "utf8");
  const externallyEditedViewportSettings = await readFile(projectSettingsFile, "utf8");
  assert.match(externallyEditedViewportSettings, /external edit after viewport setting apply/);
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: viewportPlan.planId,
  }, /REVISION_CONFLICT/);
  const afterConflictViewport = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "display/window/size/viewport_width",
  });
  assert.equal(afterConflictViewport.body.snapshot.value, 1280);
  assert.equal(await readFile(projectSettingsFile, "utf8"), externallyEditedViewportSettings);
  await writeFile(projectSettingsFile, appliedViewportSettings, "utf8");
  const viewportRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: viewportPlan.planId },
  }));
  assert.equal(viewportRollback.status, "rolled_back");
  assert.equal(viewportRollback.undoLabel, "Godot Safe Change: Restore project setting");
  const restoredViewportSettings = await readFile(projectSettingsFile, "utf8");
  assert.equal(restoredViewportSettings, initialProjectSettings);
  const viewportAfterRollback = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "display/window/size/viewport_width",
  });
  assert.equal(viewportAfterRollback.body.snapshot.value, 640);
  assert.notEqual(viewportAfterRollback.body.snapshot.revision, viewportApply.fileRevision);
  stage("viewport project setting preview, confirmation, apply, readback and rollback complete");

  const mainSceneBefore = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "application/run/main_scene",
  });
  assert.equal(mainSceneBefore.body.snapshot.value, "res://main.tscn");
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject the existing main scene as a no-op.",
    operation: {
      kind: "project.setting.set",
      settingKey: "application/run/main_scene",
      value: "res://main.tscn",
    },
  }, /OPERATION_REJECTED/);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Reject a main scene path that does not exist in the project.",
    operation: {
      kind: "project.setting.set",
      settingKey: "application/run/main_scene",
      value: "res://missing-main-scene.tscn",
    },
  }, /PROJECT_NOT_FOUND/);
  const mainScenePlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Exercise an existing project-local main scene path.",
      operation: {
        kind: "project.setting.set",
        settingKey: "application/run/main_scene",
        value: "res://instance_source.tscn",
      },
    },
  }));
  assert.equal(mainScenePlan.expectedFileRevision, mainSceneBefore.body.snapshot.revision);
  await request("tools/call", {
    name: "confirm_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      planId: mainScenePlan.planId,
      expectedRevision: mainScenePlan.expectedRevision,
    },
  });
  const mainSceneApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: mainScenePlan.planId },
  }));
  assert.equal(mainSceneApply.status, "applied");
  const mainSceneAfterApply = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "application/run/main_scene",
  });
  assert.equal(mainSceneAfterApply.body.snapshot.value, "res://instance_source.tscn");
  assert.match(await readFile(projectSettingsFile, "utf8"), /run\/main_scene=\"res:\/\/instance_source\.tscn\"/);
  const mainSceneRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: mainScenePlan.planId },
  }));
  assert.equal(mainSceneRollback.status, "rolled_back");
  const mainSceneAfterRollback = await bridgeRequest("/v1/project-settings/read", {
    projectRoot: context.projectRoot,
    settingKey: "application/run/main_scene",
  });
  assert.equal(mainSceneAfterRollback.body.snapshot.value, "res://main.tscn");
  assert.equal(await readFile(projectSettingsFile, "utf8"), initialProjectSettings);
  stage("main scene project setting validation and rollback complete");

  const inputPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI input action apply and rollback smoke test.",
      operation: { kind: "project.input_action.add_key", actionName: "jump", physicalKeycode: 32, deadzone: 0.2 },
    },
  }));
  assert.ok(inputPlan.expectedFileRevision);
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: inputPlan.planId, expectedRevision: inputPlan.expectedRevision },
  }));
  const inputApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: inputPlan.planId },
  }));
  assert.equal(inputApply.status, "applied");
  assert.ok(inputApply.fileRevision);
  const changedProjectSettings = await readFile(projectSettingsFile, "utf8");
  assert.match(changedProjectSettings, /\[input\][\s\S]*\njump=/);
  const inputRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: inputPlan.planId },
  }));
  assert.equal(inputRollback.status, "rolled_back");
  const restoredProjectSettings = await readFile(projectSettingsFile, "utf8");
  assert.doesNotMatch(restoredProjectSettings, /\njump=\{/);
  stage("input action rollback complete");

  const removalBefore = await bridgeRequest("/v1/input-actions/read", {
    projectRoot: context.projectRoot,
    actionName: "remove_binding",
  });
  assert.equal(removalBefore.body.ok, true, JSON.stringify(removalBefore.body));
  assert.equal(removalBefore.body.snapshot.exists, true);
  assert.deepEqual(removalBefore.body.snapshot.events.map((event) => event.physicalKeycode), [74]);
  const removeKeyPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI input action remove and rollback smoke test.",
      operation: { kind: "project.input_action.remove_key", actionName: "remove_binding", physicalKeycode: 74 },
    },
  }));
  assert.ok(removeKeyPlan.expectedFileRevision);
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: removeKeyPlan.planId, expectedRevision: removeKeyPlan.expectedRevision },
  }));
  const removeKeyApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: removeKeyPlan.planId },
  }));
  assert.equal(removeKeyApply.status, "applied");
  const removalAfter = await bridgeRequest("/v1/input-actions/read", {
    projectRoot: context.projectRoot,
    actionName: "remove_binding",
  });
  assert.equal(removalAfter.body.snapshot.exists, true);
  assert.deepEqual(removalAfter.body.snapshot.events, []);
  assert.equal(removalAfter.body.snapshot.deadzone, 0.35);
  const removeKeyRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: removeKeyPlan.planId },
  }));
  assert.equal(removeKeyRollback.status, "rolled_back");
  const removalRestored = await bridgeRequest("/v1/input-actions/read", {
    projectRoot: context.projectRoot,
    actionName: "remove_binding",
  });
  assert.deepEqual(removalRestored.body.snapshot.events.map((event) => event.physicalKeycode), [74]);
  assert.equal(removalRestored.body.snapshot.deadzone, 0.35);
  stage("input action removal rollback complete");

  const replaceKeyPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI input action replacement and rollback smoke test.",
      operation: {
        kind: "project.input_action.replace_key",
        actionName: "remove_binding",
        fromPhysicalKeycode: 74,
        toPhysicalKeycode: 75,
      },
    },
  }));
  assert.ok(replaceKeyPlan.expectedFileRevision);
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: replaceKeyPlan.planId, expectedRevision: replaceKeyPlan.expectedRevision },
  }));
  const replaceKeyApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: replaceKeyPlan.planId },
  }));
  assert.equal(replaceKeyApply.status, "applied");
  const replacementAfter = await bridgeRequest("/v1/input-actions/read", {
    projectRoot: context.projectRoot,
    actionName: "remove_binding",
  });
  assert.equal(replacementAfter.body.snapshot.exists, true);
  assert.deepEqual(replacementAfter.body.snapshot.events.map((event) => event.physicalKeycode), [75]);
  assert.equal(replacementAfter.body.snapshot.deadzone, 0.35);
  assert.match(await readFile(path.join(fixtureRoot, "project.godot"), "utf8"), /shift_pressed[" ]*[:=][ ]*true/);
  const appliedProjectSettings = await readFile(path.join(fixtureRoot, "project.godot"), "utf8");
  await writeFile(path.join(fixtureRoot, "project.godot"), appliedProjectSettings + "\n; external edit after input action apply\n", "utf8");
  await expectToolError("rollback_scene_change", { projectRoot: fixtureRoot, planId: replaceKeyPlan.planId }, /REVISION_CONFLICT/);
  assert.match(await readFile(path.join(fixtureRoot, "project.godot"), "utf8"), /external edit after input action apply/);
  await writeFile(path.join(fixtureRoot, "project.godot"), appliedProjectSettings, "utf8");
  const replaceKeyRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: replaceKeyPlan.planId },
  }));
  assert.equal(replaceKeyRollback.status, "rolled_back");
  const replacementRestored = await bridgeRequest("/v1/input-actions/read", {
    projectRoot: context.projectRoot,
    actionName: "remove_binding",
  });
  assert.deepEqual(replacementRestored.body.snapshot.events.map((event) => event.physicalKeycode), [74]);
  assert.equal(replacementRestored.body.snapshot.deadzone, 0.35);
  assert.match(await readFile(path.join(fixtureRoot, "project.godot"), "utf8"), /shift_pressed[" ]*[:=][ ]*true/);
  stage("input action replacement rollback complete");

  const attachBefore = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(attachBefore, "Scriptless")?.properties.scriptPath, null);
  const attachPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI attach script apply and rollback smoke test.",
      operation: { kind: "scene.attach_script", nodePath: "Scriptless", scriptPath: "res://diagnostic_scene.gd" },
    },
  }));
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: attachPlan.planId, expectedRevision: attachPlan.expectedRevision },
  }));
  const attachApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: attachPlan.planId },
  }));
  assert.equal(attachApply.status, "applied");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), "Scriptless")?.properties.scriptPath, "res://diagnostic_scene.gd");
  const attachRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: attachPlan.planId },
  }));
  assert.equal(attachRollback.status, "rolled_back");
  assert.equal(attachRollback.undoLabel, "Godot Safe Change: Attach script");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), "Scriptless")?.properties.scriptPath, null);
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: attachPlan.planId,
  }, /PLAN_NOT_APPLIED|PLAN_ALREADY_ROLLED_BACK/);
  stage("script attach rollback complete");

  const detachBefore = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(detachBefore, ".")?.properties.scriptPath, "res://diagnostic_scene.gd");
  const detachPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI detach script apply and rollback smoke test.",
      operation: { kind: "scene.detach_script", nodePath: "." },
    },
  }));
  assert.deepEqual(detachPlan.diff[0], {
    kind: "scene.detach_script",
    target: "res://main.tscn:.:script",
    summary: "Detach res://diagnostic_scene.gd from . in res://main.tscn",
    nodePath: ".",
    scriptPath: "res://diagnostic_scene.gd",
  });
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: detachPlan.planId, expectedRevision: detachPlan.expectedRevision },
  }));
  const detachApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: detachPlan.planId },
  }));
  assert.equal(detachApply.status, "applied");
  assert.equal(detachApply.undoLabel, "Godot Safe Change: Detach script");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), ".")?.properties.scriptPath, null);
  const detachRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: detachPlan.planId },
  }));
  assert.equal(detachRollback.status, "rolled_back");
  assert.equal(detachRollback.undoLabel, "Godot Safe Change: Detach script");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), ".")?.properties.scriptPath, "res://diagnostic_scene.gd");
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: detachPlan.planId,
  }, /PLAN_NOT_APPLIED|PLAN_ALREADY_ROLLED_BACK/);
  stage("script detach rollback complete");

  const scriptPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI script apply and rollback smoke test.",
      operation: { kind: "script.replace_range", scriptPath: "res://diagnostic_scene.gd", startLine: 2, endLine: 2, replacement: "# ci-smoke\n" },
    },
  }));
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: scriptPlan.planId, expectedRevision: scriptPlan.expectedRevision },
  }));
  const scriptApply = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: scriptPlan.planId },
  }));
  assert.notEqual(await readFile(scriptPath, "utf8"), originalScript);
  assert.ok(scriptApply.fileRevision);
  const scriptRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: scriptPlan.planId },
  }));
  assert.equal(scriptRollback.status, "rolled_back");
  assert.equal(await readFile(scriptPath, "utf8"), originalScript);
  stage("script rollback complete");

  stage("exercise applied plan stack and accept");
  const stackBaseContext = await readEditorContext(fixtureRoot);
  const stackCreate = await previewConfirmApply(fixtureRoot, "Stack: create a node.", {
    kind: "scene.create_node", parentPath: ".", nodeName: "CiStacked", nodeType: "Node2D",
  });
  const stackMove = await previewConfirmApply(fixtureRoot, "Stack: move the node created by the previous plan.", {
    kind: "scene.set_property", nodePath: "CiStacked", property: "position", value: { x: 32, y: 16 },
  });
  const stackScript = await previewConfirmApply(fixtureRoot, "Stack: edit a script on top of scene changes.", {
    kind: "script.replace_range", scriptPath: "res://diagnostic_scene.gd", startLine: 2, endLine: 2, replacement: "# ci-stack\n",
  });
  const stackedContext = await readEditorContext(fixtureRoot);
  assertValueClose(sceneNode(stackedContext, "CiStacked")?.properties.position, { x: 32, y: 16 }, "CiStacked.position");
  assert.match(await readFile(scriptPath, "utf8"), /# ci-stack/);
  const stackListing = structured(await request("tools/call", {
    name: "list_applied_plans",
    arguments: { projectRoot: fixtureRoot },
  }));
  assert.equal(stackListing.editorConnection, "connected");
  assert.equal(stackListing.latestPlanId, stackScript.plan.planId);
  assert.deepEqual(
    stackListing.plans.slice(-3).map((plan) => [plan.planId, plan.rollbackAvailable, plan.blockedReason]),
    [
      [stackCreate.plan.planId, false, "not_latest"],
      [stackMove.plan.planId, false, "not_latest"],
      [stackScript.plan.planId, true, null],
    ],
  );
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: stackCreate.plan.planId,
  }, /OPERATION_REJECTED[\s\S]*latestAppliedPlanId/);
  const outOfOrderDirectRollback = await bridgeRequest("/v1/changes/rollback", {
    projectRoot: stackedContext.projectRoot,
    planId: stackCreate.plan.planId,
    expectedRevision: stackCreate.applied.revision,
  });
  assert.equal(outOfOrderDirectRollback.body.error.code, "PLAN_NOT_APPLIED");
  assert.equal((await readEditorContext(fixtureRoot)).revision, stackedContext.revision);
  await rollbackPlan(fixtureRoot, stackScript.plan.planId);
  assert.equal(await readFile(scriptPath, "utf8"), originalScript);
  await rollbackPlan(fixtureRoot, stackMove.plan.planId);
  assertValueClose(
    sceneNode(await readEditorContext(fixtureRoot), "CiStacked")?.properties.position,
    { x: 0, y: 0 },
    "CiStacked.position restored",
  );
  await rollbackPlan(fixtureRoot, stackCreate.plan.planId);
  const unstackedContext = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(unstackedContext, "CiStacked"), undefined);
  assert.equal(unstackedContext.revision, stackBaseContext.revision);
  stage("applied plan stack last-in first-out rollback complete");

  const acceptCreate = await previewConfirmApply(fixtureRoot, "Accept: create a node to keep.", {
    kind: "scene.create_node", parentPath: ".", nodeName: "CiAccepted", nodeType: "Node2D",
  });
  const acceptMove = await previewConfirmApply(fixtureRoot, "Accept: move it in a newer plan.", {
    kind: "scene.set_property", nodePath: "CiAccepted", property: "position", value: { x: 8, y: 4 },
  });
  const acceptReport = structured(await request("tools/call", {
    name: "accept_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: acceptCreate.plan.planId },
  }));
  assert.equal(acceptReport.status, "accepted");
  assert.deepEqual(acceptReport.acceptedPlanIds, [acceptCreate.plan.planId]);
  assert.deepEqual(acceptReport.remainingAppliedPlanIds, [acceptMove.plan.planId]);
  assert.deepEqual(acceptReport.editorReleasedPlanIds, [acceptCreate.plan.planId]);
  await rollbackPlan(fixtureRoot, acceptMove.plan.planId);
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: acceptCreate.plan.planId,
  }, /OPERATION_REJECTED[\s\S]*accepted/);
  const acceptedContext = await readEditorContext(fixtureRoot);
  assert.ok(sceneNode(acceptedContext, "CiAccepted"), "the accepted node stays in the scene");
  const directAcceptedRollback = await bridgeRequest("/v1/changes/rollback", {
    projectRoot: acceptedContext.projectRoot,
    planId: acceptCreate.plan.planId,
    expectedRevision: acceptedContext.revision,
  });
  assert.equal(directAcceptedRollback.body.error.code, "PLAN_NOT_APPLIED");
  assert.ok(sceneNode(await readEditorContext(fixtureRoot), "CiAccepted"));

  const acceptCleanup = await previewConfirmApply(fixtureRoot, "Accept: remove the kept node again.", {
    kind: "scene.delete_node", nodePath: "CiAccepted",
  });
  const cleanupAccept = structured(await request("tools/call", {
    name: "accept_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: acceptCleanup.plan.planId },
  }));
  assert.deepEqual(cleanupAccept.remainingAppliedPlanIds, []);
  assert.equal((await readEditorContext(fixtureRoot)).revision, stackBaseContext.revision);
  stage("applied plan stack accept complete");

  stage("exercise scene save");
  const mainScenePath = path.join(fixtureRoot, "main.tscn");
  const originalMainScene = await readFile(mainScenePath);
  const saveBaseContext = await readEditorContext(fixtureRoot);
  await expectToolError("preview_scene_change", {
    projectRoot: fixtureRoot,
    reason: "Save a scene that is not open.",
    operation: { kind: "scene.save", scenePath: "res://instance_source.tscn" },
  }, /VALIDATION_FAILED[\s\S]*currently open/);
  const savedMarker = await previewConfirmApply(fixtureRoot, "Save: create a node to persist.", {
    kind: "scene.create_node", parentPath: ".", nodeName: "CiSavedMarker", nodeType: "Node2D",
  });
  assert.doesNotMatch(originalMainScene.toString("utf8"), /CiSavedMarker/);
  assert.doesNotMatch(await readFile(mainScenePath, "utf8"), /CiSavedMarker/, "apply alone does not write the scene file");
  const scenePlanBeforeSave = await readEditorContext(fixtureRoot);
  const sceneSave = await previewConfirmApply(fixtureRoot, "Save: persist the confirmed scene edits.", {
    kind: "scene.save", scenePath: "res://main.tscn",
  });
  assert.equal(sceneSave.plan.diff[0].kind, "scene.save");
  assert.equal(sceneSave.applied.revision, scenePlanBeforeSave.revision, "saving does not change the in-memory scene");
  const savedMainScene = await readFile(mainScenePath, "utf8");
  assert.match(savedMainScene, /\[node name="CiSavedMarker" type="Node2D" parent="\."[^\]]*\]/);
  const saveListing = structured(await request("tools/call", {
    name: "list_applied_plans",
    arguments: { projectRoot: fixtureRoot },
  }));
  assert.equal(saveListing.latestPlanId, sceneSave.plan.planId);
  assert.equal(saveListing.plans.at(-1).operationKind, "scene.save");

  await writeFile(mainScenePath, savedMainScene + "\n; edited outside the editor\n", "utf8");
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: sceneSave.plan.planId,
  }, /REVISION_CONFLICT/);
  assert.match(await readFile(mainScenePath, "utf8"), /edited outside the editor/, "an external edit is never overwritten");
  await writeFile(mainScenePath, savedMainScene, "utf8");

  await rollbackPlan(fixtureRoot, sceneSave.plan.planId);
  assert.deepEqual(await readFile(mainScenePath), originalMainScene, "rolling back a save restores the original bytes");
  assert.ok(sceneNode(await readEditorContext(fixtureRoot), "CiSavedMarker"), "the in-memory edit survives rolling back the save");
  await rollbackPlan(fixtureRoot, savedMarker.plan.planId);
  assert.equal((await readEditorContext(fixtureRoot)).revision, saveBaseContext.revision);
  stage("scene save complete");

  stage("exercise multi-operation plan");
  const batchBaseContext = await readEditorContext(fixtureRoot);
  assert.equal(batchBaseContext.capabilities?.maxOperationsPerPlan, 10);
  const batchPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Batch: build a scripted, grouped node with a label in one plan.",
      operations: [
        { kind: "scene.create_node", parentPath: ".", nodeName: "CiBatch", nodeType: "Node2D" },
        { kind: "scene.set_property", nodePath: "CiBatch", property: "position", value: { x: 40, y: 20 } },
        { kind: "scene.attach_script", nodePath: "CiBatch", scriptPath: "res://diagnostic_scene.gd" },
        { kind: "scene.add_group", nodePath: "CiBatch", group: "ci_batch" },
        { kind: "scene.create_node", parentPath: "CiBatch", nodeName: "CiBatchLabel", nodeType: "Label" },
        { kind: "scene.set_property", nodePath: "CiBatch/CiBatchLabel", property: "text", value: "batched" },
      ],
    },
  }));
  assert.equal(batchPlan.diff.length, 6);
  assert.equal(batchPlan.diff[1].createdInPlan, true);
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: batchPlan.planId, expectedRevision: batchPlan.expectedRevision },
  }));
  const batchApplied = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: batchPlan.planId },
  }));
  assert.equal(batchApplied.status, "applied");
  assert.equal(batchApplied.operationCount, 6);
  const batchContext = await readEditorContext(fixtureRoot);
  assert.equal(batchContext.revision, batchApplied.revision, "a new Label's deferred minimum-size growth does not move the revision");
  const batchNode = sceneNode(batchContext, "CiBatch");
  assertValueClose(batchNode?.properties.position, { x: 40, y: 20 }, "CiBatch.position");
  assert.equal(batchNode?.properties.scriptPath, "res://diagnostic_scene.gd");
  assert.ok(batchNode?.groups?.includes("ci_batch"));
  assert.equal(sceneNode(batchContext, "CiBatch/CiBatchLabel")?.properties.text, "batched");
  const batchListing = structured(await request("tools/call", {
    name: "list_applied_plans",
    arguments: { projectRoot: fixtureRoot },
  }));
  assert.equal(batchListing.latestPlanId, batchPlan.planId);
  assert.equal(batchListing.plans.at(-1).operationCount, 6);
  await rollbackPlan(fixtureRoot, batchPlan.planId);
  const batchRolledBack = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(batchRolledBack, "CiBatch"), undefined);
  assert.equal(batchRolledBack.revision, batchBaseContext.revision, "one rollback undoes every operation of the plan");

  const failingBatch = await bridgeRequest("/v1/changes/apply", {
    projectRoot: batchBaseContext.projectRoot,
    planId: "direct-batch-failure",
    expectedRevision: batchBaseContext.revision,
    operations: [
      { kind: "scene.create_node", parentPath: ".", nodeName: "CiBatchPartial", nodeType: "Node2D" },
      { kind: "scene.set_property", nodePath: "CiBatchPartial", property: "visible", value: false },
      { kind: "scene.delete_node", nodePath: "CiBatchMissing" },
    ],
  });
  assert.equal(failingBatch.body.ok, false, JSON.stringify(failingBatch.body));
  assert.equal(failingBatch.body.error.details.operationIndex, 2);
  assert.equal(failingBatch.body.error.details.undoneOperations, 2);
  const afterFailedBatch = await readEditorContext(fixtureRoot);
  assert.equal(sceneNode(afterFailedBatch, "CiBatchPartial"), undefined, "a failed batch leaves nothing applied");
  assert.equal(afterFailedBatch.revision, batchBaseContext.revision);

  const unsafeBatch = await bridgeRequest("/v1/changes/apply", {
    projectRoot: batchBaseContext.projectRoot,
    planId: "direct-batch-unsafe",
    expectedRevision: batchBaseContext.revision,
    operations: [
      { kind: "scene.create_node", parentPath: ".", nodeName: "CiBatchUnsafe", nodeType: "Node2D" },
      { kind: "scene.save", scenePath: "res://main.tscn" },
    ],
  });
  assert.equal(unsafeBatch.body.error.code, "UNSAFE_OPERATION");
  assert.equal(unsafeBatch.body.error.details.operationIndex, 1);
  assert.equal((await readEditorContext(fixtureRoot)).revision, batchBaseContext.revision);
  stage("multi-operation plan complete");

  const taskPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "CI task apply and run integration smoke test.",
      operation: { kind: "scene.create_node", parentPath: ".", nodeName: "TaskMarker", nodeType: "Node2D" },
    },
  }));
  const task = structured(await request("tools/call", {
    name: "create_task",
    arguments: {
      projectRoot: fixtureRoot,
      title: "Godot runtime task smoke",
      steps: [
        { kind: "apply_plan", stepId: "apply-marker", planId: taskPlan.planId, expectedRevision: taskPlan.expectedRevision },
        { kind: "run_scene", stepId: "run-current", scenePath: "res://main.tscn", timeoutMs: 30000 },
        { kind: "verify_scene_state", stepId: "verify-marker", nodePath: "TaskMarker", expectedProperties: [{ property: "visible", expected: true }] },
        {
          kind: "verify_resource_state",
          stepId: "verify-resource",
          resourcePath: "res://instance_source.tscn",
          contains: ["[gd_scene", "InstanceSource"],
          matchCounts: [{ text: "[node", expectedCount: 2 }],
        },
        {
          kind: "verify_script_state",
          stepId: "verify-script",
          scriptPath: "res://diagnostic_scene.gd",
          contains: ["extends Node2D", "func _ready"],
          matchCounts: [{ text: "func _ready", expectedCount: 1 }],
        },
        { kind: "verify_diagnostics", stepId: "verify-diagnostics", runStepId: "run-current", maxErrors: 0, maxWarnings: 100 },
      ],
    },
  }));
  assert.equal(task.status, "active");
  const leasedTask = structured(await request("tools/call", {
    name: "acquire_task_lease",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId, ttlMs: 10000 },
  }));
  assert.ok(leasedTask.lease?.leaseId);
  assert.ok(leasedTask.lease?.expiresAt);
  const afterTaskApply = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId },
  }));
  assert.equal(afterTaskApply.status, "active");
  assert.equal(afterTaskApply.steps[0]?.status, "succeeded");
  const applyStepOperationId = afterTaskApply.steps[0]?.operationId;
  assert.match(applyStepOperationId ?? "", /^taskop_[A-Za-z0-9]+$/);
  assert.equal(afterTaskApply.lease?.leaseId, leasedTask.lease.leaseId);
  const taskStepTimeline = structured(await request("tools/call", {
    name: "task_timeline",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId, stepId: "apply-marker", operationId: applyStepOperationId },
  }));
  assert.deepEqual(taskStepTimeline.events.map((event) => event.status), ["running", "succeeded"]);
  const afterTaskRun = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId },
  }));
  assert.equal(afterTaskRun.status, "active");
  assert.equal(afterTaskRun.steps[1]?.status, "succeeded");
  assert.equal(afterTaskRun.steps[1]?.result?.status, "stopped");
  const afterTaskVerification = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId },
  }));
  assert.equal(afterTaskVerification.status, "active");
  assert.equal(afterTaskVerification.steps[2]?.status, "succeeded");
  assert.equal(afterTaskVerification.steps[2]?.result?.passed, true);
  assert.equal(afterTaskVerification.steps[2]?.result?.properties[0]?.actual, true);
  const verifyStepOperationId = afterTaskVerification.steps[2]?.operationId;
  const verifyStepTimeline = structured(await request("tools/call", {
    name: "task_timeline",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId, stepId: "verify-marker", operationId: verifyStepOperationId },
  }));
  assert.deepEqual(verifyStepTimeline.events.map((event) => event.status), ["running", "succeeded"]);
  const afterResourceVerification = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId },
  }));
  assert.equal(afterResourceVerification.status, "active");
  assert.equal(afterResourceVerification.steps[3]?.status, "succeeded");
  assert.equal(afterResourceVerification.steps[3]?.result?.passed, true);
  assert.equal(afterResourceVerification.steps[3]?.result?.resourcePath, "res://instance_source.tscn");
  const resourceStepOperationId = afterResourceVerification.steps[3]?.operationId;
  const resourceStepTimeline = structured(await request("tools/call", {
    name: "task_timeline",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId, stepId: "verify-resource", operationId: resourceStepOperationId },
  }));
  assert.deepEqual(resourceStepTimeline.events.map((event) => event.status), ["running", "succeeded"]);
  const afterDiagnosticsVerification = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId },
  }));
  assert.equal(afterDiagnosticsVerification.status, "active");
  assert.equal(afterDiagnosticsVerification.steps[4]?.status, "succeeded");
  assert.equal(afterDiagnosticsVerification.steps[4]?.result?.passed, true);
  assert.equal(afterDiagnosticsVerification.steps[4]?.result?.scriptPath, "res://diagnostic_scene.gd");
  const scriptStepOperationId = afterDiagnosticsVerification.steps[4]?.operationId;
  const scriptStepTimeline = structured(await request("tools/call", {
    name: "task_timeline",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId, stepId: "verify-script", operationId: scriptStepOperationId },
  }));
  assert.deepEqual(scriptStepTimeline.events.map((event) => event.status), ["running", "succeeded"]);
  const afterDiagnosticsComplete = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId },
  }));
  assert.equal(afterDiagnosticsComplete.status, "completed");
  assert.equal(afterDiagnosticsComplete.steps[5]?.status, "succeeded");
  assert.equal(afterDiagnosticsComplete.steps[5]?.result?.passed, true);
  assert.equal(afterDiagnosticsComplete.steps[5]?.result?.status, "stopped");
  assert.equal(afterDiagnosticsComplete.steps[5]?.result?.errorCount, 0);
  assert.ok(afterDiagnosticsComplete.steps[5]?.result?.warningCount <= 100);
  const diagnosticsStepOperationId = afterDiagnosticsComplete.steps[5]?.operationId;
  const diagnosticsStepTimeline = structured(await request("tools/call", {
    name: "task_timeline",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId, stepId: "verify-diagnostics", operationId: diagnosticsStepOperationId },
  }));
  assert.deepEqual(diagnosticsStepTimeline.events.map((event) => event.status), ["running", "succeeded"]);
  const completedTask = structured(await request("tools/call", {
    name: "task_status",
    arguments: { projectRoot: fixtureRoot, taskId: task.taskId },
  }));
  assert.equal(completedTask.status, "completed");
  assert.equal(completedTask.lease, null);
  assert.ok(completedTask.timeline.some((event) => event.status === "lease_acquired"));
  assert.ok(completedTask.timeline.some((event) => event.status === "lease_released"));
  assert.ok(sceneNode(await readEditorContext(fixtureRoot), "TaskMarker"));
  stage("task lease, apply, run, scene/resource verify, diagnostics verify and timeline complete");
  const taskPlanRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: taskPlan.planId },
  }));
  assert.equal(taskPlanRollback.status, "rolled_back");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), "TaskMarker"), undefined);

  stage("real bridge multi-process lease recovery");
  const crossProcessTask = structured(await requestAt(secondaryEndpoint, "tools/call", {
    name: "create_task",
    arguments: {
      projectRoot: fixtureRoot,
      title: "Real bridge multi-process lease smoke",
      steps: [{ kind: "run_scene", stepId: "cross-process-run", scenePath: "res://main.tscn", timeoutMs: 30000 }],
    },
  }));
  const secondaryLease = structured(await requestAt(secondaryEndpoint, "tools/call", {
    name: "acquire_task_lease",
    arguments: { projectRoot: fixtureRoot, taskId: crossProcessTask.taskId, ttlMs: 5000 },
  }));
  assert.ok(secondaryLease.lease?.leaseId);
  assert.ok(secondaryLease.lease?.ownerId);
  const blockedApplyPlan = structured(await request("tools/call", {
    name: "preview_scene_change",
    arguments: {
      projectRoot: fixtureRoot,
      reason: "Verify a second MCP process cannot write through another process lease.",
      operation: { kind: "scene.create_node", parentPath: ".", nodeName: "BlockedByLease", nodeType: "Node2D" },
    },
  }));
  await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: blockedApplyPlan.planId, expectedRevision: blockedApplyPlan.expectedRevision },
  });
  await expectToolErrorAt(
    endpoint,
    "apply_scene_change",
    { projectRoot: fixtureRoot, planId: blockedApplyPlan.planId },
    /PROJECT_BUSY/,
  );
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), "BlockedByLease"), undefined);
  const secondaryExpiresAt = Date.parse(secondaryLease.lease.expiresAt);
  assert.ok(Number.isFinite(secondaryExpiresAt));
  assert.ok(secondaryExpiresAt > Date.now());
  assert.ok(secondaryExpiresAt - Date.now() > 1000);
  await expectToolErrorAt(
    endpoint,
    "acquire_task_lease",
    { projectRoot: fixtureRoot, taskId: crossProcessTask.taskId, ttlMs: 5000 },
    /PROJECT_BUSY/,
  );
  const busyStatus = structured(await request("tools/call", {
    name: "task_status",
    arguments: { projectRoot: fixtureRoot, taskId: crossProcessTask.taskId },
  }));
  assert.equal(busyStatus.lease?.leaseId, secondaryLease.lease.leaseId);
  assert.equal(busyStatus.lease?.ownerId, secondaryLease.lease.ownerId);
  assert.equal(busyStatus.recoverable, false);
  assert.equal(Date.parse(busyStatus.lease.expiresAt), secondaryExpiresAt);
  assert.ok(Date.now() < secondaryExpiresAt);
  signalProcess(secondaryMcpProcess, "SIGKILL");
  await waitForExit(secondaryMcpProcess);
  await waitFor(Math.max(0, secondaryExpiresAt - Date.now() + 150));
  assert.ok(Date.now() > secondaryExpiresAt);

  const reclaimedCrossProcessTask = structured(await request("tools/call", {
    name: "acquire_task_lease",
    arguments: { projectRoot: fixtureRoot, taskId: crossProcessTask.taskId, ttlMs: 2000 },
  }));
  assert.equal(reclaimedCrossProcessTask.recoverable, false);
  assert.ok(reclaimedCrossProcessTask.lease?.expiresAt);
  assert.ok(Date.parse(reclaimedCrossProcessTask.lease.expiresAt) > Date.now());
  const reclaimedEvent = reclaimedCrossProcessTask.timeline.find((event) => event.status === "lease_reclaimed");
  assert.ok(reclaimedEvent);
  assert.equal(reclaimedEvent.result?.reason, "lease_expired");
  assert.equal(reclaimedEvent.result?.previousOwnerId, secondaryLease.lease.ownerId);
  assert.notEqual(reclaimedEvent.result?.ownerId, secondaryLease.lease.ownerId);
  const recoveredCrossProcessTask = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: crossProcessTask.taskId },
  }));
  assert.equal(recoveredCrossProcessTask.status, "completed");
  assert.equal(recoveredCrossProcessTask.steps[0]?.status, "succeeded");
  const recoveredOperationId = recoveredCrossProcessTask.steps[0]?.operationId;
  assert.match(recoveredOperationId ?? "", /^taskop_[A-Za-z0-9]+$/);
  const recoveredTimeline = structured(await request("tools/call", {
    name: "task_timeline",
    arguments: { projectRoot: fixtureRoot, taskId: crossProcessTask.taskId, stepId: "cross-process-run", operationId: recoveredOperationId },
  }));
  assert.deepEqual(recoveredTimeline.events.map((event) => event.status), ["running", "succeeded"]);
  assert.equal(recoveredTimeline.events[1]?.operationId, recoveredOperationId);
  const appliedAfterTakeover = structured(await request("tools/call", {
    name: "apply_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: blockedApplyPlan.planId },
  }));
  assert.equal(appliedAfterTakeover.status, "applied");
  assert.ok(sceneNode(await readEditorContext(fixtureRoot), "BlockedByLease"));
  const rolledBackAfterTakeover = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: blockedApplyPlan.planId },
  }));
  assert.equal(rolledBackAfterTakeover.status, "rolled_back");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), "BlockedByLease"), undefined);
  stage("real bridge multi-process lease recovery complete");

  const missingNodeTask = structured(await request("tools/call", {
    name: "create_task",
    arguments: {
      projectRoot: fixtureRoot,
      title: "Godot task verification failure smoke",
      steps: [{ kind: "verify_scene_state", stepId: "verify-missing", nodePath: "MissingTaskNode" }],
    },
  }));
  const failedVerificationTask = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: missingNodeTask.taskId },
  }));
  assert.equal(failedVerificationTask.status, "failed");
  const failedVerificationStep = failedVerificationTask.steps[0];
  assert.equal(failedVerificationStep?.error?.code, "TASK_VERIFICATION_FAILED");
  assert.equal(failedVerificationStep?.error?.details?.nodePath, "MissingTaskNode");
  assert.equal(failedVerificationStep?.error?.details?.actualExists, false);
  const failedVerificationTimeline = structured(await request("tools/call", {
    name: "task_timeline",
    arguments: {
      projectRoot: fixtureRoot,
      taskId: missingNodeTask.taskId,
      stepId: "verify-missing",
      operationId: failedVerificationStep?.operationId,
    },
  }));
  assert.deepEqual(failedVerificationTimeline.events.map((event) => event.status), ["running", "failed"]);
  assert.deepEqual(failedVerificationTimeline.events[1]?.error?.details, failedVerificationStep?.error?.details);
  stage("task verification failure evidence complete");

  const repairTask = structured(await request("tools/call", {
    name: "create_task",
    arguments: {
      projectRoot: fixtureRoot,
      title: "Preview, approve and verify a diagnostic repair",
      steps: [
        { kind: "run_scene", stepId: "run-before-repair", scenePath: "res://main.tscn", timeoutMs: 30000 },
        {
          kind: "preview_diagnostic_repair",
          stepId: "preview-repair",
          runStepId: "run-before-repair",
          diagnosticKind: "warning",
          diagnosticIndex: 0,
          repairHint: {
            kind: "scene.create_node",
            parentPath: ".",
            nodeName: "TaskRepairMarker",
            nodeType: "Node2D",
            reason: "Add the explicitly approved task repair marker.",
          },
        },
        { kind: "apply_diagnostic_repair", stepId: "apply-repair", previewStepId: "preview-repair", rerunDiagnostics: { maxErrors: 0, maxWarnings: 100 } },
        { kind: "run_scene", stepId: "run-after-repair", scenePath: "res://main.tscn", timeoutMs: 30000 },
        { kind: "verify_diagnostics", stepId: "verify-after-repair", runStepId: "run-after-repair", maxErrors: 0, maxWarnings: 100 },
      ],
    },
  }));
  const afterRepairSourceRun = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: repairTask.taskId },
  }));
  assert.equal(afterRepairSourceRun.status, "active");
  const repairPreviewTask = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: repairTask.taskId },
  }));
  assert.equal(repairPreviewTask.status, "paused");
  assert.equal(repairPreviewTask.nextStepId, "apply-repair");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), "TaskRepairMarker"), undefined);
  const repairPreviewResult = repairPreviewTask.steps[1]?.result;
  assert.ok(repairPreviewResult.plan.planId);
  assert.equal(repairPreviewResult.runStepId, "run-before-repair");
  assert.equal(repairPreviewResult.diagnostic.message.length > 0, true);
  assert.equal(repairPreviewResult.repairHint.nodeName, "TaskRepairMarker");
  const repairPlan = repairPreviewResult.plan;
  structured(await request("tools/call", {
    name: "confirm_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: repairPlan.planId, expectedRevision: repairPlan.expectedRevision },
  }));
  const resumedRepairTask = structured(await request("tools/call", {
    name: "resume_task",
    arguments: { projectRoot: fixtureRoot, taskId: repairTask.taskId },
  }));
  assert.equal(resumedRepairTask.status, "active");
  const appliedRepairTask = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: repairTask.taskId },
  }));
  assert.equal(appliedRepairTask.steps[2]?.status, "succeeded");
  assert.equal(appliedRepairTask.steps[2]?.result?.planId, repairPlan.planId);
  assert.equal(appliedRepairTask.steps[2]?.result?.alreadyApplied, false);
  assert.equal(appliedRepairTask.steps[2]?.result?.rerun?.passed, true);
  assert.equal(typeof appliedRepairTask.steps[2]?.result?.rerun?.rerunRunId, "string");
  assert.ok(sceneNode(await readEditorContext(fixtureRoot), "TaskRepairMarker"));
  const rerunRepairTask = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: repairTask.taskId },
  }));
  assert.equal(rerunRepairTask.steps[3]?.status, "succeeded");
  const verifiedRepairTask = structured(await request("tools/call", {
    name: "advance_task",
    arguments: { projectRoot: fixtureRoot, taskId: repairTask.taskId },
  }));
  assert.equal(verifiedRepairTask.status, "completed");
  assert.equal(verifiedRepairTask.steps[4]?.result?.passed, true);
  const repairPreviewTimeline = structured(await request("tools/call", {
    name: "task_timeline",
    arguments: { projectRoot: fixtureRoot, taskId: repairTask.taskId, stepId: "preview-repair" },
  }));
  assert.ok(repairPreviewTimeline.events.some((event) => event.status === "paused"));
  const repairRollback = structured(await request("tools/call", {
    name: "rollback_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: repairPlan.planId },
  }));
  assert.equal(repairRollback.status, "rolled_back");
  assert.equal(sceneNode(await readEditorContext(fixtureRoot), "TaskRepairMarker"), undefined);
  stage("task diagnostic repair preview, confirmation, apply and verification complete");

  const diagnostics = structured(await request("tools/call", {
    name: "run_scene",
    arguments: { projectRoot: fixtureRoot, scenePath: "res://main.tscn", timeoutMs: 30000 },
  }));
  assert.equal(diagnostics.status, "stopped");
  assert.equal(diagnostics.scenePath, "res://main.tscn");
  assert.ok(diagnostics.warnings.some((warning) => warning.source === "res://diagnostic_scene.gd"));

  const history = structured(await request("tools/call", {
    name: "operation_history",
    arguments: { projectRoot: fixtureRoot, limit: 50 },
  }));
  assert.ok(history.operations.length >= 9);
  stage("operation history complete");

  stage("exercise editor restart rollback boundary");
  const fileSet = await assist("file_checkpoints",{request:{action:"create",paths:["res://playtest.tscn","res://diagnostic_scene.gd"]}});
  const savedScene = await readFile(path.join(fixtureRoot,"playtest.tscn"),"utf8");
  const restartCheckpoint = await assist("create_checkpoint", {scriptPath:"res://diagnostic_scene.gd"});
  const restartContent = await readFile(scriptPath,"utf8");
  const sessionContext = await readEditorContext(fixtureRoot);
  assert.match(sessionContext.editorSessionId ?? "", /^[0-9a-f]{32}$/);
  const sessionPlan = await previewConfirmApply(fixtureRoot, "Session: create a node, then restart the editor without saving.", {
    kind: "scene.create_node", parentPath: ".", nodeName: "CiSessionMarker", nodeType: "Node2D",
  });
  assert.equal(sessionPlan.applied.editorSessionId, sessionContext.editorSessionId);
  assert.ok(sceneNode(await readEditorContext(fixtureRoot), "CiSessionMarker"));
  await stopProcess(godotProcess);
  await writeFile(path.join(fixtureRoot,"playtest.tscn"),savedScene+"\n");
  await writeFile(scriptPath,restartContent+"\n# edit while editor is closed\n");
  godotOutputRef.value += "\n--- editor restarted by smoke ---\n";
  godotProcess = spawn(
    godotBinary,
    ["--editor", "--headless", "--path", fixtureRoot, "--scene", "res://main.tscn"],
    {
      cwd: fixtureRoot,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    },
  );
  capture(godotProcess, godotOutputRef);
  const restartedContext = await waitForEditor(fixtureRoot, godotOutputRef);
  assert.match(restartedContext.editorSessionId ?? "", /^[0-9a-f]{32}$/);
  assert.notEqual(restartedContext.editorSessionId, sessionContext.editorSessionId);
  assert.equal(sceneNode(restartedContext, "CiSessionMarker"), undefined, "the unsaved scene edit does not survive the restart");
  const restartListing = structured(await request("tools/call", {
    name: "list_applied_plans",
    arguments: { projectRoot: fixtureRoot },
  }));
  assert.equal(restartListing.currentEditorSessionId, restartedContext.editorSessionId);
  assert.equal(restartListing.latestPlanId, sessionPlan.plan.planId);
  const restartLatest = restartListing.plans.at(-1);
  assert.deepEqual(
    [restartLatest?.sessionEnded, restartLatest?.rollbackAvailable, restartLatest?.blockedReason],
    [true, false, "editor_session_ended"],
  );
  await expectToolError("rollback_scene_change", {
    projectRoot: fixtureRoot,
    planId: sessionPlan.plan.planId,
  }, /EDITOR_SESSION_ENDED[\s\S]*accept_scene_change/);
  const directSessionRollback = await bridgeRequest("/v1/changes/rollback", {
    projectRoot: restartedContext.projectRoot,
    planId: sessionPlan.plan.planId,
    expectedRevision: sessionPlan.applied.revision,
    editorSessionId: sessionContext.editorSessionId,
  });
  assert.equal(directSessionRollback.status, 409);
  assert.equal(directSessionRollback.body.error.code, "EDITOR_SESSION_ENDED");
  assert.equal(directSessionRollback.body.error.details.currentSessionId, restartedContext.editorSessionId);
  assert.equal((await readEditorContext(fixtureRoot)).revision, restartedContext.revision);
  const sessionAccept = structured(await request("tools/call", {
    name: "accept_scene_change",
    arguments: { projectRoot: fixtureRoot, planId: sessionPlan.plan.planId },
  }));
  assert.equal(sessionAccept.status, "accepted");
  assert.ok(sessionAccept.acceptedPlanIds.includes(sessionPlan.plan.planId));
  assert.deepEqual(sessionAccept.editorReleasedPlanIds, []);
  stage("editor restart rollback boundary complete");
  const restartDiff = await assist("compare_checkpoint",{id:restartCheckpoint.id});
  assert.equal(restartDiff.changed,true);
  const restartRestore = await assist("preview_restore_checkpoint",{id:restartCheckpoint.id,currentRevision:restartDiff.currentRevision});
  await assist("confirm_scene_change",{planId:restartRestore.planId,expectedRevision:restartRestore.expectedRevision});
  await assist("apply_scene_change",{planId:restartRestore.planId});
  assert.equal(await readFile(scriptPath,"utf8"),restartContent);
  await assist("rollback_scene_change",{planId:restartRestore.planId});
  assert.equal(await readFile(scriptPath,"utf8"),restartContent+"\n# edit while editor is closed\n");
  stage("cross-session checkpoint restore and rollback complete");
  const restoreSet = await assist("preview_scene_change",{reason:"Revert both disk files",operation:{kind:"checkpoint.restore",id:fileSet.id}});
  assert.equal(restoreSet.diff[0].changes.length,2);
  await assist("confirm_scene_change",{planId:restoreSet.planId,expectedRevision:restoreSet.expectedRevision});
  await writeFile(scriptPath,restartContent+"# external edit");
  await expectToolError("apply_scene_change",{projectRoot:fixtureRoot,planId:restoreSet.planId},/REVISION_CONFLICT/);
  assert.equal(await readFile(path.join(fixtureRoot,"playtest.tscn"),"utf8"),savedScene+"\n");
  await writeFile(scriptPath,restartContent+"\n# edit while editor is closed\n");
  await assist("apply_scene_change",{planId:restoreSet.planId});
  assert.equal(await readFile(scriptPath,"utf8"),restartContent);
  assert.equal(await readFile(path.join(fixtureRoot,"playtest.tscn"),"utf8"),savedScene);
  await assist("rollback_scene_change",{planId:restoreSet.planId});
  assert.equal(await readFile(scriptPath,"utf8"),restartContent+"\n# edit while editor is closed\n");
  assert.equal(await readFile(path.join(fixtureRoot,"playtest.tscn"),"utf8"),savedScene+"\n");
  await assist("file_checkpoints",{request:{action:"delete",id:fileSet.id}});
  stage("multi-file checkpoint restore, conflict and rollback complete");
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    const locked = path.join(fixtureRoot, "z_locked");
    await mkdir(locked);
    const secondFile = path.join(locked, "later.gd");
    await writeFile(secondFile, "extends Node\n");
    const pair = await assist("file_checkpoints",{request:{action:"create",paths:["res://diagnostic_scene.gd","res://z_locked/later.gd"]}});
    await writeFile(secondFile, "extends Node2D\n");
    await writeFile(scriptPath, restartContent);
    const denied = await assist("preview_scene_change",{reason:"Test second file failure",operation:{kind:"checkpoint.restore",id:pair.id}});
    await assist("confirm_scene_change",{planId:denied.planId,expectedRevision:denied.expectedRevision});
    const mode = statSync(locked).mode;
    try {
      chmodSync(locked,0o555);
      await expectToolError("apply_scene_change",{projectRoot:fixtureRoot,planId:denied.planId},/OPERATION_REJECTED[\s\S]*later.gd/);
    } finally {chmodSync(locked,mode);}
    assert.equal(await readFile(scriptPath,"utf8"),restartContent);
    assert.equal(await readFile(secondFile,"utf8"),"extends Node2D\n");
    stage("second file write failure compensated");
  }
  console.log("Godot runtime smoke passed");
} catch (error) {
  console.error("Godot output:\n" + godotOutputRef.value);
  console.error("MCP output:\n" + mcpOutputRef.value);
  console.error("Secondary MCP output:\n" + secondaryMcpOutputRef.value);
  console.error("No-scene Godot output:\n" + noSceneGodotOutputRef.value);
  console.error("No-scene MCP output:\n" + noSceneMcpOutputRef.value);
  throw error;
} finally {
  await stopProcess(noSceneMcpProcess);
  await stopProcess(noSceneGodotProcess);
  await stopProcess(secondaryMcpProcess);
  await stopProcess(mcpProcess);
  await stopProcess(godotProcess);
  await rm(noSceneRoot, { recursive: true, force: true });
  await rm(fixtureRoot, { recursive: true, force: true });
}
