import { doctor, dependencies, diagnose } from "../application/workbench.js";
import type { TaskCoordinator } from "../application/task-coordinator.js";
import { taskIdSchema } from "../domain/task-contracts.js";
import { FileTaskStore } from "../infrastructure/task-store.js";
import type { MCPServer } from "mcp-use";
import { z } from "zod";
import {
  analyzeImpact,
  menuOperations,
  menuSchema,
} from "../application/assistance.js";
import { Checkpoints } from "../application/checkpoints.js";
import {
  compareSamples,
  playtest,
  playtestSchema,
  sampleSchema,
} from "../application/playtest.js";
import type { ChangeCoordinator } from "../application/change-coordinator.js";
import type { HttpGodotBridge } from "../infrastructure/http-godot-bridge.js";
import { normalizeProjectRoot } from "../infrastructure/project-root.js";
import {
  type ChangePlan,
  changePlanSchema,
  checkpointIdSchema,
  scenePathSchema,
  scenePropertyAssertionSchema,
  nodeNameSchema,
  nodePathSchema,
  scriptPathSchema,
} from "../domain/change-contracts.js";
import { runDiagnosticsSchema } from "../domain/contracts.js";
import { DomainError, ERROR_CODES } from "../domain/errors.js";
import { toolError } from "./tool-errors.js";

export function registerAssistance(
  server: MCPServer,
  changes: ChangeCoordinator,
  bridge: HttpGodotBridge,
  tasks: TaskCoordinator,
  version: string,
) {
  const checkpoints = new Checkpoints(changes);
  const base = z.object({ projectRoot: z.string().min(1) });
  const checkpoint = base.extend({ id: z.uuid() });
  function tool<T extends z.ZodObject>(
    name: string,
    description: string,
    inputSchema: T,
    readOnlyHint: boolean,
    execute: (input: z.output<T>) => Promise<object>,
  ) {
    return server.tool(
      {
        name,
        description,
        inputSchema,
        annotations: {
          readOnlyHint,
          destructiveHint: !readOnlyHint,
          idempotentHint: readOnlyHint,
          openWorldHint: false,
        },
      },
      async (input: unknown) => {
        try {
          const parsed = inputSchema.parse(input);
          if (typeof parsed.projectRoot === "string")
            Object.assign(parsed, {
              projectRoot: await normalizeProjectRoot(parsed.projectRoot),
            });
          const report = await execute(parsed);
          const images: {
            type: "image";
            data: string;
            mimeType: "image/png";
          }[] = [];
          const text = JSON.stringify(report, (key, value) => {
            if (key === "png" && typeof value === "string") {
              images.push({
                type: "image",
                data: value,
                mimeType: "image/png",
              });
              return undefined;
            }
            return value;
          });
          return {
            content: [{ type: "text" as const, text }, ...images],
            structuredContent: JSON.parse(text),
          };
        } catch (error) {
          return toolError(error);
        }
      },
    );
  }
  tool(
    "project_doctor",
    "Check the live plugin, version, editor, display and replay setup. Returns targeted fixes.",
    base,
    true,
    (i) => doctor(bridge, i.projectRoot, version),
  );
  tool(
    "project_dependencies",
    "Map literal resource, scene, inheritance, signal and node references with source locations.",
    base,
    true,
    (i) => dependencies(i.projectRoot),
  );
  tool(
    "preview_safe_rename",
    "Check static references before previewing a leaf rename. Reject ambiguous or incomplete scans. Dynamic references need manual review.",
    base.extend({ nodePath: nodePathSchema, newName: nodeNameSchema }),
    false,
    async (i) => {
      const ctx = await changes.getContext(i.projectRoot);
      const graph = await dependencies(i.projectRoot);
      const hits = await analyzeImpact(i.projectRoot, i.nodePath);
      const declarations = graph.nodes.filter(
        (n) => n.scene === ctx.currentScene.path && n.path === i.nodePath,
      );
      const references = hits.hits.filter(
        (h) =>
          !declarations.some((d) => d.scene === h.path && h.line === d.line),
      );
      if (
        i.nodePath === "." ||
        graph.truncated ||
        graph.skipped ||
        hits.skipped ||
        hits.truncated ||
        declarations.length !== 1 ||
        references.length ||
        ctx.currentScene.nodes.some((n) => n.path.startsWith(i.nodePath + "/"))
      )
        return {
          blocked: true,
          references,
          reason:
            "Review references, descendants and scan coverage before renaming a saved leaf.",
          coverage: graph.coverage,
        };
      const plan = await changes.previewSceneChange({
        projectRoot: i.projectRoot,
        reason: "Rename reviewed leaf " + i.nodePath,
        operation: {
          kind: "scene.rename_node",
          nodePath: i.nodePath,
          newName: i.newName,
        },
      });
      if (plan.expectedRevision !== ctx.revision)
        throw new DomainError(
          ERROR_CODES.REVISION_CONFLICT,
          "Scene changed during reference scan.",
        );
      return { blocked: false, plan, coverage: graph.coverage };
    },
  );
  tool(
    "plan_feature",
    "Create a resumable task from a title and ordered scene acceptance checks. Advance separately.",
    base.extend({
      title: z.string().min(1).max(200),
      scenePath: scenePathSchema,
      checks: z
        .array(
          z.object({
            nodePath: nodePathSchema,
            expectedProperties: z
              .array(scenePropertyAssertionSchema)
              .min(1)
              .max(5)
              .optional(),
          }),
        )
        .min(1)
        .max(19),
    }),
    false,
    (i) =>
      tasks.createTask({
        projectRoot: i.projectRoot,
        title: i.title,
        steps: [
          ...i.checks.map((check, index) => ({
            kind: "verify_scene_state" as const,
            stepId: "check-" + index,
            ...check,
          })),
          { kind: "run_scene", stepId: "run", scenePath: i.scenePath },
        ],
      }),
  );
  tool(
    "generate_task_report",
    "Read persisted task progress, history and recovery options.",
    base.extend({ taskId: taskIdSchema }),
    true,
    async (i) => {
      const task = await tasks.getTask(i);
      return {
        taskId: task.taskId,
        title: task.title,
        status: task.status,
        passed: task.steps.filter((step) => step.status === "succeeded").length,
        steps: task.steps.map(({ kind, status, stepId }) => ({
          kind,
          status,
          stepId,
        })),
        timeline: task.timeline.map(({ status, stepId }) => ({
          status,
          stepId,
        })),
      };
    },
  );
  tool(
    "list_tasks",
    "Find recent saved tasks for inspection and resumption after a restart.",
    base,
    true,
    async (i) => ({ tasks: await new FileTaskStore().recent(i.projectRoot) }),
  );
  tool(
    "analyze_change_impact",
    "Find candidate GDScript, scene and animation references by node name. Dynamic paths are not covered.",
    base.extend({ nodePath: nodePathSchema }),
    true,
    (i) => analyzeImpact(i.projectRoot, i.nodePath),
  );
  tool(
    "preview_ui_menu",
    "Preview a vertical menu with up to four buttons or labels. Confirm and apply separately.",
    base.extend({ menu: menuSchema }),
    false,
    (i) =>
      changes.previewSceneChange({
        projectRoot: i.projectRoot,
        reason: `Create menu ${i.menu.name}`,
        operations: menuOperations(i.menu),
      }),
  );
  tool(
    "sync_editor_review",
    "Read the current Godot dock decision. Only confirm a matching approved preview or roll back the exact requested latest plan when explicitly supplied. Never applies.",
    base.extend({
      confirm: z
        .object({ planId: z.string(), expectedRevision: z.string() })
        .optional(),
      rollbackPlanId: z.string().optional(),
    }),
    false,
    async (i) => {
      const report = await bridge.assist("review", i.projectRoot);
      if (
        i.confirm &&
        !i.rollbackPlanId &&
        report.decision === "approved" &&
        report.planId === i.confirm.planId
      )
        return changes.confirmChange({
          projectRoot: i.projectRoot,
          ...i.confirm,
        });
      if (
        i.rollbackPlanId &&
        !i.confirm &&
        report.rollbackRequest === i.rollbackPlanId
      )
        return changes.rollbackChange({
          projectRoot: i.projectRoot,
          planId: i.rollbackPlanId,
        });
      if (i.confirm || i.rollbackPlanId)
        throw new DomainError(
          ERROR_CODES.CONFIRMATION_REQUIRED,
          "The dock has not requested that action for this plan.",
        );
      return report;
    },
  );
  tool(
    "verify_ui_layout",
    "Check selected Controls against project viewport dimensions and sibling bounds in the editor.",
    base.extend({ paths: z.array(nodePathSchema).min(1).max(64) }),
    true,
    (i) =>
      bridge.assist("layout", i.projectRoot, { paths: [...new Set(i.paths)] }),
  );
  tool(
    "capture_editor_viewport",
    "Return a PNG of the rendered 2D editor viewport and a 32×32 RGB sample.",
    base,
    true,
    (i) => bridge.assist("viewport", i.projectRoot),
  );
  tool(
    "compare_screenshots",
    "Compare the RGB samples returned by two captures. Reports pixel deltas, not a semantic verdict.",
    z.object({ before: sampleSchema, after: sampleSchema }),
    true,
    async (i) => compareSamples(i.before, i.after),
  );
  const replayInput = base.extend({
    ...playtestSchema.shape,
    previewRepair: z.boolean().optional(),
  });
  async function replay(i: z.infer<typeof replayInput>, stopOnPass = false) {
    const report = await changes.runPlaytest(i.projectRoot, i.scenePath, () =>
      playtest(bridge, i.projectRoot, i),
    );
    delete report.repairPlan;
    if (report.passed && (!i.previewRepair || stopOnPass)) return report;
    const failedIndex = report.steps?.findIndex((s) => !s.passed) ?? -1;
    const step = i.steps[failedIndex];
    const failed = report.steps?.[failedIndex];
    const failure = report.passed
      ? undefined
      : {
          failedIndex,
          action: step?.action,
          advice: diagnose(
            step?.action ?? "",
            typeof report.error === "string" ? report.error : undefined,
          ),
        };
    if (i.previewRepair) {
      const diagnostics = runDiagnosticsSchema.parse(report.diagnostics);
      if (
        !diagnostics.errors.length &&
        step?.action === "assert_text" &&
        failed?.action === "assert_text" &&
        failed.path === step.path &&
        typeof failed.actual === "string"
      ) {
        const context = await changes.getContext(i.projectRoot);
        const node = context.currentScene.nodes.find(
          (n) => n.path === step.path,
        );
        if (
          context.currentScene.path === i.scenePath &&
          node &&
          ["Button", "Label"].includes(node.type) &&
          node.properties.text === failed.actual &&
          step.text !== failed.actual
        ) {
          const repairPlan = await changes.previewSceneChange({
            projectRoot: i.projectRoot,
            reason: "Fix failed text assertion on " + step.path,
            operation: {
              kind: "scene.set_property",
              nodePath: step.path,
              property: "text",
              value: step.text,
            },
          });
          if (repairPlan.expectedRevision !== context.revision)
            throw new DomainError(
              ERROR_CODES.REVISION_CONFLICT,
              "Scene changed during repair preview.",
            );
          return { ...report, failure, repairPlan };
        }
      }
      const diagnostic = [...diagnostics.errors, ...diagnostics.warnings].find(
        (d) => d.repairHint,
      );
      if (diagnostic) {
        const context = await changes.getContext(i.projectRoot);
        if (context.currentScene.path !== i.scenePath)
          return {
            ...report,
            failure,
            repairSkipped: "Open the tested scene before previewing a repair.",
          };
        return {
          ...report,
          failure,
          repairPlan: await changes.previewRepairFromDiagnostic({
            projectRoot: i.projectRoot,
            diagnostic,
          }),
        };
      }
    }
    return { ...report, failure };
  }
  tool(
    "run_playtest",
    "Run up to 20 saved-scene steps, capture assertions and optionally preview one repair.",
    replayInput,
    false,
    replay,
  );
  tool(
    "verify_feature",
    "Verify the saved scene against ordered interaction, layout, performance and screenshot checks.",
    base.extend(playtestSchema.shape),
    false,
    (i) => replay({ ...i, previewRepair: false }),
  );
  tool(
    "preview_fix",
    "Reproduce a failing playtest and preview one supported repair without applying it.",
    base.extend(playtestSchema.shape),
    false,
    (i) => replay({ ...i, previewRepair: true }),
  );
  tool(
    "diagnose_failure",
    "Explain a failed replay step or classify runtime errors and bounded repair hints.",
    z.object({
      action: z.string().max(64).optional(),
      diagnostics: runDiagnosticsSchema.optional(),
    }),
    true,
    async (i) => {
      const errors = i.diagnostics?.errors ?? [];
      return {
        advice: diagnose(i.action ?? ""),
        issues: [...errors, ...(i.diagnostics?.warnings ?? [])]
          .slice(0, 50)
          .map((d) => ({
            source: d.source,
            line: d.line,
            category: /parse|syntax/i.test(d.message)
              ? "syntax"
              : /node not found|null instance/i.test(d.message)
                ? "node_reference"
                : /resource|load/i.test(d.message)
                  ? "resource"
                  : "runtime",
            previewSupported: !!d.repairHint,
          })),
      };
    },
  );
  // The loop holds only a bounded continuation. Confirm each exact plan using the normal workflow.
  type Loop = {
    test: z.infer<typeof replayInput>;
    remaining: number;
    seen: Set<string>;
    applied: string[];
    expires: number;
    phase: "repair" | "save";
  };
  const pending = new Map<string, Loop>();
  const pause = (loop: Loop, plan: ChangePlan) => {
    if (pending.size >= 32) pending.delete(pending.keys().next().value!);
    loop.expires = Date.now() + 600000;
    pending.set(plan.planId, loop);
    return {
      status: "await_confirmation",
      phase: loop.phase,
      plan,
      rollbackOrder: loop.applied.slice().reverse(),
    };
  };
  tool(
    "run_repair_loop",
    "Start with test and maxRepairs. Review and confirm each returned plan separately, then pass confirmedPlanId to apply that exact plan and continue. Stops at each approval, failure or budget limit.",
    base.extend({
      request: z.union([
        z.strictObject({
          test: playtestSchema,
          maxRepairs: z.int().min(1).max(3).default(2),
        }),
        z.strictObject({ confirmedPlanId: z.string().min(1) }),
      ]),
    }),
    false,
    async ({ projectRoot, request }) => {
      let loop: Loop;
      if ("confirmedPlanId" in request) {
        const planId = request.confirmedPlanId;
        const current = pending.get(planId);
        if (
          !current ||
          current.test.projectRoot !== projectRoot ||
          current.expires < Date.now()
        )
          throw new DomainError(
            ERROR_CODES.PLAN_NOT_FOUND,
            "Continuation expired. Inspect list_applied_plans before starting another run.",
          );
        loop = current;
        pending.delete(planId);
        const applied = await changes.applyChange({ projectRoot, planId });
        if (applied.status !== "applied")
          throw new DomainError(
            ERROR_CODES.OPERATION_REJECTED,
            "Inspect list_applied_plans before retrying.",
          );
        loop.applied.push(planId);
        if (loop.phase === "repair") {
          loop.phase = "save";
          const plan = await changes.previewSceneChange({
            projectRoot,
            reason: "Persist reviewed repair for replay",
            operation: { kind: "scene.save", scenePath: loop.test.scenePath },
          });
          return pause(loop, plan);
        }
        loop.phase = "repair";
      } else
        loop = {
          test: { projectRoot, ...request.test },
          remaining: request.maxRepairs,
          seen: new Set(),
          applied: [],
          phase: "repair",
          expires: 0,
        };
      const report = await replay(
        { ...loop.test, previewRepair: loop.remaining > 0 },
        true,
      );
      const finish = (status: string) => ({
        status,
        report,
        rollbackOrder: loop.applied.slice().reverse(),
      });
      if (report.passed) return finish("passed");
      if (loop.remaining === 0) return finish("limit");
      if (!("repairPlan" in report) || !report.repairPlan)
        return finish("manual_review");
      const repair = changePlanSchema.parse(report.repairPlan);
      const key = JSON.stringify(repair.diff);
      if (loop.seen.has(key)) return finish("repeated_failure");
      loop.seen.add(key);
      loop.remaining--;
      return { ...pause(loop, repair), report };
    },
  );
  tool(
    "file_checkpoints",
    "Create a project-local checkpoint of 1-10 existing .gd, .tscn or .tres files (512 KiB total), list ids, compare or delete. Preview checkpoint.restore separately with preview_scene_change.",
    base.extend({
      request: z.discriminatedUnion("action", [
        z.strictObject({
          action: z.literal("create"),
          paths: z
            .array(z.string().regex(/^res:\/\/.+\.(gd|tscn|tres)$/))
            .min(1)
            .max(10),
        }),
        z.strictObject({ action: z.literal("list") }),
        z.strictObject({
          action: z.literal("compare"),
          id: checkpointIdSchema,
        }),
        z.strictObject({ action: z.literal("delete"), id: checkpointIdSchema }),
      ]),
    }),
    false,
    (i) => bridge.assist("checkpoints", i.projectRoot, i.request),
  );
  tool(
    "create_checkpoint",
    "Save one existing project GDScript in the local MCP state directory.",
    base.extend({ scriptPath: scriptPathSchema }),
    false,
    (i) => checkpoints.create(i.projectRoot, i.scriptPath),
  );
  tool(
    "list_checkpoints",
    "List script checkpoints without file contents.",
    base,
    true,
    (i) => checkpoints.list(i.projectRoot),
  );
  tool(
    "compare_checkpoint",
    "Compare a saved script checkpoint with disk before requesting a restore preview.",
    checkpoint,
    true,
    (i) => checkpoints.compare(i.projectRoot, i.id),
  );
  tool(
    "preview_restore_checkpoint",
    "Prepare a full script replacement using currentRevision from compare_checkpoint. Requires separate confirmation and apply.",
    checkpoint.extend({ currentRevision: z.string().min(1) }),
    false,
    (i) => checkpoints.preview(i.projectRoot, i.id, i.currentRevision),
  );
  tool(
    "delete_checkpoint",
    "Delete a single local script checkpoint without touching the project.",
    checkpoint,
    false,
    (i) => checkpoints.delete(i.projectRoot, i.id),
  );
}
