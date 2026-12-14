import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  analyzeImpact,
  menuOperations,
  menuSchema,
} from "../src/application/assistance.js";
import {
  compareSamples,
  playtest,
  playtestSchema,
} from "../src/application/playtest.js";
import { Checkpoints } from "../src/application/checkpoints.js";
import { previewSceneChangeInputSchema } from "../src/domain/change-contracts.js";

test("menu compiles to a bounded scene plan even at the scene root", () => {
  const children = Array.from({ length: 4 }, (_, i) => ({
    type: "Button",
    name: "Button" + i,
    text: String(i),
  }));
  const input = { parentPath: ".", name: "Menu", children };
  const operations = menuOperations(menuSchema.parse(input));
  assert.equal(operations.length, 9);
  assert.deepEqual(operations[2], {
    kind: "scene.set_property",
    nodePath: "Menu/Button0",
    property: "text",
    value: "0",
  });
  previewSceneChangeInputSchema.parse({
    projectRoot: ".",
    reason: "menu",
    operations,
  });
  assert.throws(() =>
    menuSchema.parse({ ...input, children: [...children, children[0]] }),
  );
});

test("impact returns literal candidates with locations but excludes hidden paths, symlinks and partial names", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "impact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".godot"));
  await writeFile(path.join(root, ".godot", "private.gd"), "$Player");
  await writeFile(
    path.join(root, "a.gd"),
    '# $Player\n$PlayerTwo\nget_node("../Player")\n%Player',
  );
  await writeFile(
    path.join(root, "a.tres"),
    'tracks/0/path = NodePath("Player:visible")',
  );
  await symlink(path.join(root, "a.gd"), path.join(root, "skip.gd"));
  const report = await analyzeImpact(root, "Main/Player");
  assert.equal(report.hits.length, 3);
  assert.deepEqual(
    report.hits.filter((h) => h.path === "res://a.gd").map((h) => h.line),
    [3, 4],
  );
  assert.ok(report.hits.some((h) => h.category === "animation"));
});

test("script checkpoint survives service restart and rejects stale restore, wrong root and invalid ids", async (t) => {
  const state = await mkdtemp(path.join(tmpdir(), "checkpoint-"));
  t.after(() => rm(state, { recursive: true, force: true }));
  let content = "original\n";
  const changes = {
    async readScript(_root: string, path: string) {
      return { content, path, revision: String(content.length) };
    },
    async previewSceneChange() {
      throw new Error("Unexpected preview");
    },
  };
  const { id } = await new Checkpoints(changes, state).create(
    "first",
    "res://item.gd",
  );
  const store = new Checkpoints(changes, state);
  assert.equal((await store.list("first")).checkpoints.length, 1);
  assert.equal((await store.list("second")).checkpoints.length, 0);
  assert.equal((await store.compare("first", id)).changed, false);
  content = "later";
  await assert.rejects(store.preview("first", id, "9"), /Compare/);
  await assert.rejects(store.compare("second", id));
  await assert.rejects(store.delete("first", "../x"));
  await store.delete("first", id);
  assert.deepEqual(await store.list("first"), { checkpoints: [] });
});

test("playtest bounds and capture count are enforced before launch", () => {
  const scenePath = "res://main.tscn";
  for (const steps of [
    [],
    [{ action: "exec" }],
    [{ action: "wait_node", path: "../Button" }],
    Array(3).fill({ action: "capture" }),
    Array(21).fill({ action: "assert_node", path: "." }),
  ])
    assert.throws(() => playtestSchema.parse({ scenePath, steps }));
});

test("polling cannot attribute a report from a different game to this playtest", async () => {
  const requests: object[] = [];
  await assert.rejects(
    playtest(
      {
        async assist(_route, _root, args = {}) {
          requests.push(args);
          return { runId: requests.length === 1 ? "one" : "two", passed: true };
        },
      },
      "root",
      { scenePath: "res://main.tscn", steps: [{ action: "capture" }] },
    ),
    /run changed/,
  );
  assert.deepEqual(requests.at(-1), { runId: "one", stop: true });
});

test("pixel delta counts RGB pixels rather than channels", () => {
  const image = Buffer.alloc(3072);
  const before = image.toString("base64");
  image[0] = 255;
  image[1] = 24;
  image[3] = 8;
  assert.equal(
    compareSamples(before, image.toString("base64")).changedPixels,
    1,
  );
  assert.equal(compareSamples(before, before).meanChannelDelta, 0);
  assert.throws(() => compareSamples("x", before));
});

test("an incomplete report cannot pass a playtest", async () => {
  const bridge = {
    async assist() {
      return { runId: "one", passed: true, steps: [] };
    },
  };
  await assert.rejects(
    playtest(bridge, "root", {
      scenePath: "res://main.tscn",
      steps: [{ action: "assert_node", path: "." }],
    }),
    /every requested step/,
  );
});
