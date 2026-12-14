import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  doctor,
  dependencies,
  diagnose,
} from "../src/application/workbench.js";
import { DomainError } from "../src/domain/errors.js";
import { playtestSchema } from "../src/application/playtest.js";

test("doctor explains offline and incompatible setups", async () => {
  const result = await doctor(
    {
      assist: async () => {
        throw new DomainError("EDITOR_UNAVAILABLE", "offline");
      },
    },
    "/tmp",
    "1.7.0",
  );
  assert.match(result.fixes[0], /8765/);
  const stale = await doctor(
    {
      assist: async () => ({
        plugin: "1.6.0",
        engine: "4",
        display: "headless",
        scene: "",
        autoload: false,
        running: true,
        approval: false,
      }),
    },
    "/tmp",
    "1.7.0",
  );
  assert.equal(stale.compatible, false);
  assert.equal(stale.fixes.length, 5);
});
test("dependency graph records inheritance, node paths, instances and broken literal edges", async () => {
  const root = await mkdtemp(join(tmpdir(), "gsc-map-"));
  try {
    await writeFile(
      join(root, "a.gd"),
      'extends "res://base.gd"\nvar title = $Menu/Title\n# $Ignored',
    );
    await writeFile(
      join(root, "a.tscn"),
      '[ext_resource type="PackedScene" path="res://a.tscn" id="2"]\n[node name="A" instance=ExtResource("2")]',
    );
    const { edges } = await dependencies(root);
    assert.ok(edges.some((e) => e.kind === "extends" && e.missing));
    assert.ok(edges.some((e) => e.kind === "instance" && e.missing === false));
    assert.deepEqual(
      edges.filter((e) => e.kind === "node").map((e) => e.to),
      ["Menu/Title"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("runtime probes reject unbounded pixel and frame counts", () => {
  for (const step of [
    { action: "layout", width: 3840, height: 3840, paths: ["Title"] },
    { action: "profile", frames: 121 },
  ])
    assert.equal(
      playtestSchema.safeParse({ scenePath: "res://main.tscn", steps: [step] })
        .success,
      false,
    );
  assert.match(diagnose("profile"), /p95/);
});
