import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { changePlanSchema } from "../domain/change-contracts.js";

export const planStateSchema = z.enum(["preview", "confirmed", "applied", "rolled_back", "accepted"]);

export const storedPlanSchema = z.object({
  plan: changePlanSchema,
  state: planStateSchema,
  appliedRevision: z.string().optional(),
  appliedFileRevision: z.string().optional(),
  recoveryRequired: z.boolean().optional(),
});

export type PlanState = z.infer<typeof planStateSchema>;
export type StoredPlan = z.infer<typeof storedPlanSchema>;

const appliedStackSchema = z.object({
  schemaVersion: z.literal("0.1"),
  planIds: z.array(z.string().min(1)),
});

// Plan ids are derived from a sha256 prefix plus an optional collision suffix;
// anything else is rejected before it can reach a file path.
const SAFE_PLAN_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function isSafePlanId(planId: string): boolean {
  return SAFE_PLAN_ID.test(planId);
}

/**
 * Stores change plans and the per-project stack of applied plan ids. The
 * applied stack is ordered oldest first; only its last entry may be rolled back.
 */
export interface ChangePlanStore {
  load(projectRoot: string, planId: string): Promise<StoredPlan | null>;
  save(projectRoot: string, storedPlan: StoredPlan): Promise<void>;
  readAppliedStack(projectRoot: string): Promise<string[]>;
  writeAppliedStack(projectRoot: string, planIds: string[]): Promise<void>;
}

export class InMemoryChangePlanStore implements ChangePlanStore {
  private readonly plans = new Map<string, StoredPlan>();
  private readonly stacks = new Map<string, string[]>();

  async load(projectRoot: string, planId: string): Promise<StoredPlan | null> {
    const stored = this.plans.get(projectRoot + "\0" + planId);
    return stored === undefined ? null : structuredClone(stored);
  }

  async save(projectRoot: string, storedPlan: StoredPlan): Promise<void> {
    this.plans.set(projectRoot + "\0" + storedPlan.plan.planId, structuredClone(storedPlan));
  }

  async readAppliedStack(projectRoot: string): Promise<string[]> {
    return [...(this.stacks.get(projectRoot) ?? [])];
  }

  async writeAppliedStack(projectRoot: string, planIds: string[]): Promise<void> {
    this.stacks.set(projectRoot, [...planIds]);
  }
}

/**
 * Persists plans under `<stateDir>/plans-<projectKey>/` so confirmed and
 * applied plans survive an MCP server restart and stay visible to every MCP
 * process that shares the state directory. Writes are atomic (temp file +
 * rename) and documents are re-validated on load. Applied-stack writes happen
 * inside the project lease held by apply, rollback, and accept.
 */
export class FileChangePlanStore implements ChangePlanStore {
  private readonly baseDirectory: string;

  constructor(
    baseDirectory = process.env.GODOT_SAFE_CHANGE_STATE_DIR ?? path.join(os.homedir(), ".godot-safe-change-mcp"),
  ) {
    this.baseDirectory = baseDirectory;
  }

  async load(projectRoot: string, planId: string): Promise<StoredPlan | null> {
    if (!isSafePlanId(planId)) {
      return null;
    }
    const raw = await this.readOptional(path.join(this.plansDirectory(projectRoot), planId + ".json"));
    if (raw === null) {
      return null;
    }
    let document: unknown;
    try {
      document = JSON.parse(raw);
    } catch {
      return null;
    }
    const parsed = storedPlanSchema.safeParse(document);
    if (!parsed.success || parsed.data.plan.projectRoot !== projectRoot || parsed.data.plan.planId !== planId) {
      return null;
    }
    return parsed.data;
  }

  async save(projectRoot: string, storedPlan: StoredPlan): Promise<void> {
    const planId = storedPlan.plan.planId;
    if (!isSafePlanId(planId)) {
      throw new Error("Refusing to persist a plan with an unsafe plan id.");
    }
    await this.writeAtomic(projectRoot, planId + ".json", JSON.stringify(storedPlan, null, 2));
  }

  async readAppliedStack(projectRoot: string): Promise<string[]> {
    const raw = await this.readOptional(path.join(this.plansDirectory(projectRoot), "applied-stack.json"));
    if (raw === null) {
      return [];
    }
    const parsed = appliedStackSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new Error("The persisted applied plan stack is malformed.");
    }
    return parsed.data.planIds;
  }

  async writeAppliedStack(projectRoot: string, planIds: string[]): Promise<void> {
    await this.writeAtomic(
      projectRoot,
      "applied-stack.json",
      JSON.stringify({ schemaVersion: "0.1", planIds }, null, 2),
    );
  }

  private plansDirectory(projectRoot: string): string {
    const key = createHash("sha256").update(projectRoot).digest("hex").slice(0, 32);
    return path.join(this.baseDirectory, "plans-" + key);
  }

  private async readOptional(filePath: string): Promise<string | null> {
    try {
      return await readFile(filePath, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  private async writeAtomic(projectRoot: string, fileName: string, contents: string): Promise<void> {
    const directory = this.plansDirectory(projectRoot);
    await mkdir(directory, { recursive: true });
    const temporaryPath = path.join(directory, "." + fileName + "." + randomUUID() + ".tmp");
    try {
      await writeFile(temporaryPath, contents, { encoding: "utf8", flag: "wx" });
      await rename(temporaryPath, path.join(directory, fileName));
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }
}
