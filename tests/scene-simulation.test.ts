import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  SceneSimulation,
  isBatchableOperation,
  referencedNodePaths,
} from "../src/application/scene-simulation.js";
import { DomainError, ERROR_CODES } from "../src/domain/errors.js";
import type { SceneNode } from "../src/domain/contracts.js";

function baseNodes(): SceneNode[] {
  return [
    { path: ".", name: "Main", type: "Node2D", properties: { scriptPath: null } },
    { path: "A", name: "A", type: "Node2D", properties: { scriptPath: null, position: { x: 1, y: 2 } }, groups: ["g"] },
    { path: "A/Child", name: "Child", type: "Label", properties: { scriptPath: null, text: "hi" } },
    { path: "B", name: "B", type: "Node2D", properties: { scriptPath: null } },
  ];
}

const paths = (simulation: SceneSimulation) => simulation.nodes.map((node) => node.path);

describe("SceneSimulation", () => {
  test("adds created nodes as the parent's last child with unknown property values", () => {
    const simulation = new SceneSimulation(baseNodes());
    simulation.apply({ kind: "scene.create_node", parentPath: "A", nodeName: "New", nodeType: "Label" }, 0);
    assert.deepEqual(paths(simulation), [".", "A", "A/Child", "A/New", "B"]);
    const created = simulation.find("A/New");
    assert.equal(created?.createdInPlan, 0);
    assert.equal(created?.properties.text, undefined);

    simulation.apply({ kind: "scene.set_property", nodePath: "A/New", property: "text", value: "set" }, 1);
    assert.equal(simulation.find("A/New")?.properties.text, "set");
  });

  test("rewrites descendant paths for rename and reparent, and keeps pre-order", () => {
    const simulation = new SceneSimulation(baseNodes());
    simulation.apply({ kind: "scene.rename_node", nodePath: "A", newName: "Renamed" }, 0);
    assert.deepEqual(paths(simulation), [".", "Renamed", "Renamed/Child", "B"]);
    assert.equal(simulation.find("Renamed")?.name, "Renamed");
    assert.equal(simulation.find("Renamed/Child")?.originPath, "A/Child");

    simulation.apply(
      { kind: "scene.reparent_node", nodePath: "Renamed", newParentPath: "B", keepGlobalTransform: true },
      1,
    );
    assert.deepEqual(paths(simulation), [".", "B", "B/Renamed", "B/Renamed/Child"]);
  });

  test("reorders a subtree among its siblings and deletes subtrees", () => {
    const simulation = new SceneSimulation(baseNodes());
    simulation.apply({ kind: "scene.reorder_node", nodePath: "B", index: 0 }, 0);
    assert.deepEqual(paths(simulation), [".", "B", "A", "A/Child"]);
    simulation.apply({ kind: "scene.reorder_node", nodePath: "B", index: 1 }, 1);
    assert.deepEqual(paths(simulation), [".", "A", "A/Child", "B"]);
    simulation.apply({ kind: "scene.delete_node", nodePath: "A" }, 2);
    assert.deepEqual(paths(simulation), [".", "B"]);
  });

  test("duplicates a subtree with its properties and groups", () => {
    const simulation = new SceneSimulation(baseNodes());
    simulation.apply(
      { kind: "scene.duplicate_node", nodePath: "A", newParentPath: "B", newName: "Copy", keepGlobalTransform: false },
      0,
    );
    assert.deepEqual(paths(simulation), [".", "A", "A/Child", "B", "B/Copy", "B/Copy/Child"]);
    const copy = simulation.find("B/Copy");
    assert.equal(copy?.name, "Copy");
    assert.deepEqual(copy?.properties.position, { x: 1, y: 2 });
    assert.deepEqual(copy?.groups, ["g"]);
    assert.equal(copy?.originPath, null);
  });

  test("tracks scripts, groups and unique names", () => {
    const simulation = new SceneSimulation(baseNodes());
    simulation.apply({ kind: "scene.attach_script", nodePath: "B", scriptPath: "res://b.gd" }, 0);
    simulation.apply({ kind: "scene.add_group", nodePath: "B", group: "enemies" }, 1);
    simulation.apply({ kind: "scene.remove_group", nodePath: "A", group: "g" }, 2);
    simulation.apply({ kind: "scene.set_unique_name", nodePath: "B", enabled: true }, 3);
    const b = simulation.find("B");
    assert.equal(b?.properties.scriptPath, "res://b.gd");
    assert.equal(b?.scriptChanged, true);
    assert.deepEqual(b?.groups, ["enemies"]);
    assert.equal(b?.uniqueNameInOwner, true);
    assert.deepEqual(simulation.find("A")?.groups, []);
  });

  test("hides the children of a scene instanced earlier in the plan", () => {
    const simulation = new SceneSimulation(baseNodes());
    simulation.apply(
      { kind: "scene.instantiate_scene", parentPath: ".", scenePath: "res://enemy.tscn", nodeName: "Enemy" },
      0,
    );
    simulation.assertVisible(["A", "B"], 1);
    for (const path of ["Enemy", "Enemy/Sprite"]) {
      assert.throws(
        () => simulation.assertVisible([path], 1),
        (error: unknown) =>
          error instanceof DomainError &&
          error.code === ERROR_CODES.VALIDATION_FAILED &&
          (error.details as { operationIndex: number }).operationIndex === 1,
      );
    }
  });

  test("allows signal operations only on original, unmoved, unscripted nodes", () => {
    const simulation = new SceneSimulation(baseNodes());
    simulation.assertSignalNodesKnown(["A", "B"], 0);
    simulation.apply({ kind: "scene.create_node", parentPath: ".", nodeName: "C", nodeType: "Node2D" }, 0);
    simulation.apply({ kind: "scene.rename_node", nodePath: "A", newName: "Moved" }, 1);
    simulation.apply({ kind: "scene.attach_script", nodePath: "B", scriptPath: "res://b.gd" }, 2);
    for (const path of ["C", "Moved", "B"]) {
      assert.throws(
        () => simulation.assertSignalNodesKnown([path], 3),
        (error: unknown) => error instanceof DomainError && error.code === ERROR_CODES.VALIDATION_FAILED,
      );
    }
  });

  test("tracks connections made and removed earlier in the plan", () => {
    const simulation = new SceneSimulation(baseNodes());
    const base = {
      path: "res://main.tscn",
      revision: "revision-1",
      nodes: [
        { nodePath: "A", signals: ["ready"], methods: [], connections: [] },
        { nodePath: "B", signals: [], methods: ["on_ready"], connections: [] },
      ],
    };
    assert.deepEqual(simulation.signalSnapshot(base).nodes[0]?.connections, []);
    const connection = { sourcePath: "A", signalName: "ready", targetPath: "B", methodName: "on_ready" };
    simulation.apply({ kind: "scene.connect_signal", ...connection }, 0);
    assert.deepEqual(simulation.signalSnapshot(base).nodes[0]?.connections, [
      { signalName: "ready", targetPath: "B", methodName: "on_ready" },
    ]);
    simulation.apply({ kind: "scene.disconnect_signal", ...connection }, 1);
    assert.deepEqual(simulation.signalSnapshot(base).nodes[0]?.connections, []);
  });

  test("classifies batchable kinds and the node paths each operation references", () => {
    assert.equal(isBatchableOperation({ kind: "scene.create_node", parentPath: ".", nodeName: "N", nodeType: "Node" }), true);
    assert.equal(isBatchableOperation({ kind: "scene.save", scenePath: "res://main.tscn" }), false);
    assert.deepEqual(
      referencedNodePaths({ kind: "scene.reparent_node", nodePath: "A", newParentPath: "B", keepGlobalTransform: true }),
      ["A", "B"],
    );
    assert.deepEqual(referencedNodePaths({ kind: "scene.save", scenePath: "res://main.tscn" }), []);
  });
});
