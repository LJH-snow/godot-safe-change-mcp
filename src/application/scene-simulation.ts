import { MAX_OPERATIONS_PER_PLAN, type ChangeOperation } from "../domain/change-contracts.js";
import type { SceneNode, SceneSignalsSnapshot } from "../domain/contracts.js";
import { DomainError, ERROR_CODES } from "../domain/errors.js";

export { MAX_OPERATIONS_PER_PLAN };

/** Scene operations that only change the editor's in-memory scene through UndoRedo. */
export const BATCHABLE_OPERATION_KINDS = [
  "scene.create_node",
  "scene.delete_node",
  "scene.rename_node",
  "scene.reparent_node",
  "scene.duplicate_node",
  "scene.reorder_node",
  "scene.instantiate_scene",
  "scene.set_property",
  "scene.attach_script",
  "scene.detach_script",
  "scene.connect_signal",
  "scene.disconnect_signal",
  "scene.add_group",
  "scene.remove_group",
  "scene.set_unique_name",
] as const satisfies readonly ChangeOperation["kind"][];

export type BatchableOperationKind = (typeof BATCHABLE_OPERATION_KINDS)[number];

export function isBatchableOperation(
  operation: ChangeOperation,
): operation is Extract<ChangeOperation, { kind: BatchableOperationKind }> {
  return (BATCHABLE_OPERATION_KINDS as readonly string[]).includes(operation.kind);
}

/**
 * A scene node as a multi-operation preview models it after the earlier
 * operations of the same plan.
 */
export interface SimulatedNode extends SceneNode {
  /** Path in the editor context the plan was previewed against; null for nodes the plan adds. */
  originPath: string | null;
  /** Index of the operation that created this node, so its property values are not known. */
  createdInPlan: number | null;
  /** Instanced scene root whose children the preview cannot see. */
  opaque: boolean;
  /** Its script changed earlier in the plan, so its signals and methods are not known. */
  scriptChanged: boolean;
}

export interface SimulatedConnection {
  sourcePath: string;
  signalName: string;
  targetPath: string;
  methodName: string;
}

/** Scene node paths an operation reads or writes, as the simulation needs to check them. */
export function referencedNodePaths(operation: ChangeOperation): string[] {
  switch (operation.kind) {
    case "scene.create_node":
    case "scene.instantiate_scene":
      return [operation.parentPath];
    case "scene.reparent_node":
    case "scene.duplicate_node":
      return [operation.nodePath, operation.newParentPath];
    case "scene.connect_signal":
    case "scene.disconnect_signal":
      return [operation.sourcePath, operation.targetPath];
    case "scene.delete_node":
    case "scene.rename_node":
    case "scene.reorder_node":
    case "scene.set_property":
    case "scene.attach_script":
    case "scene.detach_script":
    case "scene.add_group":
    case "scene.remove_group":
    case "scene.set_unique_name":
      return [operation.nodePath];
    default:
      return [];
  }
}

export function parentPathOf(path: string): string {
  const separator = path.lastIndexOf("/");
  return separator < 0 ? "." : path.slice(0, separator);
}

export function childPathOf(parentPath: string, name: string): string {
  return parentPath === "." ? name : parentPath + "/" + name;
}

function isSameOrUnder(path: string, ancestor: string): boolean {
  if (ancestor === ".") {
    return true;
  }
  return path === ancestor || path.startsWith(ancestor + "/");
}

/**
 * Pure model of the current scene that a multi-operation preview advances one
 * operation at a time, so later operations validate against the nodes earlier
 * operations add, move or remove. Apply still validates every operation against
 * the live editor scene; the model only has to be conservative.
 */
export class SceneSimulation {
  readonly nodes: SimulatedNode[];
  private connections: SimulatedConnection[] | null = null;

  constructor(nodes: readonly SceneNode[]) {
    this.nodes = nodes.map((node) => ({
      ...structuredClone(node),
      originPath: node.path,
      createdInPlan: null,
      opaque: false,
      scriptChanged: false,
    }));
  }

  find(path: string): SimulatedNode | undefined {
    return this.nodes.find((node) => node.path === path);
  }

  /**
   * Rejects an operation that reaches into an instanced scene added by an
   * earlier operation of the same plan: the preview cannot see its children.
   */
  assertVisible(paths: readonly string[], operationIndex: number): void {
    for (const path of paths) {
      const opaqueRoot = this.nodes.find(
        (node) => node.opaque && (path === node.path || path.startsWith(node.path + "/")),
      );
      if (opaqueRoot !== undefined) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "Operation #" + (operationIndex + 1) + " references a scene instanced earlier in the same plan; " +
            "its nodes are only known after apply, so preview that operation as a separate plan.",
          { operationIndex, nodePath: path, instancePath: opaqueRoot.path },
        );
      }
    }
  }

  /**
   * Signal operations validate against the signal snapshot read before the
   * plan, so their nodes must still be the original, unmoved, unscripted nodes.
   */
  assertSignalNodesKnown(paths: readonly string[], operationIndex: number): void {
    for (const path of paths) {
      const node = this.find(path);
      if (node !== undefined && (node.originPath !== path || node.scriptChanged)) {
        throw new DomainError(
          ERROR_CODES.VALIDATION_FAILED,
          "Operation #" + (operationIndex + 1) + " connects or disconnects a signal on a node that an earlier " +
            "operation of the same plan added, moved, renamed or re-scripted; preview it as a separate plan.",
          { operationIndex, nodePath: path },
        );
      }
    }
  }

  /** Signal snapshot narrowed to what the earlier operations of the plan changed. */
  signalSnapshot(base: SceneSignalsSnapshot): SceneSignalsSnapshot {
    const connections = this.connectionsFrom(base);
    return {
      ...base,
      nodes: base.nodes.map((node) => ({
        ...node,
        connections: connections
          .filter((connection) => connection.sourcePath === node.nodePath)
          .map((connection) => ({
            signalName: connection.signalName,
            targetPath: connection.targetPath,
            methodName: connection.methodName,
          })),
      })),
    };
  }

  private connectionsFrom(base: SceneSignalsSnapshot): SimulatedConnection[] {
    if (this.connections === null) {
      this.connections = base.nodes.flatMap((node) =>
        node.connections.map((connection) => ({
          sourcePath: node.nodePath,
          signalName: connection.signalName,
          targetPath: connection.targetPath,
          methodName: connection.methodName,
        })),
      );
    }
    return this.connections;
  }

  /** Advances the model past an operation the preview already validated. */
  apply(operation: ChangeOperation, operationIndex: number): void {
    switch (operation.kind) {
      case "scene.create_node":
        this.insertLastChild(operation.parentPath, [
          this.newNode(childPathOf(operation.parentPath, operation.nodeName), operation.nodeName, operation.nodeType, operationIndex),
        ]);
        return;
      case "scene.instantiate_scene": {
        const node = this.newNode(
          childPathOf(operation.parentPath, operation.nodeName),
          operation.nodeName,
          "PackedScene",
          operationIndex,
        );
        node.opaque = true;
        this.insertLastChild(operation.parentPath, [node]);
        return;
      }
      case "scene.delete_node":
        this.removeSubtree(operation.nodePath);
        return;
      case "scene.rename_node": {
        const newPath = childPathOf(parentPathOf(operation.nodePath), operation.newName);
        for (const node of this.subtree(operation.nodePath)) {
          node.path = newPath + node.path.slice(operation.nodePath.length);
        }
        const renamed = this.find(newPath);
        if (renamed !== undefined) {
          renamed.name = operation.newName;
        }
        return;
      }
      case "scene.reparent_node": {
        const moved = this.removeSubtree(operation.nodePath);
        const name = moved[0]?.name ?? "";
        const newPath = childPathOf(operation.newParentPath, name);
        for (const node of moved) {
          node.path = newPath + node.path.slice(operation.nodePath.length);
        }
        this.insertLastChild(operation.newParentPath, moved);
        return;
      }
      case "scene.duplicate_node": {
        const targetPath = childPathOf(operation.newParentPath, operation.newName);
        const copies = this.subtree(operation.nodePath).map((node) => ({
          ...structuredClone(node),
          path: targetPath + node.path.slice(operation.nodePath.length),
          originPath: null,
        }));
        if (copies[0] !== undefined) {
          copies[0].name = operation.newName;
        }
        this.insertLastChild(operation.newParentPath, copies);
        return;
      }
      case "scene.reorder_node": {
        const parentPath = parentPathOf(operation.nodePath);
        const moved = this.removeSubtree(operation.nodePath);
        const siblings = this.children(parentPath);
        const before = siblings[operation.index];
        if (before === undefined) {
          this.insertLastChild(parentPath, moved);
        } else {
          this.nodes.splice(this.nodes.indexOf(before), 0, ...moved);
        }
        return;
      }
      case "scene.set_property": {
        const node = this.find(operation.nodePath);
        if (node !== undefined) {
          node.properties[operation.property] = structuredClone(operation.value);
        }
        return;
      }
      case "scene.attach_script":
      case "scene.detach_script": {
        const node = this.find(operation.nodePath);
        if (node !== undefined) {
          node.properties.scriptPath = operation.kind === "scene.attach_script" ? operation.scriptPath : null;
          node.scriptChanged = true;
        }
        return;
      }
      case "scene.add_group":
      case "scene.remove_group": {
        const node = this.find(operation.nodePath);
        if (node !== undefined) {
          const groups = (node.groups ?? []).filter((group) => group !== operation.group);
          node.groups = operation.kind === "scene.add_group" ? [...groups, operation.group] : groups;
        }
        return;
      }
      case "scene.set_unique_name": {
        const node = this.find(operation.nodePath);
        if (node !== undefined) {
          node.uniqueNameInOwner = operation.enabled;
        }
        return;
      }
      case "scene.connect_signal":
        this.connections?.push({
          sourcePath: operation.sourcePath,
          signalName: operation.signalName,
          targetPath: operation.targetPath,
          methodName: operation.methodName,
        });
        return;
      case "scene.disconnect_signal":
        if (this.connections !== null) {
          this.connections = this.connections.filter(
            (connection) =>
              !(
                connection.sourcePath === operation.sourcePath &&
                connection.signalName === operation.signalName &&
                connection.targetPath === operation.targetPath &&
                connection.methodName === operation.methodName
              ),
          );
        }
        return;
      default:
        throw new DomainError(
          ERROR_CODES.UNSAFE_OPERATION,
          "Only scene operations can be combined into one change plan.",
          { operationIndex, kind: operation.kind },
        );
    }
  }

  private newNode(path: string, name: string, type: string, operationIndex: number): SimulatedNode {
    return {
      path,
      name,
      type,
      properties: { scriptPath: null },
      groups: [],
      uniqueNameInOwner: false,
      originPath: null,
      createdInPlan: operationIndex,
      opaque: false,
      scriptChanged: false,
    };
  }

  private subtree(path: string): SimulatedNode[] {
    return this.nodes.filter((node) => node.path !== "." && isSameOrUnder(node.path, path));
  }

  private children(parentPath: string): SimulatedNode[] {
    return this.nodes.filter((node) => node.path !== "." && parentPathOf(node.path) === parentPath);
  }

  private removeSubtree(path: string): SimulatedNode[] {
    const removed = this.subtree(path);
    for (const node of removed) {
      this.nodes.splice(this.nodes.indexOf(node), 1);
    }
    return removed;
  }

  /** Inserts nodes in pre-order after the parent's last descendant, as Godot's add_child does. */
  private insertLastChild(parentPath: string, nodes: SimulatedNode[]): void {
    let insertAt = -1;
    this.nodes.forEach((node, index) => {
      if (isSameOrUnder(node.path, parentPath)) {
        insertAt = index;
      }
    });
    this.nodes.splice(insertAt + 1, 0, ...nodes);
  }
}
