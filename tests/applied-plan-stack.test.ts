import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { ChangeCoordinator, MAX_APPLIED_PLANS } from "../src/application/change-coordinator.js";
import type {
  AcceptRequest,
  ApplyChangeRequest,
  BridgeAcceptReport,
  ChangeReport,
  EditorContext,
  RollbackReport,
  RollbackRequest,
} from "../src/domain/contracts.js";
import { DomainError, ERROR_CODES } from "../src/domain/errors.js";
import { FileChangePlanStore } from "../src/infrastructure/change-plan-store.js";
import type { GodotBridge } from "../src/infrastructure/godot-bridge.js";
import { InMemoryOperationAuditStore } from "../src/infrastructure/operation-audit-store.js";
import { InMemoryProjectLeaseStore } from "../src/infrastructure/project-lease-store.js";

let projectRoot = "";
let stateRoot = "";

/**
 * Models the editor's applied stack: every apply produces a fresh revision and
 * every rollback restores the revision that preceded the rolled-back apply.
 */
class StackingBridge implements GodotBridge {
  revision = "rev-0";
  private nextRevision = 1;
  readonly editorStack: Array<{ planId: string; previousRevision: string }> = [];
  readonly appliedPlanIds: string[] = [];
  readonly acceptCalls: string[] = [];
  readonly rollbackCalls: RollbackRequest[] = [];
  sessionId: string | undefined = "session-1";
  offline = false;

  /** Simulates an editor restart without saving: in-memory rollback state and unsaved scene edits are gone. */
  restartEditor(sessionId: string): void {
    this.sessionId = sessionId;
    const oldest = this.editorStack[0];
    if (oldest !== undefined) {
      this.revision = oldest.previousRevision;
    }
    this.editorStack.length = 0;
  }

  async getContext(): Promise<EditorContext> {
    if (this.offline) {
      throw new DomainError(ERROR_CODES.EDITOR_UNAVAILABLE, "The Godot EditorPlugin bridge is unavailable.");
    }
    return {
      schemaVersion: "0.2",
      projectRoot,
      connection: "connected",
      revision: this.revision,
      ...(this.sessionId === undefined ? {} : { editorSessionId: this.sessionId }),
      project: { name: "Stack", path: projectRoot },
      currentScene: {
        path: "res://main.tscn",
        rootName: "Main",
        rootType: "Node2D",
        nodes: [{ path: ".", name: "Main", type: "Node2D", properties: { visible: true } }],
      },
      selection: [],
      openResources: ["res://main.tscn"],
      run: { status: "idle", scenePath: null, runId: null },
      diagnostics: { output: [], warnings: [], errors: [] },
    };
  }

  async applyChange(_projectRoot: string, request: ApplyChangeRequest): Promise<ChangeReport> {
    assert.equal(request.expectedRevision, this.revision);
    this.editorStack.push({ planId: request.planId, previousRevision: this.revision });
    this.appliedPlanIds.push(request.planId);
    this.revision = "rev-" + this.nextRevision++;
    return {
      schemaVersion: "0.2",
      planId: request.planId,
      status: "applied",
      revision: this.revision,
      operationCount: request.operations.length,
      undoLabel: "Godot Safe Change: Add node",
      ...(this.sessionId === undefined ? {} : { editorSessionId: this.sessionId }),
    };
  }

  async rollbackChange(_projectRoot: string, request: RollbackRequest): Promise<RollbackReport> {
    this.rollbackCalls.push(request);
    const top = this.editorStack.at(-1);
    assert.equal(top?.planId, request.planId, "the editor only undoes its latest applied plan");
    assert.equal(request.expectedRevision, this.revision);
    this.editorStack.pop();
    this.revision = top!.previousRevision;
    return {
      schemaVersion: "0.2",
      planId: request.planId,
      status: "rolled_back",
      revision: this.revision,
      undoLabel: "Godot Safe Change: Add node",
    };
  }

  async acceptChange(_projectRoot: string, request: AcceptRequest): Promise<BridgeAcceptReport> {
    this.acceptCalls.push(request.planId);
    const index = this.editorStack.findIndex((entry) => entry.planId === request.planId);
    const released = index === -1 ? [] : this.editorStack.splice(0, index + 1).map((entry) => entry.planId);
    return {
      schemaVersion: "0.2",
      planId: request.planId,
      status: "accepted",
      releasedPlanIds: released,
      remainingPlanIds: this.editorStack.map((entry) => entry.planId),
    };
  }

  async searchProject(): Promise<never> {
    throw new Error("not used");
  }
  async readScript(): Promise<never> {
    throw new Error("not used");
  }
  async readResource(): Promise<never> {
    throw new Error("not used");
  }
  async readInputAction(): Promise<never> {
    throw new Error("not used");
  }
  async readAutoload(): Promise<never> {
    throw new Error("not used");
  }
  async readProjectSetting(): Promise<never> {
    throw new Error("not used");
  }
  async readSceneSignals(): Promise<never> {
    throw new Error("not used");
  }
  async runCurrentScene(): Promise<never> {
    throw new Error("not used");
  }
  async runScene(): Promise<never> {
    throw new Error("not used");
  }
}

function coordinatorFor(bridge: GodotBridge, stateDirectory: string): ChangeCoordinator {
  return new ChangeCoordinator(
    bridge,
    new InMemoryOperationAuditStore(),
    new InMemoryProjectLeaseStore(),
    new FileChangePlanStore(stateDirectory),
  );
}

async function applyMarker(coordinator: ChangeCoordinator, nodeName: string): Promise<string> {
  const plan = await coordinator.previewSceneChange({
    projectRoot,
    reason: "Add " + nodeName + ".",
    operation: { kind: "scene.create_node", parentPath: ".", nodeName, nodeType: "Node2D" },
  });
  await coordinator.confirmChange({ projectRoot, planId: plan.planId, expectedRevision: plan.expectedRevision });
  await coordinator.applyChange({ projectRoot, planId: plan.planId });
  return plan.planId;
}

function rejectsWith(code: string, check: (details: Record<string, unknown>) => boolean = () => true) {
  return (error: unknown) =>
    error instanceof DomainError &&
    error.code === code &&
    check((error.details ?? {}) as Record<string, unknown>);
}

async function freshStateDirectory(): Promise<string> {
  return mkdtemp(path.join(stateRoot, "state-"));
}

before(async () => {
  projectRoot = await realpath(await mkdtemp(path.join(tmpdir(), "godot-plan-stack-project-")));
  stateRoot = await mkdtemp(path.join(tmpdir(), "godot-plan-stack-state-"));
});

after(async () => {
  await rm(projectRoot, { recursive: true, force: true });
  await rm(stateRoot, { recursive: true, force: true });
});

describe("applied plan stack", () => {
  test("applies plans in sequence and rolls them back newest first", async () => {
    const bridge = new StackingBridge();
    const coordinator = coordinatorFor(bridge, await freshStateDirectory());
    const first = await applyMarker(coordinator, "First");
    const second = await applyMarker(coordinator, "Second");
    const third = await applyMarker(coordinator, "Third");
    assert.deepEqual(bridge.appliedPlanIds, [first, second, third]);

    for (const outOfOrder of [first, second]) {
      await assert.rejects(
        () => coordinator.rollbackChange({ projectRoot, planId: outOfOrder }),
        rejectsWith(ERROR_CODES.OPERATION_REJECTED, (details) => details.latestAppliedPlanId === third),
      );
    }

    await coordinator.rollbackChange({ projectRoot, planId: third });
    await coordinator.rollbackChange({ projectRoot, planId: second });
    await coordinator.rollbackChange({ projectRoot, planId: first });
    assert.equal(bridge.revision, "rev-0");
    await assert.rejects(
      () => coordinator.rollbackChange({ projectRoot, planId: first }),
      rejectsWith(ERROR_CODES.PLAN_ALREADY_ROLLED_BACK),
    );
  });

  test("accepting a plan finalizes it with every older plan and keeps newer plans rollbackable", async () => {
    const bridge = new StackingBridge();
    const coordinator = coordinatorFor(bridge, await freshStateDirectory());
    const first = await applyMarker(coordinator, "First");
    const second = await applyMarker(coordinator, "Second");
    const third = await applyMarker(coordinator, "Third");

    const report = await coordinator.acceptChange({ projectRoot, planId: second });
    assert.equal(report.status, "accepted");
    assert.deepEqual(report.acceptedPlanIds, [first, second]);
    assert.deepEqual(report.remainingAppliedPlanIds, [third]);
    assert.deepEqual(report.editorReleasedPlanIds, [first, second]);

    for (const accepted of [first, second]) {
      await assert.rejects(
        () => coordinator.rollbackChange({ projectRoot, planId: accepted }),
        rejectsWith(ERROR_CODES.OPERATION_REJECTED, (details) => details.state === "accepted"),
      );
      await assert.rejects(
        () => coordinator.acceptChange({ projectRoot, planId: accepted }),
        rejectsWith(ERROR_CODES.OPERATION_REJECTED),
      );
    }

    await coordinator.rollbackChange({ projectRoot, planId: third });
    const history = await coordinator.getOperationHistory({ projectRoot });
    assert.ok(history.operations.some((entry) => entry.kind === "accept" && entry.status === "succeeded"));
  });

  test("accept requires an applied plan", async () => {
    const bridge = new StackingBridge();
    const coordinator = coordinatorFor(bridge, await freshStateDirectory());
    const plan = await coordinator.previewSceneChange({
      projectRoot,
      reason: "Preview only.",
      operation: { kind: "scene.create_node", parentPath: ".", nodeName: "Pending", nodeType: "Node2D" },
    });
    await assert.rejects(
      () => coordinator.acceptChange({ projectRoot, planId: plan.planId }),
      rejectsWith(ERROR_CODES.PLAN_NOT_APPLIED),
    );
    assert.deepEqual(bridge.acceptCalls, []);
  });

  test("bounds the number of rollbackable plans until earlier plans are accepted", async () => {
    const bridge = new StackingBridge();
    const coordinator = coordinatorFor(bridge, await freshStateDirectory());
    const planIds: string[] = [];
    for (let index = 0; index < MAX_APPLIED_PLANS; index += 1) {
      planIds.push(await applyMarker(coordinator, "Marker" + index));
    }

    const overflow = await coordinator.previewSceneChange({
      projectRoot,
      reason: "One plan too many.",
      operation: { kind: "scene.create_node", parentPath: ".", nodeName: "Overflow", nodeType: "Node2D" },
    });
    await coordinator.confirmChange({ projectRoot, planId: overflow.planId, expectedRevision: overflow.expectedRevision });
    await assert.rejects(
      () => coordinator.applyChange({ projectRoot, planId: overflow.planId }),
      rejectsWith(ERROR_CODES.OPERATION_REJECTED, (details) => details.maxAppliedPlans === MAX_APPLIED_PLANS),
    );
    assert.equal(bridge.appliedPlanIds.length, MAX_APPLIED_PLANS);

    await coordinator.acceptChange({ projectRoot, planId: planIds.at(-1)! });
    await coordinator.applyChange({ projectRoot, planId: overflow.planId });
    assert.equal(bridge.appliedPlanIds.at(-1), overflow.planId);
  });

  test("persisted plans survive a coordinator restart", async () => {
    const bridge = new StackingBridge();
    const stateDirectory = await freshStateDirectory();
    const before = coordinatorFor(bridge, stateDirectory);
    const first = await applyMarker(before, "First");
    const second = await applyMarker(before, "Second");
    const confirmedOnly = await before.previewSceneChange({
      projectRoot,
      reason: "Confirmed before the restart.",
      operation: { kind: "scene.create_node", parentPath: ".", nodeName: "Later", nodeType: "Node2D" },
    });
    await before.confirmChange({
      projectRoot,
      planId: confirmedOnly.planId,
      expectedRevision: confirmedOnly.expectedRevision,
    });

    const restarted = coordinatorFor(bridge, stateDirectory);
    await assert.rejects(
      () => restarted.rollbackChange({ projectRoot, planId: first }),
      rejectsWith(ERROR_CODES.OPERATION_REJECTED, (details) => details.latestAppliedPlanId === second),
    );
    // The confirmation survived the restart, so the plan applies without a new preview.
    await restarted.applyChange({ projectRoot, planId: confirmedOnly.planId });
    assert.equal(bridge.appliedPlanIds.at(-1), confirmedOnly.planId);

    await restarted.rollbackChange({ projectRoot, planId: confirmedOnly.planId });
    await restarted.rollbackChange({ projectRoot, planId: second });
    await restarted.rollbackChange({ projectRoot, planId: first });
    assert.equal(bridge.revision, "rev-0");
  });

  test("an identical preview after a restart receives a distinct plan id", async () => {
    const bridge = new StackingBridge();
    const stateDirectory = await freshStateDirectory();
    const input = {
      projectRoot,
      reason: "Same request twice.",
      operation: { kind: "scene.create_node" as const, parentPath: ".", nodeName: "Twin", nodeType: "Node2D" as const },
    };
    const original = await coordinatorFor(bridge, stateDirectory).previewSceneChange(input);
    const repeated = await coordinatorFor(bridge, stateDirectory).previewSceneChange(input);
    assert.notEqual(repeated.planId, original.planId);
    assert.ok(repeated.planId.startsWith(original.planId + "-"));
  });

  test("unsafe and corrupted plan records are reported as missing plans", async () => {
    const bridge = new StackingBridge();
    const stateDirectory = await freshStateDirectory();
    const coordinator = coordinatorFor(bridge, stateDirectory);
    const plan = await coordinator.previewSceneChange({
      projectRoot,
      reason: "Corrupt this plan record.",
      operation: { kind: "scene.create_node", parentPath: ".", nodeName: "Corrupt", nodeType: "Node2D" },
    });

    await assert.rejects(
      () => coordinator.confirmChange({ projectRoot, planId: "../escape", expectedRevision: plan.expectedRevision }),
      rejectsWith(ERROR_CODES.PLAN_NOT_FOUND),
    );

    const [plansDirectory] = await readdir(stateDirectory);
    await writeFile(path.join(stateDirectory, plansDirectory, plan.planId + ".json"), "{ truncated");
    await assert.rejects(
      () => coordinator.confirmChange({ projectRoot, planId: plan.planId, expectedRevision: plan.expectedRevision }),
      rejectsWith(ERROR_CODES.PLAN_NOT_FOUND),
    );
  });

  test("plans are scoped to their project root", async () => {
    const bridge = new StackingBridge();
    const coordinator = coordinatorFor(bridge, await freshStateDirectory());
    const plan = await coordinator.previewSceneChange({
      projectRoot,
      reason: "Scoped plan.",
      operation: { kind: "scene.create_node", parentPath: ".", nodeName: "Scoped", nodeType: "Node2D" },
    });
    const otherProject = await realpath(await mkdtemp(path.join(tmpdir(), "godot-plan-stack-other-")));
    try {
      await assert.rejects(
        () =>
          coordinator.confirmChange({
            projectRoot: otherProject,
            planId: plan.planId,
            expectedRevision: plan.expectedRevision,
          }),
        rejectsWith(ERROR_CODES.PLAN_NOT_FOUND),
      );
    } finally {
      await rm(otherProject, { recursive: true, force: true });
    }
  });
  test("rollback after an editor restart reports EDITOR_SESSION_ENDED and accept still finalizes the plans", async () => {
    const bridge = new StackingBridge();
    const stateDirectory = await freshStateDirectory();
    const coordinator = coordinatorFor(bridge, stateDirectory);
    const first = await applyMarker(coordinator, "First");
    const second = await applyMarker(coordinator, "Second");
    assert.equal(bridge.rollbackCalls.length, 0);

    bridge.restartEditor("session-2");
    const restarted = coordinatorFor(bridge, stateDirectory);
    await assert.rejects(
      () => restarted.rollbackChange({ projectRoot, planId: second }),
      rejectsWith(
        ERROR_CODES.EDITOR_SESSION_ENDED,
        (details) =>
          details.planId === second &&
          details.appliedEditorSessionId === "session-1" &&
          details.currentEditorSessionId === "session-2",
      ),
    );
    assert.equal(bridge.rollbackCalls.length, 0, "the editor is not asked to undo a plan it no longer holds");

    const accepted = await restarted.acceptChange({ projectRoot, planId: second });
    assert.deepEqual(accepted.acceptedPlanIds, [first, second]);
    assert.deepEqual(accepted.remainingAppliedPlanIds, []);

    const third = await applyMarker(restarted, "Third");
    const rollback = await restarted.rollbackChange({ projectRoot, planId: third });
    assert.equal(rollback.status, "rolled_back");
    assert.equal(bridge.rollbackCalls.at(-1)?.editorSessionId, "session-2");
  });

  test("plans applied by a plugin without session ids keep the previous rollback behavior", async () => {
    const bridge = new StackingBridge();
    bridge.sessionId = undefined;
    const coordinator = coordinatorFor(bridge, await freshStateDirectory());
    const planId = await applyMarker(coordinator, "Legacy");
    await coordinator.rollbackChange({ projectRoot, planId });
    assert.equal(bridge.rollbackCalls.length, 1);
    assert.equal("editorSessionId" in bridge.rollbackCalls[0]!, false);
  });
  test("list_applied_plans reports the stack oldest first and only the latest plan as rollbackable", async () => {
    const bridge = new StackingBridge();
    const stateDirectory = await freshStateDirectory();
    const coordinator = coordinatorFor(bridge, stateDirectory);
    const empty = await coordinator.listAppliedPlans({ projectRoot });
    assert.deepEqual(empty.plans, []);
    assert.equal(empty.latestPlanId, null);
    assert.equal(empty.editorConnection, "connected");
    assert.equal(empty.currentEditorSessionId, "session-1");
    assert.equal(empty.maxAppliedPlans, MAX_APPLIED_PLANS);

    const first = await applyMarker(coordinator, "First");
    const second = await applyMarker(coordinator, "Second");
    const report = await coordinator.listAppliedPlans({ projectRoot });
    assert.deepEqual(report.plans.map((plan) => plan.planId), [first, second]);
    assert.equal(report.latestPlanId, second);
    assert.deepEqual(
      report.plans.map((plan) => [plan.rollbackAvailable, plan.blockedReason, plan.sessionEnded]),
      [[false, "not_latest", false], [true, null, false]],
    );
    assert.equal(report.plans[1]?.reason, "Add Second.");
    assert.equal(report.plans[1]?.operationKind, "scene.create_node");
    assert.equal(report.plans[1]?.appliedEditorSessionId, "session-1");
    assert.deepEqual(report.missingPlanIds, []);

    await coordinator.rollbackChange({ projectRoot, planId: second });
    const afterRollback = await coordinator.listAppliedPlans({ projectRoot });
    assert.deepEqual(afterRollback.plans.map((plan) => [plan.planId, plan.rollbackAvailable]), [[first, true]]);
  });

  test("list_applied_plans explains ended sessions, an offline editor, recovery, and missing records", async () => {
    const bridge = new StackingBridge();
    const stateDirectory = await freshStateDirectory();
    const coordinator = coordinatorFor(bridge, stateDirectory);
    const first = await applyMarker(coordinator, "First");
    const second = await applyMarker(coordinator, "Second");

    bridge.restartEditor("session-2");
    const restarted = await coordinator.listAppliedPlans({ projectRoot });
    assert.equal(restarted.currentEditorSessionId, "session-2");
    assert.deepEqual(
      restarted.plans.map((plan) => [plan.sessionEnded, plan.blockedReason]),
      [[true, "not_latest"], [true, "editor_session_ended"]],
    );

    bridge.offline = true;
    const offline = await coordinator.listAppliedPlans({ projectRoot });
    assert.equal(offline.editorConnection, "disconnected");
    assert.equal(offline.currentEditorSessionId, null);
    assert.deepEqual(
      offline.plans.map((plan) => [plan.sessionEnded, plan.blockedReason]),
      [[false, "not_latest"], [false, "editor_unavailable"]],
    );
    bridge.offline = false;

    // Pending project-setting recovery is journaled by the plugin and survives a restart.
    const store = new FileChangePlanStore(stateDirectory);
    const latest = await store.load(projectRoot, second);
    await store.save(projectRoot, { ...latest!, recoveryRequired: true });
    const recovering = await coordinator.listAppliedPlans({ projectRoot });
    assert.deepEqual(
      [recovering.plans[1]?.recoveryRequired, recovering.plans[1]?.rollbackAvailable, recovering.plans[1]?.blockedReason],
      [true, true, null],
    );

    const [plansDirectory] = (await readdir(stateDirectory)).filter((entry) => entry.startsWith("plans-"));
    await writeFile(path.join(stateDirectory, plansDirectory!, first + ".json"), "{ corrupted");
    const missing = await coordinator.listAppliedPlans({ projectRoot });
    assert.deepEqual(missing.missingPlanIds, [first]);
    assert.deepEqual(missing.plans.map((plan) => plan.planId), [second]);
  });

});
