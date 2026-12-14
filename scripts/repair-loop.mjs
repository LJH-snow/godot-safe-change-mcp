/** Client-side loop. The caller must review each concrete preview, including saves. */
export async function runRepairLoop({
  call,
  test,
  approve,
  maxRepairs = 2,
  observe = async () => {},
}) {
  if (!Number.isInteger(maxRepairs) || maxRepairs < 1 || maxRepairs > 3)
    throw new RangeError("Expected 1–3 repairs");
  const applied = [],
    runs = [],
    seen = new Set();
  const finish = (status) => ({
    status,
    runs,
    rollbackOrder: [...applied].reverse(),
  });
  async function apply(plan) {
    if ((await approve(plan)) !== true) return false;
    const { planId, expectedRevision } = plan;
    await call("confirm_scene_change", { planId, expectedRevision });
    const result = await call("apply_scene_change", { planId });
    if (result.status !== "applied") throw Error("Apply did not complete");
    applied.push(planId);
    return true;
  }
  try {
    for (let n = 0; n <= maxRepairs; n++) {
      const report = await call("run_playtest", {
        ...test,
        previewRepair: n < maxRepairs,
      });
      runs.push({
        runId: report.runId,
        passed: report.passed,
        failure: report.failure,
      });
      await observe(report, n);
      if (report.passed) return finish("passed");
      if (n === maxRepairs) return finish("limit");
      const plan = report.repairPlan;
      if (!plan) return finish("manual_review");
      const key = JSON.stringify(plan.diff);
      if (seen.has(key)) return finish("repeated_failure");
      seen.add(key);
      if (!(await apply(plan))) return finish("declined");
      const save = await call("preview_scene_change", {
        reason: "Persist the reviewed repair for replay",
        operation: { kind: "scene.save", scenePath: test.scenePath },
      });
      if (!(await apply(save))) return finish("declined");
    }
  } catch (error) {
    throw Object.assign(error, { recovery: finish("interrupted") });
  }
}
