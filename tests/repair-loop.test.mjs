import test from "node:test";
import assert from "node:assert/strict";
import { runRepairLoop } from "../scripts/repair-loop.mjs";
function fixture() {
  const calls = [];
  const call = async (name) => {
    calls.push(name);
    if (name === "run_playtest")
      return {
        runId: "one",
        passed: false,
        repairPlan: { planId: "edit", diff: ["same"] },
      };
    if (name === "preview_scene_change") return { planId: "save" };
    if (name === "apply_scene_change") return { status: "applied" };
  };
  return {
    calls,
    call,
    test: { scenePath: "res://main.tscn" },
    approve: async () => true,
  };
}
test("declining the first diff never confirms or writes", async () => {
  const f = fixture();
  assert.equal(
    (await runRepairLoop({ ...f, approve: () => false })).status,
    "declined",
  );
  assert.deepEqual(f.calls, ["run_playtest"]);
});
test("repeated failure stops with reverse recovery order", async () => {
  const result = await runRepairLoop(fixture());
  assert.equal(result.status, "repeated_failure");
  assert.deepEqual(result.rollbackOrder, ["save", "edit"]);
});
test("repair budget hard stop and save decline retain recovery evidence", async () => {
  assert.equal(
    (await runRepairLoop({ ...fixture(), maxRepairs: 1 })).status,
    "limit",
  );
  await assert.rejects(
    runRepairLoop({ ...fixture(), maxRepairs: 4 }),
    RangeError,
  );
  assert.deepEqual(
    (await runRepairLoop({ ...fixture(), approve: (p) => p.planId === "edit" }))
      .rollbackOrder,
    ["edit"],
  );
});
