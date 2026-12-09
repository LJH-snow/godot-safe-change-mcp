import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { ChangeCoordinator } from "../src/application/change-coordinator.js";
import type { EditorContext } from "../src/domain/contracts.js";
import {
  DEFAULT_PLAN_RETENTION_DAYS,
  FileChangePlanStore,
  InMemoryChangePlanStore,
  resolvePlanRetentionDays,
  type PlanPruneOptions,
  type PlanPruneResult,
  type PlanState,
} from "../src/infrastructure/change-plan-store.js";
import type { GodotBridge } from "../src/infrastructure/godot-bridge.js";
import { InMemoryOperationAuditStore } from "../src/infrastructure/operation-audit-store.js";
import { InMemoryProjectLeaseStore } from "../src/infrastructure/project-lease-store.js";

const DAY_MS = 24 * 60 * 60 * 1000;
let projectRoot = "";
let stateRoot = "";

function contextBridge(): GodotBridge {
  const context: EditorContext = {
    schemaVersion: "0.2",
    projectRoot,
    connection: "connected",
    revision: "rev-0",
    project: { name: "Retention", path: projectRoot },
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
  return { getContext: async () => structuredClone(context) } as unknown as GodotBridge;
}

function coordinatorWith(
  store: InMemoryChangePlanStore | FileChangePlanStore,
  options: ConstructorParameters<typeof ChangeCoordinator>[4] = {},
): ChangeCoordinator {
  return new ChangeCoordinator(
    contextBridge(),
    new InMemoryOperationAuditStore(),
    new InMemoryProjectLeaseStore(),
    store,
    { planRetentionDays: 0, ...options },
  );
}

async function previewMarker(coordinator: ChangeCoordinator, nodeName: string): Promise<string> {
  const plan = await coordinator.previewSceneChange({
    projectRoot,
    reason: "Add " + nodeName + ".",
    operation: { kind: "scene.create_node", parentPath: ".", nodeName, nodeType: "Node2D" },
  });
  return plan.planId;
}

async function plansDirectory(stateDirectory: string): Promise<string> {
  const [directory] = await readdir(stateDirectory);
  assert.ok(directory?.startsWith("plans-"));
  return path.join(stateDirectory, directory);
}

async function age(filePath: string, now: number, ageMs: number): Promise<void> {
  const when = new Date(now - ageMs);
  await utimes(filePath, when, when);
}

class CountingPlanStore extends InMemoryChangePlanStore {
  pruneCalls: PlanPruneOptions[] = [];
  failPrune = false;

  override async prune(root: string, options: PlanPruneOptions): Promise<PlanPruneResult> {
    this.pruneCalls.push(options);
    if (this.failPrune) {
      throw new Error("disk unavailable");
    }
    return super.prune(root, options);
  }
}

before(async () => {
  projectRoot = await realpath(await mkdtemp(path.join(tmpdir(), "godot-plan-retention-project-")));
  stateRoot = await mkdtemp(path.join(tmpdir(), "godot-plan-retention-state-"));
});

after(async () => {
  await rm(projectRoot, { recursive: true, force: true });
  await rm(stateRoot, { recursive: true, force: true });
});

describe("plan retention", () => {
  test("prunes expired plan records by state and age and keeps everything rollback or accept needs", async () => {
    const stateDirectory = await mkdtemp(path.join(stateRoot, "state-"));
    const store = new FileChangePlanStore(stateDirectory);
    const coordinator = coordinatorWith(store);
    const now = Date.now();

    const records: Array<{ name: string; state: PlanState; ageDays: number; expectRemoved: boolean }> = [
      { name: "FreshAccepted", state: "accepted", ageDays: 3, expectRemoved: false },
      { name: "OldAccepted", state: "accepted", ageDays: 8, expectRemoved: true },
      { name: "OldRolledBack", state: "rolled_back", ageDays: 8, expectRemoved: true },
      { name: "PausedPreview", state: "preview", ageDays: 20, expectRemoved: false },
      { name: "StalePreview", state: "preview", ageDays: 29, expectRemoved: true },
      { name: "StaleConfirmed", state: "confirmed", ageDays: 29, expectRemoved: true },
      { name: "AncientApplied", state: "applied", ageDays: 365, expectRemoved: false },
      { name: "StackedAccepted", state: "accepted", ageDays: 365, expectRemoved: false },
    ];
    const planIds = new Map<string, string>();
    for (const record of records) {
      const planId = await previewMarker(coordinator, record.name);
      const stored = await store.load(projectRoot, planId);
      assert.ok(stored);
      await store.save(projectRoot, { ...stored, state: record.state });
      planIds.set(record.name, planId);
    }
    // An id that is still on the applied stack is protected whatever its state says.
    await store.writeAppliedStack(projectRoot, [planIds.get("StackedAccepted")!]);

    const directory = await plansDirectory(stateDirectory);
    for (const record of records) {
      await age(path.join(directory, planIds.get(record.name)! + ".json"), now, record.ageDays * DAY_MS);
    }
    await writeFile(path.join(directory, "corrupted.json"), "{ not json");
    await age(path.join(directory, "corrupted.json"), now, 8 * DAY_MS);
    await writeFile(path.join(directory, "unsafe name.json"), "{}");
    await age(path.join(directory, "unsafe name.json"), now, 365 * DAY_MS);
    await writeFile(path.join(directory, ".abandoned.json.tmp"), "{}");
    await age(path.join(directory, ".abandoned.json.tmp"), now, 2 * 60 * 60 * 1000);
    await writeFile(path.join(directory, ".in-flight.json.tmp"), "{}");
    await age(path.join(directory, ".in-flight.json.tmp"), now, 60 * 1000);
    await age(path.join(directory, "applied-stack.json"), now, 365 * DAY_MS);

    const result = await store.prune(projectRoot, { retentionDays: 7, now });

    const expectedRemoved = records
      .filter((record) => record.expectRemoved)
      .map((record) => planIds.get(record.name)!)
      .concat("corrupted")
      .sort();
    assert.deepEqual(result.removedPlanIds, expectedRemoved);

    const remaining = (await readdir(directory)).sort();
    assert.ok(remaining.includes("unsafe name.json"));
    assert.ok(remaining.includes("applied-stack.json"));
    assert.ok(remaining.includes(".in-flight.json.tmp"));
    assert.ok(!remaining.includes(".abandoned.json.tmp"));
    for (const record of records) {
      const stored = await store.load(projectRoot, planIds.get(record.name)!);
      if (record.expectRemoved) {
        assert.equal(stored, null, record.name + " should be pruned");
      } else {
        assert.equal(stored?.state, record.state, record.name + " should be kept");
      }
    }
    assert.deepEqual(await store.readAppliedStack(projectRoot), [planIds.get("StackedAccepted")]);
  });

  test("a retention of zero days disables pruning and a missing plan directory is a no-op", async () => {
    const stateDirectory = await mkdtemp(path.join(stateRoot, "state-"));
    const store = new FileChangePlanStore(stateDirectory);
    assert.deepEqual(await store.prune(projectRoot, { retentionDays: 7, now: Date.now() }), { removedPlanIds: [] });

    const coordinator = coordinatorWith(store);
    const planId = await previewMarker(coordinator, "Kept");
    const stored = await store.load(projectRoot, planId);
    await store.save(projectRoot, { ...stored!, state: "accepted" });
    await age(path.join(await plansDirectory(stateDirectory), planId + ".json"), Date.now(), 365 * DAY_MS);

    assert.deepEqual(await store.prune(projectRoot, { retentionDays: 0, now: Date.now() }), { removedPlanIds: [] });
    assert.notEqual(await store.load(projectRoot, planId), null);
  });

  test("the in-memory store applies the same retention rules", async () => {
    let clock = 1_000_000;
    const store = new InMemoryChangePlanStore(() => clock);
    const coordinator = coordinatorWith(store);
    const preview = await previewMarker(coordinator, "MemoryPreview");
    const accepted = await previewMarker(coordinator, "MemoryAccepted");
    await store.save(projectRoot, { ...(await store.load(projectRoot, accepted))!, state: "accepted" });

    clock += 8 * DAY_MS;
    assert.deepEqual(await store.prune(projectRoot, { retentionDays: 7, now: clock }), { removedPlanIds: [accepted] });
    assert.notEqual(await store.load(projectRoot, preview), null);
    clock += 21 * DAY_MS;
    assert.deepEqual(await store.prune(projectRoot, { retentionDays: 7, now: clock }), { removedPlanIds: [preview] });
  });

  test("previews trigger pruning at most once per interval per project", async () => {
    let clock = 5_000_000;
    const store = new CountingPlanStore(() => clock);
    const coordinator = coordinatorWith(store, {
      planRetentionDays: 7,
      planPruneIntervalMs: 10 * 60 * 1000,
      now: () => clock,
    });

    await previewMarker(coordinator, "One");
    await previewMarker(coordinator, "Two");
    assert.equal(store.pruneCalls.length, 1);
    assert.deepEqual(store.pruneCalls[0], { retentionDays: 7, now: clock });

    clock += 10 * 60 * 1000;
    assert.deepEqual(await coordinator.prunePlansIfDue(projectRoot), []);
    assert.equal(await coordinator.prunePlansIfDue(projectRoot), null);
    assert.equal(store.pruneCalls.length, 2);
  });

  test("pruning failures and disabled retention never affect previews", async () => {
    const failing = new CountingPlanStore();
    failing.failPrune = true;
    const coordinator = coordinatorWith(failing, { planRetentionDays: 7 });
    const originalWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (message: string) => warnings.push(message);
    try {
      const planId = await previewMarker(coordinator, "StillPreviewed");
      assert.notEqual(await failing.load(projectRoot, planId), null);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(failing.pruneCalls.length, 1);
    assert.match(warnings.join("\n"), /plan retention pruning failed: disk unavailable/);

    const disabledStore = new CountingPlanStore();
    const disabled = coordinatorWith(disabledStore, { planRetentionDays: 0 });
    await previewMarker(disabled, "NoPrune");
    assert.equal(await disabled.prunePlansIfDue(projectRoot), null);
    assert.equal(disabledStore.pruneCalls.length, 0);
  });

  test("retention days come from the environment with a safe fallback", () => {
    assert.equal(resolvePlanRetentionDays(undefined), DEFAULT_PLAN_RETENTION_DAYS);
    assert.equal(resolvePlanRetentionDays("14"), 14);
    assert.equal(resolvePlanRetentionDays(" 3 "), 3);
    assert.equal(resolvePlanRetentionDays("0"), 0);
    for (const invalid of ["", "-1", "1.5", "seven", "7d"]) {
      assert.equal(resolvePlanRetentionDays(invalid), DEFAULT_PLAN_RETENTION_DAYS, invalid);
    }
  });
});
