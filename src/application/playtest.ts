import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import {
  nodeNameSchema,
  nodePathSchema,
  scenePathSchema,
} from "../domain/change-contracts.js";
import type { HttpGodotBridge } from "../infrastructure/http-godot-bridge.js";
import { DomainError, ERROR_CODES } from "../domain/errors.js";
const timeoutMs = z.number().int().min(1).max(5000).optional();
export const playtestSchema = z.object({
  scenePath: scenePathSchema,
  steps: z
    .array(
      z.discriminatedUnion("action", [
        z.strictObject({
          action: z.literal("wait_scene"),
          scene: scenePathSchema,
          timeoutMs,
        }),
        z.strictObject({
          action: z.literal("wait_node"),
          path: nodePathSchema,
          timeoutMs,
        }),
        z.strictObject({
          action: z.literal("assert_node"),
          path: nodePathSchema,
        }),
        z.strictObject({
          action: z.literal("assert_text"),
          path: nodePathSchema,
          text: z.string().max(10000),
        }),
        z.strictObject({
          action: z.literal("profile"),
          frames: z.int().min(3).max(120),
          maxP95Ms: z.number().positive().optional(),
        }),
        z.strictObject({
          action: z.literal("layout"),
          width: z.int().min(240).max(3840),
          height: z.int().min(240).max(3840),
          paths: z.array(nodePathSchema).min(1).max(32),
        }),
        z.strictObject({ action: z.literal("click"), path: nodePathSchema }),
        z.strictObject({ action: z.literal("input"), name: nodeNameSchema }),
        z.strictObject({
          action: z.literal("capture"),
          path: nodePathSchema.optional(),
        }),
      ]),
    )
    .min(1)
    .max(20)
    .refine(
      (steps) => steps.filter((step) => step.action === "capture").length <= 2,
      "At most two screenshots per playtest",
    )
    .refine(
      (steps) =>
        steps.every(
          (s) => s.action !== "layout" || s.width * s.height <= 8294400,
        ),
      "At most 8.3 megapixels per window",
    ),
});
export async function playtest(
  bridge: Pick<HttpGodotBridge, "assist">,
  root: string,
  plan: z.infer<typeof playtestSchema>,
) {
  const start = await bridge.assist(
    "playtest",
    root,
    playtestSchema.parse(plan),
  );
  const runId = z.string().min(1).parse(start.runId);
  const deadline = Date.now() + 24000;
  let finished = false;
  try {
    while (Date.now() < deadline) {
      await wait(150);
      const report = await bridge.assist("playtest", root, { runId });
      if (report.runId !== runId)
        throw new DomainError(ERROR_CODES.RUN_FAILED, "Playtest run changed.");
      if (!report.pending) {
        finished = true;
        const result = z
          .looseObject({
            runId: z.string(),
            passed: z.boolean(),
            steps: z.array(z.looseObject({ passed: z.boolean() })).optional(),
          })
          .parse(report);
        if (
          result.passed &&
          (result.steps?.length !== plan.steps.length ||
            result.steps.some(
              (step, index) =>
                !step.passed || step.action !== plan.steps[index].action,
            ))
        ) {
          throw new DomainError(
            ERROR_CODES.BRIDGE_PROTOCOL_ERROR,
            "A successful playtest must report every requested step in order.",
          );
        }
        return result;
      }
    }
    throw new DomainError(ERROR_CODES.RUN_FAILED, "Playtest timed out.");
  } finally {
    if (!finished)
      await bridge
        .assist("playtest", root, { runId, stop: true })
        .catch(() => undefined);
  }
}
export const sampleSchema = z.string().length(4096).base64();
export function compareSamples(before: string, after: string) {
  const a = Buffer.from(sampleSchema.parse(before), "base64"),
    b = Buffer.from(sampleSchema.parse(after), "base64");
  if (a.length !== 3072 || b.length !== 3072)
    throw new DomainError(
      ERROR_CODES.VALIDATION_FAILED,
      "Expected two RGB 32x32 samples.",
    );
  let changedPixels = 0,
    delta = 0;
  for (let i = 0; i < a.length; i += 3) {
    let max = 0;
    for (let c = i; c < i + 3; c++) {
      const d = Math.abs(a[c] - b[c]);
      max = Math.max(max, d);
      delta += d;
    }
    if (max > 8) changedPixels++;
  }
  return {
    changedPixels,
    totalPixels: 1024,
    meanChannelDelta: delta / a.length,
  };
}
