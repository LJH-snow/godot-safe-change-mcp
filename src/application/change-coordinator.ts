import { createHash, randomUUID } from "node:crypto";
import {
  applyChangeInputSchema,
  changeDiffSchema,
  changePlanSchema,
  confirmChangeInputSchema,
  previewSceneChangeInputSchema,
  projectSettingSetSchema,
  scriptPathSchema,
  sceneSetPropertySchema,
  type ApplyChangeInput,
  type ChangeDiff,
  type ChangeOperation,
  type ChangePlan,
  type ConfirmChangeInput,
  type PreviewSceneChangeInput,
} from "../domain/change-contracts.js";
import type {
  AcceptReport,
  ChangeReport,
  DiagnosticEntry,
  EditorContext,
  OperationAuditEntry,
  OperationHistoryInput,
  OperationHistoryReport,
  AppliedPlanSummary,
  AppliedPlansReport,
  ListAppliedPlansInput,
  OperationKind,
  PreviewRepairFromDiagnosticInput,
  ResourceSnapshot,
  RollbackReport,
  RunDiagnostics,
  RunSceneInput,
  SceneNode,
  SceneSignalsSnapshot,
  ScriptSnapshot,
} from "../domain/contracts.js";
import { previewRepairFromDiagnosticInputSchema, projectSettingSnapshotSchema } from "../domain/contracts.js";
import { listAppliedPlansInputSchema, operationHistoryInputSchema } from "../domain/contracts.js";
import { runSceneInputSchema } from "../domain/contracts.js";
import { DomainError, ERROR_CODES } from "../domain/errors.js";
import { SceneSimulation, isBatchableOperation, referencedNodePaths } from "./scene-simulation.js";
import type { GodotBridge } from "../infrastructure/godot-bridge.js";
import { normalizeProjectRoot } from "../infrastructure/project-root.js";
import {
  InMemoryOperationAuditStore,
  type OperationAuditStore,
} from "../infrastructure/operation-audit-store.js";
import {
  InMemoryProjectLeaseStore,
  type ProjectLeaseStore,
} from "../infrastructure/project-lease-store.js";
import {
  InMemoryChangePlanStore,
  resolvePlanRetentionDays,
  isSafePlanId,
  type ChangePlanStore,
  type StoredPlan,
} from "../infrastructure/change-plan-store.js";

/** Upper bound on applied-but-not-accepted plans per project; matches the plugin. */
export const MAX_APPLIED_PLANS = 20;

function projectSettingDefaultValue(settingKey: string): string | number | null {
  if (settingKey === "application/run/main_scene") {
    return "";
  }
  if (settingKey === "display/window/size/viewport_width") {
    return 1152;
  }
  if (settingKey === "display/window/size/viewport_height") {
    return 648;
  }
  return null;
}

export interface ConfirmedChange {
  planId: string;
  status: "confirmed";
  expectedRevision: string;
}

export interface RunCurrentSceneInput {
  projectRoot: string;
  timeoutMs?: number;
}

/** What describeOperation validates an operation against. */
interface OperationPreviewEnvironment {
  projectRoot: string;
  scenePath: string;
  nodes: readonly SceneNode[];
  /** Whether an earlier operation of the same plan created the node at this path. */
  createdInPlan(path: string): boolean;
  readSignals(): Promise<SceneSignalsSnapshot>;
}

export const PLAN_PRUNE_INTERVAL_MS = 10 * 60 * 1000;

export interface ChangeCoordinatorOptions {
  /** Retention for accepted and rolled-back plans; 0 disables pruning. */
  planRetentionDays?: number;
  planPruneIntervalMs?: number;
  now?: () => number;
}

export class ChangeCoordinator {
  private readonly auditLog: OperationAuditEntry[] = [];
  private readonly lastPlanPruneAt = new Map<string, number>();
  private readonly planRetentionDays: number;
  private readonly planPruneIntervalMs: number;
  private readonly now: () => number;

  constructor(
    private readonly bridge: GodotBridge,
    private readonly auditStore: OperationAuditStore = new InMemoryOperationAuditStore(),
    private readonly leaseStore: ProjectLeaseStore = new InMemoryProjectLeaseStore(),
    private readonly planStore: ChangePlanStore = new InMemoryChangePlanStore(),
    options: ChangeCoordinatorOptions = {},
  ) {
    this.planRetentionDays = options.planRetentionDays
      ?? resolvePlanRetentionDays(process.env.GODOT_SAFE_CHANGE_PLAN_RETENTION_DAYS);
    this.planPruneIntervalMs = options.planPruneIntervalMs ?? PLAN_PRUNE_INTERVAL_MS;
    this.now = options.now ?? Date.now;
  }

  /**
   * Prunes expired plan records at most once per interval per project. Returns
   * null when pruning is disabled or throttled. Failures never affect callers.
   */
  async prunePlansIfDue(projectRoot: string): Promise<string[] | null> {
    if (this.planRetentionDays <= 0) {
      return null;
    }
    const now = this.now();
    const lastPruneAt = this.lastPlanPruneAt.get(projectRoot);
    if (lastPruneAt !== undefined && now - lastPruneAt < this.planPruneIntervalMs) {
      return null;
    }
    this.lastPlanPruneAt.set(projectRoot, now);
    try {
      const result = await this.planStore.prune(projectRoot, { retentionDays: this.planRetentionDays, now });
      return result.removedPlanIds;
    } catch (error) {
      console.warn(
        "godot-safe-change-mcp: plan retention pruning failed: "
          + (error instanceof Error ? error.message : String(error)),
      );
      return null;
    }
  }

  getProjectLeaseStore(): ProjectLeaseStore {
    return this.leaseStore;
  }

  async getContext(projectRootInput: string): Promise<EditorContext> {
    return this.bridge.getContext(await normalizeProjectRoot(projectRootInput));
  }

  async readResource(projectRootInput: string, resourcePath: string): Promise<ResourceSnapshot> {
    return this.bridge.readResource(await normalizeProjectRoot(projectRootInput), resourcePath);
  }

  async readScript(projectRootInput: string, scriptPath: string): Promise<ScriptSnapshot> {
    return this.bridge.readScript(await normalizeProjectRoot(projectRootInput), scriptPath);
  }

  async previewSceneChange(input: PreviewSceneChangeInput, requiredFileRevision?: string): Promise<ChangePlan> {
    return this.withAudit("preview", input.projectRoot, null, input, () =>
      this.previewSceneChangeInternal(input, requiredFileRevision),
    );
  }

  private async previewSceneChangeInternal(input: PreviewSceneChangeInput, requiredFileRevision?: string): Promise<ChangePlan> {
    const parsedInput = previewSceneChangeInputSchema.parse(input);
    const projectRoot = await normalizeProjectRoot(parsedInput.projectRoot);
    if (parsedInput.operations !== undefined) {
      return this.previewOperationBatch(projectRoot, parsedInput.reason, parsedInput.operations);
    }
    const operation = parsedInput.operation;
    if (operation === undefined) {
      throw new DomainError(ERROR_CODES.VALIDATION_FAILED, "Give exactly one of operation or operations.");
    }
    const isProjectSettingOperation = operation.kind === "project.setting.set";
    const context = isProjectSettingOperation
      ? await this.requireConnectedBridge(projectRoot)
      : await this.requireConnectedContext(projectRoot);
    const scenePath = context.currentScene.path ?? "";

    if (scenePath === "" && !isProjectSettingOperation) {
      throw new DomainError(
        ERROR_CODES.VALIDATION_FAILED,
        "A current scene is required before previewing a scene change.",
      );
    }
    const planId = await this.allocatePlanId(
      projectRoot,
      JSON.stringify({
        projectRoot,
        expectedRevision: context.revision,
        reason: parsedInput.reason,
        operation,
      }),
    );
    const described = await this.describeOperation(operation, {
      projectRoot,
      scenePath,
      nodes: context.currentScene.nodes,
      createdInPlan: () => false,
      readSignals: () => this.readSceneSignalsAt(projectRoot, scenePath, context.revision),
    });
    const plan = changePlanSchema.parse({
      schemaVersion: "0.2",
      planId,
      projectRoot,
      expectedRevision: described.expectedRevision ?? context.revision,
      expectedFileRevision: described.expectedFileRevision,
      mode: "preview",
      reason: parsedInput.reason,
      operations: [operation],
      diff: [described.diff],
    });

    if (requiredFileRevision !== undefined && plan.expectedFileRevision !== requiredFileRevision) {
      throw new DomainError(ERROR_CODES.REVISION_CONFLICT, "File changed while preparing the restore preview.");
    }
    await this.planStore.save(projectRoot, { plan, state: "preview" });
    if (context.capabilities?.reviewDock) await this.bridge.presentReview?.(plan);
    void this.prunePlansIfDue(projectRoot);
    return plan;
  }

  /**
   * Previews 2-10 scene operations as one all-or-nothing plan. Each operation is
   * validated against a model of the scene after the earlier operations, because
   * the editor scene itself must not change during preview.
   */
  private async previewOperationBatch(
    projectRoot: string,
    reason: string,
    operations: ChangeOperation[],
  ): Promise<ChangePlan> {
    operations.forEach((operation, operationIndex) => {
      if (!isBatchableOperation(operation)) {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "Only in-memory scene operations can be combined into one change plan; " +
            "preview " + operation.kind + " as its own plan.",
          { operationIndex, kind: operation.kind },
        );
      }
    });
    const context = await this.requireConnectedContext(projectRoot);
    const scenePath = context.currentScene.path ?? "";
    if (scenePath === "") {
      throw new DomainError(
        ERROR_CODES.VALIDATION_FAILED,
        "A current scene is required before previewing a scene change.",
      );
    }
    const maxOperationsPerPlan = context.capabilities?.maxOperationsPerPlan;
    if (maxOperationsPerPlan === undefined || maxOperationsPerPlan < operations.length) {
      throw new DomainError(
        ERROR_CODES.VALIDATION_FAILED,
        "The connected Godot plugin does not support plans with " + operations.length +
          " operations; update the editor plugin or preview the operations one plan at a time.",
        { operationCount: operations.length, maxOperationsPerPlan: maxOperationsPerPlan ?? null },
      );
    }

    const simulation = new SceneSimulation(context.currentScene.nodes);
    let baseSignals: SceneSignalsSnapshot | null = null;
    const diff: ChangeDiff[] = [];
    const expectedFileRevisions: (string | null)[] = [];
    for (const [operationIndex, operation] of operations.entries()) {
      try {
        simulation.assertVisible(referencedNodePaths(operation), operationIndex);
        if (operation.kind === "scene.connect_signal" || operation.kind === "scene.disconnect_signal") {
          simulation.assertSignalNodesKnown([operation.sourcePath, operation.targetPath], operationIndex);
        }
        const described = await this.describeOperation(operation, {
          projectRoot,
          scenePath,
          nodes: simulation.nodes,
          createdInPlan: (path) => (simulation.find(path)?.createdInPlan ?? null) !== null,
          readSignals: async () => {
            baseSignals ??= await this.readSceneSignalsAt(projectRoot, scenePath, context.revision);
            return simulation.signalSnapshot(baseSignals);
          },
        });
        diff.push({
          ...described.diff,
          summary: "#" + (operationIndex + 1) + "/" + operations.length + " " + described.diff.summary,
        });
        expectedFileRevisions.push(described.expectedFileRevision);
      } catch (error) {
        if (error instanceof DomainError && !error.message.startsWith("Operation #")) {
          const details =
            error.details !== null && typeof error.details === "object" && !Array.isArray(error.details)
              ? error.details
              : {};
          throw new DomainError(
            error.code,
            "Operation #" + (operationIndex + 1) + " (" + operation.kind + "): " + error.message,
            { ...details, operationIndex },
          );
        }
        throw error;
      }
      simulation.apply(operation, operationIndex);
    }

    const planId = await this.allocatePlanId(
      projectRoot,
      JSON.stringify({ projectRoot, expectedRevision: context.revision, reason, operations }),
    );
    const plan = changePlanSchema.parse({
      schemaVersion: "0.2",
      planId,
      projectRoot,
      expectedRevision: context.revision,
      expectedFileRevision: null,
      expectedFileRevisions,
      mode: "preview",
      reason,
      operations,
      diff,
    });

    await this.planStore.save(projectRoot, { plan, state: "preview" });
    if (context.capabilities?.reviewDock) await this.bridge.presentReview?.(plan);
    void this.prunePlansIfDue(projectRoot);
    return plan;
  }

  private async allocatePlanId(projectRoot: string, fingerprint: string): Promise<string> {
    const basePlanId = createHash("sha256").update(fingerprint).digest("hex").slice(0, 20);
    let planId = basePlanId;
    let collision = 1;
    while ((await this.planStore.load(projectRoot, planId)) !== null) {
      planId = basePlanId + "-" + collision;
      collision += 1;
    }
    return planId;
  }

  private async readSceneSignalsAt(
    projectRoot: string,
    scenePath: string,
    revision: string | null,
  ): Promise<SceneSignalsSnapshot> {
    const signalSnapshot = await this.bridge.readSceneSignals(projectRoot);
    if (signalSnapshot.path !== scenePath || signalSnapshot.revision !== revision) {
      throw new DomainError(
        ERROR_CODES.REVISION_CONFLICT,
        "The scene changed while reading its signal declarations.",
        { expectedRevision: revision, actualRevision: signalSnapshot.revision },
      );
    }
    return signalSnapshot;
  }

  /**
   * Validates one operation against a scene node list and builds its diff. A
   * single-operation preview passes the editor context; a multi-operation
   * preview passes the scene as modeled after the earlier operations.
   */
  private async describeOperation(
    operation: ChangeOperation,
    env: OperationPreviewEnvironment,
  ): Promise<{ diff: ChangeDiff; expectedFileRevision: string | null; expectedRevision?: string }> {
    const { projectRoot, scenePath } = env;
    let planExpectedRevision: string | undefined;
    let expectedFileRevision: string | null = null;
    let diff;
    if (operation.kind === "scene.create_node") {
      const target =
        operation.parentPath === "."
          ? scenePath + ":" + operation.nodeName
          : scenePath + ":" + operation.parentPath + "/" + operation.nodeName;
      diff = {
        kind: "scene.add_node" as const,
        target,
        summary:
          "Create " +
          operation.nodeType +
          " " +
          operation.nodeName +
          " under " +
          operation.parentPath +
          " in " +
          scenePath,
      };
    } else if (operation.kind === "scene.delete_node") {
      if (operation.nodePath === ".") {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "The current scene root cannot be deleted.",
          { nodePath: operation.nodePath },
        );
      }
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested scene node does not exist.",
          { nodePath: operation.nodePath },
        );
      }
      const deletedNodes = env.nodes
        .filter(
          (candidate) =>
            candidate.path === operation.nodePath || candidate.path.startsWith(operation.nodePath + "/"),
        )
        .map((candidate) => ({
          path: candidate.path,
          name: candidate.name,
          type: candidate.type,
          properties: structuredClone(candidate.properties),
        }));
      diff = {
        kind: "scene.delete_node" as const,
        target: scenePath + ":" + operation.nodePath,
        summary:
          "Delete " +
          node.type +
          " " +
          operation.nodePath +
          " and " +
          (deletedNodes.length - 1) +
          " descendant node(s) from " +
          scenePath,
        nodePath: operation.nodePath,
        deletedNodes,
      };
    } else if (operation.kind === "scene.reparent_node") {
      if (operation.nodePath === ".") {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "The current scene root cannot be reparented.",
          { nodePath: operation.nodePath },
        );
      }
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested scene node does not exist.",
          { nodePath: operation.nodePath },
        );
      }
      if (
        operation.newParentPath === operation.nodePath ||
        operation.newParentPath.startsWith(operation.nodePath + "/")
      ) {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "A scene node cannot be reparented beneath itself or one of its descendants.",
          { nodePath: operation.nodePath, newParentPath: operation.newParentPath },
        );
      }
      const newParent = env.nodes.find((candidate) => candidate.path === operation.newParentPath);
      if (newParent === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested new parent does not exist in the current scene.",
          { newParentPath: operation.newParentPath },
        );
      }
      const lastSeparator = operation.nodePath.lastIndexOf("/");
      const fromParentPath = lastSeparator < 0 ? "." : operation.nodePath.slice(0, lastSeparator);
      if (fromParentPath === operation.newParentPath) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The requested node is already a child of the new parent.",
          { nodePath: operation.nodePath, newParentPath: operation.newParentPath },
        );
      }
      const toNodePath = operation.newParentPath === "."
        ? node.name
        : operation.newParentPath + "/" + node.name;
      if (env.nodes.some((candidate) => candidate.path === toNodePath)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "A node with the same name already exists under the requested new parent.",
          { nodePath: toNodePath },
        );
      }
      const fromSiblings = env.nodes.filter((candidate) => {
        const separator = candidate.path.lastIndexOf("/");
        const candidateParentPath = separator < 0 ? "." : candidate.path.slice(0, separator);
        return candidate.path !== "." && candidateParentPath === fromParentPath;
      });
      const fromIndex = fromSiblings.findIndex((candidate) => candidate.path === operation.nodePath);
      if (fromIndex < 0) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The scene context does not contain the node's original sibling position.",
          { nodePath: operation.nodePath, fromParentPath },
        );
      }
      const toIndex = env.nodes.filter((candidate) => {
        const separator = candidate.path.lastIndexOf("/");
        const candidateParentPath = separator < 0 ? "." : candidate.path.slice(0, separator);
        return candidate.path !== "." && candidateParentPath === operation.newParentPath;
      }).length;
      diff = {
        kind: "scene.reparent_node" as const,
        target: scenePath + ":" + operation.nodePath,
        summary: "Move " + operation.nodePath + " under " + operation.newParentPath + " in " + scenePath,
        fromNodePath: operation.nodePath,
        toNodePath,
        fromParentPath,
        fromIndex,
        toParentPath: operation.newParentPath,
        toIndex,
        keepGlobalTransform: operation.keepGlobalTransform,
      };
    } else if (operation.kind === "scene.rename_node") {
      if (operation.nodePath === ".") {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "The current scene root cannot be renamed.",
          { nodePath: operation.nodePath },
        );
      }
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested scene node does not exist.",
          { nodePath: operation.nodePath },
        );
      }
      if (node.name === operation.newName) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The requested node already has that name.",
          { nodePath: operation.nodePath, newName: operation.newName },
        );
      }
      const lastSeparator = operation.nodePath.lastIndexOf("/");
      const parentPath = lastSeparator < 0 ? "." : operation.nodePath.slice(0, lastSeparator);
      const newNodePath = parentPath === "." ? operation.newName : parentPath + "/" + operation.newName;
      if (env.nodes.some((candidate) => candidate.path === newNodePath)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "A sibling node already uses the requested name.",
          { newNodePath },
        );
      }
      const affectedPaths = env.nodes
        .filter(
          (candidate) =>
            candidate.path === operation.nodePath || candidate.path.startsWith(operation.nodePath + "/"),
        )
        .map((candidate) => ({
          from: candidate.path,
          to: newNodePath + candidate.path.slice(operation.nodePath.length),
        }));
      diff = {
        kind: "scene.rename_node" as const,
        target: scenePath + ":" + operation.nodePath,
        summary: "Rename " + node.name + " to " + operation.newName + " in " + scenePath,
        nodePath: operation.nodePath,
        newNodePath,
        previousName: node.name,
        newName: operation.newName,
        affectedPaths,
      };
    } else if (operation.kind === "scene.duplicate_node") {
      if (operation.nodePath === ".") {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "The current scene root cannot be duplicated.",
          { nodePath: operation.nodePath },
        );
      }
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested source scene node does not exist.",
          { nodePath: operation.nodePath },
        );
      }
      if (
        operation.newParentPath === operation.nodePath ||
        operation.newParentPath.startsWith(operation.nodePath + "/")
      ) {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "A scene node cannot be duplicated beneath itself or one of its descendants.",
          { nodePath: operation.nodePath, newParentPath: operation.newParentPath },
        );
      }
      const newParent = env.nodes.find((candidate) => candidate.path === operation.newParentPath);
      if (newParent === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested duplicate parent does not exist in the current scene.",
          { newParentPath: operation.newParentPath },
        );
      }
      const targetPath = operation.newParentPath === "."
        ? operation.newName
        : operation.newParentPath + "/" + operation.newName;
      if (env.nodes.some((candidate) => candidate.path === targetPath)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "A node with the requested duplicate name already exists under the target parent.",
          { targetPath },
        );
      }
      const duplicatedNodes = env.nodes
        .filter(
          (candidate) =>
            candidate.path === operation.nodePath || candidate.path.startsWith(operation.nodePath + "/"),
        )
        .map((candidate) => ({
          from: candidate.path,
          to: targetPath + candidate.path.slice(operation.nodePath.length),
          name: candidate.name,
          type: candidate.type,
          properties: structuredClone(candidate.properties),
        }));
      diff = {
        kind: "scene.duplicate_node" as const,
        target: scenePath + ":" + targetPath,
        summary: "Duplicate " + operation.nodePath + " under " + operation.newParentPath + " as " + operation.newName + " in " + scenePath,
        sourcePath: operation.nodePath,
        newParentPath: operation.newParentPath,
        targetPath,
        newName: operation.newName,
        keepGlobalTransform: operation.keepGlobalTransform,
        duplicatedNodes,
      };
    } else if (operation.kind === "scene.instantiate_scene") {
      const parent = env.nodes.find((candidate) => candidate.path === operation.parentPath);
      if (parent === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested scene instance parent does not exist.",
          { parentPath: operation.parentPath },
        );
      }
      if (operation.scenePath === scenePath) {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "The current scene cannot be instantiated into itself.",
          { scenePath: operation.scenePath },
        );
      }
      const targetPath = operation.parentPath === "."
        ? operation.nodeName
        : operation.parentPath + "/" + operation.nodeName;
      if (env.nodes.some((candidate) => candidate.path === targetPath)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "A node with the requested instance name already exists under the target parent.",
          { targetPath },
        );
      }
      const snapshot = await this.bridge.readResource(projectRoot, operation.scenePath);
      expectedFileRevision = snapshot.revision;
      diff = {
        kind: "scene.instantiate_scene" as const,
        target: scenePath + ":" + targetPath,
        summary:
          "Instantiate " + operation.scenePath + " under " + operation.parentPath + " as " + operation.nodeName + " in " + scenePath,
        parentPath: operation.parentPath,
        scenePath: operation.scenePath,
        instancePath: targetPath,
        nodeName: operation.nodeName,
      };
    } else if (operation.kind === "scene.connect_signal") {
      const sourceNode = env.nodes.find((candidate) => candidate.path === operation.sourcePath);
      const targetNode = env.nodes.find((candidate) => candidate.path === operation.targetPath);
      if (sourceNode === undefined || targetNode === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The signal source and target nodes must exist in the current scene.",
          { sourcePath: operation.sourcePath, targetPath: operation.targetPath },
        );
      }
      const signalSnapshot = await env.readSignals();
      const sourceSignals = signalSnapshot.nodes.find((node) => node.nodePath === operation.sourcePath);
      const targetSignals = signalSnapshot.nodes.find((node) => node.nodePath === operation.targetPath);
      if (sourceSignals === undefined || !sourceSignals.signals.includes(operation.signalName)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested signal does not exist on the source node.",
          { sourcePath: operation.sourcePath, signalName: operation.signalName },
        );
      }
      if (targetSignals === undefined || !targetSignals.methods.includes(operation.methodName)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested target method does not exist on the target node.",
          { targetPath: operation.targetPath, methodName: operation.methodName },
        );
      }
      if (
        sourceSignals.connections.some(
          (connection) =>
            connection.signalName === operation.signalName &&
            connection.targetPath === operation.targetPath &&
            connection.methodName === operation.methodName,
        )
      ) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The requested signal connection already exists.",
          {
            sourcePath: operation.sourcePath,
            signalName: operation.signalName,
            targetPath: operation.targetPath,
            methodName: operation.methodName,
          },
        );
      }
      const targetMethod = operation.targetPath === "."
        ? "." + operation.methodName
        : operation.targetPath + "." + operation.methodName;
      diff = {
        kind: "scene.connect_signal" as const,
        target:
          scenePath + ":" + operation.sourcePath + "." + operation.signalName +
          " -> " + targetMethod,
        summary:
          "Connect " + operation.sourcePath + "." + operation.signalName +
          " to " + targetMethod + " in " + scenePath,
        sourcePath: operation.sourcePath,
        signalName: operation.signalName,
        targetPath: operation.targetPath,
        methodName: operation.methodName,
      };
    } else if (operation.kind === "scene.disconnect_signal") {
      const sourceNode = env.nodes.find((candidate) => candidate.path === operation.sourcePath);
      const targetNode = env.nodes.find((candidate) => candidate.path === operation.targetPath);
      if (sourceNode === undefined || targetNode === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The signal source and target nodes must exist in the current scene.",
          { sourcePath: operation.sourcePath, targetPath: operation.targetPath },
        );
      }
      const signalSnapshot = await env.readSignals();
      const sourceSignals = signalSnapshot.nodes.find((node) => node.nodePath === operation.sourcePath);
      const targetSignals = signalSnapshot.nodes.find((node) => node.nodePath === operation.targetPath);
      if (sourceSignals === undefined || !sourceSignals.signals.includes(operation.signalName)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested signal does not exist on the source node.",
          { sourcePath: operation.sourcePath, signalName: operation.signalName },
        );
      }
      if (targetSignals === undefined || !targetSignals.methods.includes(operation.methodName)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested target method does not exist on the target node.",
          { targetPath: operation.targetPath, methodName: operation.methodName },
        );
      }
      if (
        !sourceSignals.connections.some(
          (connection) =>
            connection.signalName === operation.signalName &&
            connection.targetPath === operation.targetPath &&
            connection.methodName === operation.methodName,
        )
      ) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The requested signal connection does not exist.",
          {
            sourcePath: operation.sourcePath,
            signalName: operation.signalName,
            targetPath: operation.targetPath,
            methodName: operation.methodName,
          },
        );
      }
      const targetMethod = operation.targetPath === "."
        ? "." + operation.methodName
        : operation.targetPath + "." + operation.methodName;
      diff = {
        kind: "scene.disconnect_signal" as const,
        target:
          scenePath + ":" + operation.sourcePath + "." + operation.signalName +
          " -> " + targetMethod,
        summary:
          "Disconnect " + operation.sourcePath + "." + operation.signalName +
          " from " + targetMethod + " in " + scenePath,
        sourcePath: operation.sourcePath,
        signalName: operation.signalName,
        targetPath: operation.targetPath,
        methodName: operation.methodName,
      };
    } else if (operation.kind === "scene.add_group") {
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The target node must exist in the current scene.",
          { nodePath: operation.nodePath },
        );
      }
      const groups = node.groups ?? [];
      if (groups.includes(operation.group)) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The node already belongs to the requested group.",
          { nodePath: operation.nodePath, group: operation.group },
        );
      }
      diff = {
        kind: "scene.add_group" as const,
        target: scenePath + ":" + operation.nodePath + ":" + operation.group,
        summary: "Add group " + operation.group + " to " + operation.nodePath + " in " + scenePath,
        nodePath: operation.nodePath,
        group: operation.group,
      };
    } else if (operation.kind === "scene.remove_group") {
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The target node must exist in the current scene.",
          { nodePath: operation.nodePath },
        );
      }
      const groups = node.groups ?? [];
      if (!groups.includes(operation.group)) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The node does not belong to the requested group.",
          { nodePath: operation.nodePath, group: operation.group },
        );
      }
      diff = {
        kind: "scene.remove_group" as const,
        target: scenePath + ":" + operation.nodePath + ":" + operation.group,
        summary: "Remove group " + operation.group + " from " + operation.nodePath + " in " + scenePath,
        nodePath: operation.nodePath,
        group: operation.group,
      };
    } else if (operation.kind === "scene.reorder_node") {
      if (operation.nodePath === ".") {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "The scene root cannot be reordered.",
          { nodePath: operation.nodePath },
        );
      }
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The target node must exist in the current scene.",
          { nodePath: operation.nodePath },
        );
      }
      const parentPath = operation.nodePath.split("/").slice(0, -1).join("/") || ".";
      const siblings = env.nodes.filter((candidate) => {
        const candidateParent =
          candidate.path === "." ? null : candidate.path.split("/").slice(0, -1).join("/") || ".";
        return candidateParent === parentPath;
      });
      const fromIndex = siblings.findIndex((candidate) => candidate.path === operation.nodePath);
      if (fromIndex < 0) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The target node must exist in the current scene.",
          { nodePath: operation.nodePath },
        );
      }
      if (operation.index >= siblings.length) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested index is outside the parent's child range.",
          { nodePath: operation.nodePath, index: operation.index, siblingCount: siblings.length },
        );
      }
      if (operation.index === fromIndex) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The node already occupies the requested index.",
          { nodePath: operation.nodePath, index: operation.index },
        );
      }
      diff = {
        kind: "scene.reorder_node" as const,
        target: scenePath + ":" + operation.nodePath,
        summary:
          "Reorder " + operation.nodePath + " from sibling index " + fromIndex + " to " +
          operation.index + " in " + scenePath,
        nodePath: operation.nodePath,
        fromIndex,
        toIndex: operation.index,
      };
    } else if (operation.kind === "scene.set_unique_name") {
      if (operation.nodePath === ".") {
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "The scene root cannot expose a unique name.",
          { nodePath: operation.nodePath },
        );
      }
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The target node must exist in the current scene.",
          { nodePath: operation.nodePath },
        );
      }
      const previous = node.uniqueNameInOwner ?? false;
      if (previous === operation.enabled) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The node already " + (operation.enabled ? "has" : "does not have") + " the unique name flag.",
          { nodePath: operation.nodePath },
        );
      }
      if (operation.enabled) {
        const collision = env.nodes.find(
          (candidate) =>
            candidate.path !== operation.nodePath &&
            candidate.name === node.name &&
            (candidate.uniqueNameInOwner ?? false),
        );
        if (collision !== undefined) {
          throw new DomainError(
            ERROR_CODES.OPERATION_REJECTED,
            "Another node already uses the unique name %" + node.name + ".",
            { name: node.name, collisionPath: collision.path },
          );
        }
      }
      diff = {
        kind: "scene.set_unique_name" as const,
        target: scenePath + ":" + operation.nodePath,
        summary:
          (operation.enabled ? "Enable the unique name %" : "Disable the unique name %") +
          node.name + " on " + operation.nodePath + " in " + scenePath,
        nodePath: operation.nodePath,
        enabled: operation.enabled,
        previous,
      };
    } else if (operation.kind === "scene.set_property") {
      const parsedOperation = sceneSetPropertySchema.parse(operation);
      const node = env.nodes.find((candidate) => candidate.path === parsedOperation.nodePath);
      const before = node?.properties[parsedOperation.property];
      if (node && node.path !== "." && parsedOperation.property === "size") {
        const parent = node.path.split("/").slice(0, -1).join("/") || ".";
        if (env.nodes.some((candidate) => candidate.path === parent && candidate.type === "VBoxContainer")) {
          throw new DomainError(ERROR_CODES.VALIDATION_FAILED, "The parent VBoxContainer controls this node's size.");
        }
      }
      // A node created earlier in the same plan has Godot's defaults, which the preview does not know.
      const beforeUnknown = node !== undefined && before === undefined && env.createdInPlan(node.path);
      if (
        node === undefined ||
        (before === undefined && !beforeUnknown) ||
        !this.nodeSupportsProperty(node.type, parsedOperation.property) ||
        (before !== undefined && !this.propertyValueMatches(parsedOperation.property, before))
      ) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested node property is not available with a supported value in the current scene context.",
          { nodePath: parsedOperation.nodePath, property: parsedOperation.property, nodeType: node?.type },
        );
      }
      diff = {
        kind: "scene.set_property" as const,
        target: scenePath + ":" + operation.nodePath + ":" + operation.property,
        summary: beforeUnknown
          ? "Set " + operation.property + " on " + operation.nodePath + " (created earlier in this plan) in " + scenePath
          : "Set " + operation.property + " on " + operation.nodePath + " in " + scenePath,
        property: operation.property,
        ...(beforeUnknown ? { createdInPlan: true as const } : { before }),
        after: operation.value,
      };
    } else if (operation.kind === "scene.attach_script") {
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested node is not available in the current scene context.",
          { nodePath: operation.nodePath },
        );
      }
      await this.bridge.readScript(projectRoot, operation.scriptPath);
      diff = {
        kind: "scene.attach_script" as const,
        target: scenePath + ":" + operation.nodePath + ":script",
        summary: "Attach " + operation.scriptPath + " to " + operation.nodePath + " in " + scenePath,
        scriptPath: operation.scriptPath,
      };
    } else if (operation.kind === "scene.detach_script") {
      const node = env.nodes.find((candidate) => candidate.path === operation.nodePath);
      if (node === undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested node is not available in the current scene context.",
          { nodePath: operation.nodePath },
        );
      }
      const scriptPath = node.properties.scriptPath;
      const parsedScriptPath = scriptPathSchema.safeParse(scriptPath);
      if (!parsedScriptPath.success) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested node does not have an existing project-local GDScript.",
          { nodePath: operation.nodePath },
        );
      }
      await this.bridge.readScript(projectRoot, parsedScriptPath.data);
      diff = {
        kind: "scene.detach_script" as const,
        target: scenePath + ":" + operation.nodePath + ":script",
        summary: "Detach " + parsedScriptPath.data + " from " + operation.nodePath + " in " + scenePath,
        nodePath: operation.nodePath,
        scriptPath: parsedScriptPath.data,
      };
    } else if (operation.kind === "checkpoint.restore") {
      if (!this.bridge.compareFiles) throw new DomainError(ERROR_CODES.OPERATION_REJECTED, "Update the editor plugin to use checkpoints.");
      const comparison = await this.bridge.compareFiles(projectRoot, operation.id);
      if (!comparison.changes.length) throw new DomainError(ERROR_CODES.OPERATION_REJECTED, "All files already match this checkpoint.");
      expectedFileRevision = comparison.revision;
      diff = { ...comparison, kind: operation.kind, target: operation.id,
        summary: `Restore ${comparison.changes.length} saved files on disk. Reload affected editor tabs after verifying.` };
    } else if (operation.kind === "scene.save") {
      if (operation.scenePath !== scenePath) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "scene.save only saves the scene that is currently open in the editor.",
          { scenePath: operation.scenePath, currentScenePath: scenePath },
        );
      }
      const snapshot = await this.bridge.readResource(projectRoot, operation.scenePath);
      expectedFileRevision = snapshot.revision;
      diff = {
        kind: "scene.save" as const,
        target: operation.scenePath,
        summary:
          "Save the editor's current in-memory state of " +
          operation.scenePath +
          " to disk, replacing the file's current content",
      };
    } else if (operation.kind === "resource.replace_reference") {
      const snapshot = await this.bridge.readResource(projectRoot, operation.resourcePath);
      const matchCount = snapshot.content.split(operation.from).length - 1;
      if (matchCount < 1) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The resource reference was not found in the target file.",
          { resourcePath: operation.resourcePath, from: operation.from },
        );
      }
      expectedFileRevision = snapshot.revision;
      diff = {
        kind: "resource.replace_reference" as const,
        target: operation.resourcePath,
        summary: "Replace " + operation.from + " with " + operation.to + " in " + operation.resourcePath,
        matchCount,
      };
    } else if (operation.kind === "project.input_action.add_key") {
      const snapshot = await this.bridge.readInputAction(projectRoot, operation.actionName);
      if (snapshot.events.some((event) => event.physicalKeycode === operation.physicalKeycode)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested physical key is already mapped to this input action.",
          { actionName: operation.actionName, physicalKeycode: operation.physicalKeycode },
        );
      }
      expectedFileRevision = snapshot.revision;
      const deadzone = operation.deadzone ?? snapshot.deadzone ?? 0.2;
      diff = {
        kind: "project.input_action.add_key" as const,
        target: "project.godot:input/" + operation.actionName,
        summary:
          "Add physical key " +
          operation.physicalKeycode +
          " to input action " +
          operation.actionName +
          " (deadzone " +
          deadzone +
          ")",
      };
    } else if (operation.kind === "project.input_action.remove_key") {
      const snapshot = await this.bridge.readInputAction(projectRoot, operation.actionName);
      const matchCount = snapshot.events.filter(
        (event) => event.type === "InputEventKey" && event.physicalKeycode === operation.physicalKeycode,
      ).length;
      if (!snapshot.exists || matchCount === 0) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested physical key is not mapped to this input action.",
          { actionName: operation.actionName, physicalKeycode: operation.physicalKeycode },
        );
      }
      if (matchCount !== 1) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The input action contains duplicate matching key events; refusing an ambiguous removal.",
          { actionName: operation.actionName, physicalKeycode: operation.physicalKeycode, matchCount },
        );
      }
      expectedFileRevision = snapshot.revision;
      diff = {
        kind: "project.input_action.remove_key" as const,
        target: "project.godot:input/" + operation.actionName,
        summary: "Remove physical key " + operation.physicalKeycode + " from input action " + operation.actionName,
      };
    } else if (operation.kind === "project.input_action.replace_key") {
      const snapshot = await this.bridge.readInputAction(projectRoot, operation.actionName);
      const matchingSourceEvents = snapshot.events.filter(
        (event) => event.type === "InputEventKey" && event.physicalKeycode === operation.fromPhysicalKeycode,
      );
      if (!snapshot.exists || matchingSourceEvents.length === 0) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The physical key to replace is not mapped to this input action.",
          { actionName: operation.actionName, physicalKeycode: operation.fromPhysicalKeycode },
        );
      }
      if (matchingSourceEvents.length !== 1 || matchingSourceEvents[0]?.keycode !== 0) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The source binding is ambiguous or also has a logical keycode; refusing to replace it.",
          { actionName: operation.actionName, physicalKeycode: operation.fromPhysicalKeycode },
        );
      }
      const targetMatches = snapshot.events.some(
        (event) =>
          event.type === "InputEventKey" &&
          (event.physicalKeycode === operation.toPhysicalKeycode || event.keycode === operation.toPhysicalKeycode),
      );
      if (targetMatches) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The target key is already mapped to this input action.",
          { actionName: operation.actionName, physicalKeycode: operation.toPhysicalKeycode },
        );
      }
      expectedFileRevision = snapshot.revision;
      diff = {
        kind: "project.input_action.replace_key" as const,
        target: "project.godot:input/" + operation.actionName,
        summary:
          "Replace physical key " +
          operation.fromPhysicalKeycode +
          " with " +
          operation.toPhysicalKeycode +
          " in input action " +
          operation.actionName,
      };
    } else if (operation.kind === "project.autoload.add") {
      const snapshot = await this.bridge.readAutoload(projectRoot, operation.name);
      if (snapshot.exists) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "An autoload with the requested name already exists.",
          { name: operation.name, scriptPath: snapshot.scriptPath },
        );
      }
      await this.bridge.readScript(projectRoot, operation.scriptPath);
      expectedFileRevision = snapshot.revision;
      diff = {
        kind: "project.autoload.add" as const,
        target: "project.godot:autoload/" + operation.name,
        summary: "Register " + operation.scriptPath + " as autoload " + operation.name,
        name: operation.name,
        scriptPath: operation.scriptPath,
      };
    } else if (operation.kind === "project.autoload.remove") {
      const snapshot = await this.bridge.readAutoload(projectRoot, operation.name);
      if (!snapshot.exists || snapshot.scriptPath === null) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested autoload does not exist.",
          { name: operation.name },
        );
      }
      expectedFileRevision = snapshot.revision;
      diff = {
        kind: "project.autoload.remove" as const,
        target: "project.godot:autoload/" + operation.name,
        summary: "Remove autoload " + operation.name + " (" + snapshot.scriptPath + ")",
        name: operation.name,
        previousScriptPath: snapshot.scriptPath,
      };
    } else if (operation.kind === "project.setting.set") {
      const parsedOperation = projectSettingSetSchema.parse(operation);
      const snapshot = projectSettingSnapshotSchema.parse(
        await this.bridge.readProjectSetting(projectRoot, parsedOperation.settingKey),
      );
      if (snapshot.settingKey !== parsedOperation.settingKey) {
        throw new DomainError(
          ERROR_CODES.BRIDGE_PROTOCOL_ERROR,
          "The bridge returned a project setting snapshot for the wrong key.",
          { expectedSettingKey: parsedOperation.settingKey, actualSettingKey: snapshot.settingKey },
        );
      }
      const effectiveSnapshotValue =
        snapshot.value === null
          ? projectSettingDefaultValue(parsedOperation.settingKey)
          : snapshot.value;
      if (effectiveSnapshotValue === parsedOperation.value) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The project setting already has the requested value.",
          { settingKey: parsedOperation.settingKey, value: parsedOperation.value },
        );
      }
      if (parsedOperation.settingKey === "application/run/main_scene" && !parsedOperation.value.startsWith("uid://")) {
        await this.bridge.readResource(projectRoot, parsedOperation.value);
      }
      expectedFileRevision = snapshot.revision;
      planExpectedRevision = snapshot.revision;
      diff = {
        kind: "project.setting.set" as const,
        target: "project.godot:" + parsedOperation.settingKey,
        summary:
          "Set project setting " + parsedOperation.settingKey + " from " +
          JSON.stringify(snapshot.value) + " to " + JSON.stringify(parsedOperation.value),
        settingKey: parsedOperation.settingKey,
        before: snapshot.value,
        after: parsedOperation.value,
      };
    } else if (operation.kind === "script.create_file") {
      let fileExists = true;
      try {
        await this.bridge.readScript(projectRoot, operation.scriptPath);
      } catch (error) {
        if (error instanceof DomainError && error.code === ERROR_CODES.PROJECT_NOT_FOUND) {
          fileExists = false;
        } else {
          throw error;
        }
      }
      if (fileExists) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The requested script already exists; use script.replace_range to edit it.",
          { scriptPath: operation.scriptPath },
        );
      }
      const lineCount = operation.content.split("\n").length;
      diff = {
        kind: "script.create_file" as const,
        target: operation.scriptPath,
        summary: "Create " + operation.scriptPath + " (" + lineCount + " lines)",
        scriptPath: operation.scriptPath,
        content: operation.content,
      };
    } else {
      const snapshot = await this.bridge.readScript(projectRoot, operation.scriptPath);
      const lines = snapshot.content.split("\n");
      if (operation.endLine > lines.length) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The script replacement range is outside the current file.",
          { scriptPath: operation.scriptPath, lineCount: lines.length },
        );
      }
      expectedFileRevision = snapshot.revision;
      diff = {
        kind: "script.replace_range" as const,
        target: operation.scriptPath + ":" + operation.startLine + "-" + operation.endLine,
        summary: "Replace lines " + operation.startLine + "-" + operation.endLine + " in " + operation.scriptPath,
        startLine: operation.startLine,
        endLine: operation.endLine,
        before: lines.slice(operation.startLine - 1, operation.endLine).join("\n"),
        after: operation.replacement,
      };
    }
    return { diff: changeDiffSchema.parse(diff), expectedFileRevision, expectedRevision: planExpectedRevision };
  }

  async confirmChange(input: ConfirmChangeInput): Promise<ConfirmedChange> {
    return this.withAudit("confirm", input.projectRoot, input.planId, input, () =>
      this.confirmChangeInternal(input),
    );
  }

  private async confirmChangeInternal(input: ConfirmChangeInput): Promise<ConfirmedChange> {
    const parsedInput = confirmChangeInputSchema.parse(input);
    const storedPlan = await this.requirePlan(parsedInput.planId, parsedInput.projectRoot);

    if (storedPlan.state === "applied" || storedPlan.state === "accepted") {
      throw new DomainError(
        ERROR_CODES.PLAN_ALREADY_APPLIED,
        "The change plan has already been applied.",
        { planId: parsedInput.planId },
      );
    }

    if (storedPlan.state === "rolled_back") {
      throw new DomainError(
        ERROR_CODES.PLAN_ALREADY_ROLLED_BACK,
        "The change plan has already been rolled back.",
        { planId: parsedInput.planId },
      );
    }

    if (parsedInput.expectedRevision !== storedPlan.plan.expectedRevision) {
      throw new DomainError(
        ERROR_CODES.REVISION_CONFLICT,
        "The confirmation revision does not match the preview revision.",
        {
          expectedRevision: storedPlan.plan.expectedRevision,
          actualRevision: parsedInput.expectedRevision,
        },
      );
    }

    await this.assertPlanRevision(storedPlan.plan);
    storedPlan.state = "confirmed";
    await this.planStore.save(storedPlan.plan.projectRoot, storedPlan);
    return {
      planId: storedPlan.plan.planId,
      status: "confirmed",
      expectedRevision: storedPlan.plan.expectedRevision,
    };
  }

  async applyChange(input: ApplyChangeInput): Promise<ChangeReport> {
    return this.withAudit("apply", input.projectRoot, input.planId, input, () =>
      this.applyChangeInternal(input),
    );
  }

  private async applyChangeInternal(input: ApplyChangeInput): Promise<ChangeReport> {
    const parsedInput = applyChangeInputSchema.parse(input);
    return this.withProjectLease(parsedInput.projectRoot, parsedInput.leaseId, () =>
      this.applyChangeCore(parsedInput),
    );
  }

  private async applyChangeCore(parsedInput: ApplyChangeInput): Promise<ChangeReport> {
    const storedPlan = await this.requirePlan(parsedInput.planId, parsedInput.projectRoot);

    if (storedPlan.state === "applied" || storedPlan.state === "accepted") {
      throw new DomainError(
        ERROR_CODES.PLAN_ALREADY_APPLIED,
        "The change plan has already been applied.",
        { planId: parsedInput.planId },
      );
    }

    if (storedPlan.state !== "confirmed") {
      throw new DomainError(
        ERROR_CODES.CONFIRMATION_REQUIRED,
        "The change plan must be explicitly confirmed before apply.",
        { planId: parsedInput.planId },
      );
    }

    const projectRoot = storedPlan.plan.projectRoot;
    const appliedStack = await this.planStore.readAppliedStack(projectRoot);
    const latestPlanId = appliedStack.at(-1);
    if (latestPlanId !== undefined) {
      const latestPlan = await this.planStore.load(projectRoot, latestPlanId);
      if (latestPlan?.recoveryRequired === true) {
        throw new DomainError(
          ERROR_CODES.PROJECT_BUSY,
          "The latest applied plan still requires recovery; roll it back before applying another plan.",
          { planId: latestPlanId, recoveryRequired: true },
        );
      }
    }
    if (appliedStack.length >= MAX_APPLIED_PLANS) {
      throw new DomainError(
        ERROR_CODES.OPERATION_REJECTED,
        "Too many applied plans are still rollbackable; accept or roll back earlier plans before applying another.",
        { appliedPlanCount: appliedStack.length, maxAppliedPlans: MAX_APPLIED_PLANS },
      );
    }

    await this.assertPlanRevision(storedPlan.plan);
    try {
      const report = await this.bridge.applyChange(projectRoot, {
        planId: storedPlan.plan.planId,
        expectedRevision: storedPlan.plan.expectedRevision,
        expectedFileRevision: storedPlan.plan.expectedFileRevision ?? undefined,
        // Only multi-operation plans carry this; older plugins reject unknown fields.
        ...(storedPlan.plan.expectedFileRevisions === undefined
          ? {}
          : { expectedFileRevisions: storedPlan.plan.expectedFileRevisions }),
        operations: storedPlan.plan.operations,
      });
      storedPlan.state = "applied";
      storedPlan.recoveryRequired = false;
      storedPlan.appliedRevision = report.revision;
      storedPlan.appliedFileRevision = report.fileRevision;
      storedPlan.appliedEditorSessionId = report.editorSessionId;
      await this.planStore.save(projectRoot, storedPlan);
      await this.planStore.writeAppliedStack(projectRoot, [...appliedStack, storedPlan.plan.planId]);
      return report;
    } catch (error) {
      if (storedPlan.plan.operations[0]?.kind === "project.setting.set") {
        await this.rememberProjectSettingRecovery(storedPlan, error);
      }
      throw error;
    }
  }

  async rollbackChange(input: ApplyChangeInput): Promise<RollbackReport> {
    return this.withAudit("rollback", input.projectRoot, input.planId, input, () =>
      this.rollbackChangeInternal(input),
    );
  }

  private async rollbackChangeInternal(input: ApplyChangeInput): Promise<RollbackReport> {
    const parsedInput = applyChangeInputSchema.parse(input);
    return this.withProjectLease(parsedInput.projectRoot, parsedInput.leaseId, () =>
      this.rollbackChangeCore(parsedInput),
    );
  }

  private async rollbackChangeCore(parsedInput: ApplyChangeInput): Promise<RollbackReport> {
    const storedPlan = await this.requirePlan(parsedInput.planId, parsedInput.projectRoot);

    if (storedPlan.state === "rolled_back") {
      throw new DomainError(
        ERROR_CODES.PLAN_ALREADY_ROLLED_BACK,
        "The change plan has already been rolled back.",
        { planId: parsedInput.planId },
      );
    }

    if (storedPlan.state === "accepted") {
      throw new DomainError(
        ERROR_CODES.OPERATION_REJECTED,
        "The change plan was accepted and can no longer be rolled back.",
        { planId: parsedInput.planId, state: storedPlan.state },
      );
    }

    if (storedPlan.state !== "applied" || storedPlan.appliedRevision === undefined) {
      throw new DomainError(
        ERROR_CODES.PLAN_NOT_APPLIED,
        "Only an applied change plan can be rolled back.",
        { planId: parsedInput.planId },
      );
    }

    const appliedStack = await this.planStore.readAppliedStack(storedPlan.plan.projectRoot);
    const latestAppliedPlanId = appliedStack.at(-1) ?? null;
    if (latestAppliedPlanId !== storedPlan.plan.planId) {
      throw new DomainError(
        ERROR_CODES.OPERATION_REJECTED,
        "Only the latest applied plan can be rolled back; roll back newer plans first.",
        { planId: parsedInput.planId, latestAppliedPlanId },
      );
    }

    const operation = storedPlan.plan.operations[0];
    const isProjectSettingOperation = operation.kind === "project.setting.set";
    const context = isProjectSettingOperation
      ? await this.requireConnectedBridge(storedPlan.plan.projectRoot)
      : await this.requireConnectedContext(storedPlan.plan.projectRoot);
    // Pending project-setting recovery is journaled by the plugin and survives a
    // restart, so only a plain applied plan loses its rollback state.
    if (
      storedPlan.appliedEditorSessionId !== undefined &&
      context.editorSessionId !== undefined &&
      context.editorSessionId !== storedPlan.appliedEditorSessionId &&
      !storedPlan.recoveryRequired
    ) {
      throw new DomainError(
        ERROR_CODES.EDITOR_SESSION_ENDED,
        "The plan was applied in an editor session that has ended, so the editor no longer holds its rollback state. " +
          "Accept it with accept_scene_change, or preview a new change plan that reverts it.",
        {
          planId: storedPlan.plan.planId,
          appliedEditorSessionId: storedPlan.appliedEditorSessionId,
          currentEditorSessionId: context.editorSessionId,
        },
      );
    }
    if (!isProjectSettingOperation && context.revision !== storedPlan.appliedRevision) {
      throw new DomainError(
        ERROR_CODES.REVISION_CONFLICT,
        "The editor changed after the plan was applied; refusing to undo another change.",
        {
          expectedRevision: storedPlan.appliedRevision,
          actualRevision: context.revision,
        },
      );
    }

    if (storedPlan.appliedFileRevision !== undefined && !storedPlan.recoveryRequired) {
      const snapshot = await this.readFileRevisionSnapshot(storedPlan.plan.projectRoot, operation);
      if (snapshot === null) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The applied file revision is only valid for file and project setting operations.",
        );
      }
      if (snapshot.revision !== storedPlan.appliedFileRevision) {
        throw new DomainError(
          ERROR_CODES.REVISION_CONFLICT,
          "The file changed after the plan was applied; refusing to overwrite it.",
          {
            expectedFileRevision: storedPlan.appliedFileRevision,
            actualFileRevision: snapshot.revision,
          },
        );
      }
    }

    let rollbackExpectedRevision = storedPlan.appliedRevision;
    let rollbackExpectedFileRevision = storedPlan.appliedFileRevision;
    if (isProjectSettingOperation && storedPlan.recoveryRequired) {
      const recoverySnapshot = await this.bridge.readProjectSetting(
        storedPlan.plan.projectRoot,
        operation.settingKey,
      );
      rollbackExpectedRevision = recoverySnapshot.revision;
      rollbackExpectedFileRevision = recoverySnapshot.revision;
      storedPlan.appliedRevision = recoverySnapshot.revision;
      storedPlan.appliedFileRevision = recoverySnapshot.revision;
    }

    try {
      const report = await this.bridge.rollbackChange(storedPlan.plan.projectRoot, {
        planId: storedPlan.plan.planId,
        expectedRevision: rollbackExpectedRevision,
        expectedFileRevision: rollbackExpectedFileRevision,
        // Older plugins reject unknown rollback fields, so only send what they produced.
        ...(storedPlan.appliedEditorSessionId === undefined
          ? {}
          : { editorSessionId: storedPlan.appliedEditorSessionId }),
      });
      storedPlan.state = "rolled_back";
      storedPlan.recoveryRequired = false;
      await this.planStore.save(storedPlan.plan.projectRoot, storedPlan);
      await this.planStore.writeAppliedStack(storedPlan.plan.projectRoot, appliedStack.slice(0, -1));
      return report;
    } catch (error) {
      if (operation.kind === "project.setting.set") {
        await this.rememberProjectSettingRecovery(storedPlan, error);
      }
      throw error;
    }
  }

  async acceptChange(input: ApplyChangeInput): Promise<AcceptReport> {
    return this.withAudit("accept", input.projectRoot, input.planId, input, () =>
      this.acceptChangeInternal(input),
    );
  }

  private async acceptChangeInternal(input: ApplyChangeInput): Promise<AcceptReport> {
    const parsedInput = applyChangeInputSchema.parse(input);
    return this.withProjectLease(parsedInput.projectRoot, parsedInput.leaseId, () =>
      this.acceptChangeCore(parsedInput),
    );
  }

  /**
   * Finalizes an applied plan together with every older applied plan, releasing
   * their rollback state in the editor so newer plans can continue stacking.
   */
  private async acceptChangeCore(parsedInput: ApplyChangeInput): Promise<AcceptReport> {
    const storedPlan = await this.requirePlan(parsedInput.planId, parsedInput.projectRoot);
    const planId = storedPlan.plan.planId;

    if (storedPlan.state === "accepted") {
      throw new DomainError(
        ERROR_CODES.OPERATION_REJECTED,
        "The change plan has already been accepted.",
        { planId, state: storedPlan.state },
      );
    }
    if (storedPlan.state !== "applied") {
      throw new DomainError(
        ERROR_CODES.PLAN_NOT_APPLIED,
        "Only an applied change plan can be accepted.",
        { planId, state: storedPlan.state },
      );
    }
    if (storedPlan.recoveryRequired === true) {
      throw new DomainError(
        ERROR_CODES.PROJECT_BUSY,
        "The change plan still requires recovery; roll it back instead of accepting it.",
        { planId, recoveryRequired: true },
      );
    }

    const projectRoot = storedPlan.plan.projectRoot;
    const appliedStack = await this.planStore.readAppliedStack(projectRoot);
    const index = appliedStack.indexOf(planId);
    const acceptedPlanIds = index === -1 ? [planId] : appliedStack.slice(0, index + 1);
    const remainingAppliedPlanIds = index === -1 ? appliedStack : appliedStack.slice(index + 1);

    const editorReport = await this.bridge.acceptChange(projectRoot, { planId });
    for (const acceptedPlanId of acceptedPlanIds) {
      const acceptedPlan =
        acceptedPlanId === planId ? storedPlan : await this.planStore.load(projectRoot, acceptedPlanId);
      if (acceptedPlan !== null && acceptedPlan.state === "applied") {
        acceptedPlan.state = "accepted";
        await this.planStore.save(projectRoot, acceptedPlan);
      }
    }
    await this.planStore.writeAppliedStack(projectRoot, remainingAppliedPlanIds);

    return {
      schemaVersion: "0.2",
      planId,
      status: "accepted",
      acceptedPlanIds,
      remainingAppliedPlanIds,
      editorReleasedPlanIds: editorReport.releasedPlanIds,
    };
  }

  async runCurrentScene(input: RunCurrentSceneInput): Promise<RunDiagnostics> {
    return this.withAudit("run", input.projectRoot, null, input, () =>
      this.runCurrentSceneInternal(input),
    );
  }

  private async runCurrentSceneInternal(input: RunCurrentSceneInput): Promise<RunDiagnostics> {
    const projectRoot = await normalizeProjectRoot(input.projectRoot);
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 10000, 100), 30000);
    await this.requireConnectedContext(projectRoot);
    const diagnostics = await this.bridge.runCurrentScene(projectRoot, timeoutMs);
    return this.associateDiagnostics(projectRoot, diagnostics);
  }

  async runPlaytest<T extends { runId: string; passed: boolean }>(
    projectRoot: string, scenePath: string, action: () => Promise<T>,
  ): Promise<T> {
    return this.withProjectLease(projectRoot, undefined, () =>
      this.withAudit("run", projectRoot, null, { scenePath, playtest: true }, action,
        ({ runId, passed }) => ({ runId, passed })),
    );
  }

  async runScene(input: RunSceneInput): Promise<RunDiagnostics> {
    return this.withAudit("run", input.projectRoot, null, input, () =>
      this.runSceneInternal(input),
    );
  }

  private async runSceneInternal(input: RunSceneInput): Promise<RunDiagnostics> {
    const parsedInput = runSceneInputSchema.parse(input);
    const projectRoot = await normalizeProjectRoot(parsedInput.projectRoot);
    const timeoutMs = Math.min(Math.max(parsedInput.timeoutMs ?? 10000, 100), 30000);
    await this.requireConnectedContext(projectRoot);
    const diagnostics = await this.bridge.runScene(
      projectRoot,
      parsedInput.scenePath,
      timeoutMs,
    );
    return this.associateDiagnostics(projectRoot, diagnostics);
  }

  async previewRepairFromDiagnostic(
    input: PreviewRepairFromDiagnosticInput,
  ): Promise<ChangePlan> {
    return this.withAudit("preview", input.projectRoot, null, input, async () => {
      const parsedInput = previewRepairFromDiagnosticInputSchema.parse(input);
      const repairHint = parsedInput.diagnostic.repairHint;
      if (repairHint === undefined) {
        throw new DomainError(
          ERROR_CODES.OPERATION_REJECTED,
          "The diagnostic does not contain a supported repair hint.",
        );
      }

      return this.previewSceneChangeInternal({
        projectRoot: parsedInput.projectRoot,
        reason: repairHint.reason,
        operation: {
          kind: repairHint.kind,
          parentPath: repairHint.parentPath,
          nodeName: repairHint.nodeName,
          nodeType: repairHint.nodeType,
        },
      });
    });
  }

  async getOperationHistory(input: OperationHistoryInput): Promise<OperationHistoryReport> {
    const parsedInput = operationHistoryInputSchema.parse(input);
    const projectRoot = await normalizeProjectRoot(parsedInput.projectRoot);
    return {
      schemaVersion: "0.1",
      projectRoot,
      operations: await this.auditStore.list(projectRoot, parsedInput.limit ?? 20),
    };
  }

  /**
   * Reports the applied plan stack (oldest first) with what currently blocks a
   * rollback. Read-only: it never takes the project lease or touches the editor
   * beyond reading its context, and it still answers when the editor is offline.
   */
  async listAppliedPlans(input: ListAppliedPlansInput): Promise<AppliedPlansReport> {
    const parsedInput = listAppliedPlansInputSchema.parse(input);
    const projectRoot = await normalizeProjectRoot(parsedInput.projectRoot);
    let currentEditorSessionId: string | null = null;
    let editorConnected = false;
    try {
      const context = await this.bridge.getContext(projectRoot);
      editorConnected = context.connection === "connected";
      currentEditorSessionId = editorConnected ? (context.editorSessionId ?? null) : null;
    } catch (error) {
      if (
        !(error instanceof DomainError) ||
        (error.code !== ERROR_CODES.EDITOR_UNAVAILABLE && error.code !== ERROR_CODES.BRIDGE_PROTOCOL_ERROR)
      ) {
        throw error;
      }
    }

    const stack = await this.planStore.readAppliedStack(projectRoot);
    const plans: AppliedPlanSummary[] = [];
    const missingPlanIds: string[] = [];
    for (const [index, planId] of stack.entries()) {
      const storedPlan = await this.planStore.load(projectRoot, planId);
      if (storedPlan === null) {
        missingPlanIds.push(planId);
        continue;
      }
      const recoveryRequired = storedPlan.recoveryRequired === true;
      const sessionEnded =
        storedPlan.appliedEditorSessionId !== undefined &&
        currentEditorSessionId !== null &&
        currentEditorSessionId !== storedPlan.appliedEditorSessionId;
      const blockedReason =
        index !== stack.length - 1
          ? ("not_latest" as const)
          : !editorConnected
            ? ("editor_unavailable" as const)
            : sessionEnded && !recoveryRequired
              ? ("editor_session_ended" as const)
              : null;
      plans.push({
        planId,
        reason: storedPlan.plan.reason,
        operationKind: storedPlan.plan.operations[0]?.kind ?? "unknown",
        operationCount: storedPlan.plan.operations.length,
        appliedRevision: storedPlan.appliedRevision ?? null,
        appliedEditorSessionId: storedPlan.appliedEditorSessionId ?? null,
        recoveryRequired,
        sessionEnded,
        rollbackAvailable: blockedReason === null,
        blockedReason,
      });
    }

    return {
      schemaVersion: "0.1",
      projectRoot,
      editorConnection: editorConnected ? "connected" : "disconnected",
      currentEditorSessionId,
      maxAppliedPlans: MAX_APPLIED_PLANS,
      latestPlanId: stack.at(-1) ?? null,
      plans,
      missingPlanIds,
    };
  }

  private async requireConnectedContext(projectRoot: string): Promise<EditorContext> {
    const context = await this.bridge.getContext(projectRoot);
    if (context.connection !== "connected" || context.revision === null) {
      throw new DomainError(
        ERROR_CODES.EDITOR_UNAVAILABLE,
        "The Godot EditorPlugin bridge is unavailable or has no revision.",
        { projectRoot },
      );
    }
    return context;
  }

  private async requireConnectedBridge(projectRoot: string): Promise<EditorContext> {
    const context = await this.bridge.getContext(projectRoot);
    if (context.connection !== "connected") {
      throw new DomainError(
        ERROR_CODES.EDITOR_UNAVAILABLE,
        "The Godot EditorPlugin bridge is unavailable.",
        { projectRoot },
      );
    }
    return context;
  }

  private async requirePlan(planId: string, projectRootInput: string): Promise<StoredPlan> {
    const projectRoot = await normalizeProjectRoot(projectRootInput);
    const storedPlan = isSafePlanId(planId) ? await this.planStore.load(projectRoot, planId) : null;
    if (storedPlan === null) {
      throw new DomainError(ERROR_CODES.PLAN_NOT_FOUND, "The change plan was not found.", {
        planId,
      });
    }
    return storedPlan;
  }

  private async rememberProjectSettingRecovery(storedPlan: StoredPlan, error: unknown): Promise<void> {
    if (!(error instanceof DomainError) || typeof error.details !== "object" || error.details === null) {
      return;
    }

    const details = error.details as Record<string, unknown>;
    if (details.recoveryRequired !== true) {
      return;
    }

    const currentRevision = details.currentRevision;
    storedPlan.state = "applied";
    storedPlan.recoveryRequired = true;
    if (typeof currentRevision === "string" && currentRevision.length > 0) {
      storedPlan.appliedRevision = currentRevision;
      storedPlan.appliedFileRevision = currentRevision;
    } else {
      // Keep the plan owned and recoverable even when an older bridge omits the
      // post-failure revision; rollback will refresh the setting snapshot first.
      storedPlan.appliedRevision = storedPlan.appliedRevision ?? storedPlan.plan.expectedRevision;
      storedPlan.appliedFileRevision = storedPlan.appliedFileRevision ?? storedPlan.plan.expectedFileRevision ?? undefined;
    }
    const projectRoot = storedPlan.plan.projectRoot;
    await this.planStore.save(projectRoot, storedPlan);
    const appliedStack = await this.planStore.readAppliedStack(projectRoot);
    if (!appliedStack.includes(storedPlan.plan.planId)) {
      await this.planStore.writeAppliedStack(projectRoot, [...appliedStack, storedPlan.plan.planId]);
    }
  }

  private async assertPlanRevision(plan: ChangePlan): Promise<void> {
    const operation = plan.operations[0];
    const isProjectSettingOperation = operation.kind === "project.setting.set";
    const context = isProjectSettingOperation
      ? await this.requireConnectedBridge(plan.projectRoot)
      : await this.requireConnectedContext(plan.projectRoot);
    if (!isProjectSettingOperation && context.revision !== plan.expectedRevision) {
      throw new DomainError(
        ERROR_CODES.REVISION_CONFLICT,
        "The Godot project changed after the plan was created.",
        {
          expectedRevision: plan.expectedRevision,
          actualRevision: context.revision,
        },
      );
    }

    // A multi-operation plan guards each operation's file; a single operation uses expectedFileRevision.
    const expectedFileRevisions = plan.expectedFileRevisions ?? [plan.expectedFileRevision];
    for (const [operationIndex, expectedFileRevision] of expectedFileRevisions.entries()) {
      const fileOperation = plan.operations[operationIndex];
      if (expectedFileRevision === null || fileOperation === undefined) {
        continue;
      }
      const snapshot = await this.readFileRevisionSnapshot(plan.projectRoot, fileOperation);
      if (snapshot === null) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "The plan file revision is only valid for file and project setting operations.",
        );
      }
      if (snapshot.revision !== expectedFileRevision) {
        throw new DomainError(
          ERROR_CODES.REVISION_CONFLICT,
          "The file changed after the plan was created.",
          {
            expectedFileRevision,
            actualFileRevision: snapshot.revision,
            ...(plan.expectedFileRevisions === undefined ? {} : { operationIndex }),
          },
        );
      }
    }
  }

  /**
   * Reads the snapshot whose revision guards a file-backed operation, or returns
   * null (without reading anything) for operations that carry no file revision.
   * Apply and rollback share this so a new file-backed kind is added in one place.
   */
  private async readFileRevisionSnapshot(
    projectRoot: string,
    operation: ChangeOperation,
  ): Promise<{ revision: string } | null> {
    switch (operation.kind) {
      case "checkpoint.restore":
        return this.bridge.compareFiles?.(projectRoot, operation.id) ?? null;
      case "script.replace_range":
      case "script.create_file":
        return this.bridge.readScript(projectRoot, operation.scriptPath);
      case "resource.replace_reference":
        return this.bridge.readResource(projectRoot, operation.resourcePath);
      case "scene.instantiate_scene":
      case "scene.save":
        return this.bridge.readResource(projectRoot, operation.scenePath);
      case "project.autoload.add":
      case "project.autoload.remove":
        return this.bridge.readAutoload(projectRoot, operation.name);
      case "project.setting.set":
        return this.bridge.readProjectSetting(projectRoot, operation.settingKey);
      case "project.input_action.add_key":
      case "project.input_action.remove_key":
      case "project.input_action.replace_key":
        return this.bridge.readInputAction(projectRoot, operation.actionName);
      default:
        return null;
    }
  }

  private nodeSupportsProperty(nodeType: string, property: string): boolean {
    if (property === "visible") {
      return ["Node2D", "Control", "Label", "Button", "VBoxContainer", "ColorRect"].includes(nodeType);
    }
    if (property === "position") {
      return nodeType === "Node2D";
    }
    if (property === "rotation_degrees" || property === "scale") {
      return nodeType === "Node2D";
    }
    if (property === "size") {
      return ["Control", "Label", "Button", "VBoxContainer", "ColorRect"].includes(nodeType);
    }
    if (property === "text") {
      return nodeType === "Label" || nodeType === "Button";
    }
    if (property === "color") {
      return nodeType === "ColorRect";
    }
    return false;
  }

  private propertyValueMatches(property: string, value: unknown): boolean {
    if (property === "visible") {
      return typeof value === "boolean";
    }
    if (property === "text") {
      return typeof value === "string" && value.length <= 10000;
    }
    if (property === "position" || property === "size") {
      if (!this.hasExactKeys(value, ["x", "y"])) {
        return false;
      }
      const point = value as { x: unknown; y: unknown };
      if (
        typeof point.x !== "number" ||
        !Number.isFinite(point.x) ||
        typeof point.y !== "number" ||
        !Number.isFinite(point.y)
      ) {
        return false;
      }
      const x = point.x;
      const y = point.y;
      if (property === "size") {
        return x >= 0 && x <= 1_000_000 && y >= 0 && y <= 1_000_000;
      }
      return x >= -1_000_000 && x <= 1_000_000 && y >= -1_000_000 && y <= 1_000_000;
    }
    if (property === "rotation_degrees") {
      return typeof value === "number" && Number.isFinite(value) && value >= -360_000 && value <= 360_000;
    }
    if (property === "scale") {
      if (!this.hasExactKeys(value, ["x", "y"])) {
        return false;
      }
      const scale = value as { x: unknown; y: unknown };
      return [scale.x, scale.y].every(
        (component) =>
          typeof component === "number" &&
          Number.isFinite(component) &&
          component >= -1_000 &&
          component <= 1_000,
      );
    }
    if (property === "color") {
      if (!this.hasExactKeys(value, ["r", "g", "b", "a"])) {
        return false;
      }
      const color = value as { r: unknown; g: unknown; b: unknown; a: unknown };
      return [color.r, color.g, color.b, color.a].every(
        (component) => typeof component === "number" && Number.isFinite(component) && component >= 0 && component <= 1,
      );
    }
    return false;
  }

  private hasExactKeys(value: unknown, keys: string[]): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }
    const actualKeys = Object.keys(value).sort();
    return actualKeys.length === keys.length && actualKeys.every((key, index) => key === [...keys].sort()[index]);
  }

  private associateDiagnostics(projectRoot: string, diagnostics: RunDiagnostics): RunDiagnostics {
    const recentMutation = this.auditLog.find(
      (operation) =>
        operation.projectRoot === projectRoot &&
        operation.status === "succeeded" &&
        (operation.kind === "apply" || operation.kind === "rollback"),
    );
    if (recentMutation === undefined) {
      return diagnostics;
    }

    const attachOperation = (entry: DiagnosticEntry): DiagnosticEntry =>
      entry.operationId === undefined
        ? { ...entry, operationId: recentMutation.operationId }
        : entry;
    return {
      ...diagnostics,
      warnings: diagnostics.warnings.map(attachOperation),
      errors: diagnostics.errors.map(attachOperation),
    };
  }

  private async withAudit<T>(
    kind: OperationKind,
    projectRootInput: string,
    planId: string | null,
    input: unknown,
    action: () => Promise<T>,
    summarize: (output: T) => unknown = (output) => output,
  ): Promise<T> {
    const entry: OperationAuditEntry = {
      operationId: randomUUID(),
      kind,
      status: "running",
      projectRoot: await normalizeProjectRoot(projectRootInput),
      planId,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      input,
    };
    this.auditLog.unshift(entry);
    await this.auditStore.append(entry);

    try {
      const output = await action();
      entry.status = "succeeded";
      entry.finishedAt = new Date().toISOString();
      entry.output = summarize(output);
      await this.auditStore.append(entry);
      return output;
    } catch (error) {
      entry.status = "failed";
      entry.finishedAt = new Date().toISOString();
      entry.error =
        error instanceof DomainError
          ? { code: error.code, message: error.message, details: error.details }
          : { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) };
      try {
        await this.auditStore.append(entry);
      } catch {
      }
      throw error;
    }
  }

  private async withProjectLease<T>(
    projectRootInput: string,
    leaseId: string | undefined,
    action: () => Promise<T>,
  ): Promise<T> {
    const projectRoot = await normalizeProjectRoot(projectRootInput);
    if (leaseId !== undefined) {
      await this.leaseStore.assert(projectRoot, leaseId);
      return action();
    }

    const lease = await this.leaseStore.acquire(
      projectRoot,
      "coordinator-" + process.pid + "-" + randomUUID(),
      30000,
    );
    try {
      return await action();
    } finally {
      await this.leaseStore.release(lease).catch(() => undefined);
    }
  }
}
