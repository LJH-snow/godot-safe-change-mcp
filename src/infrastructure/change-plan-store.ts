import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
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
  appliedEditorSessionId: z.string().min(1).optional(),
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

export const DEFAULT_PLAN_RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// Unapplied plans may still belong to a paused task, so they get a longer window.
const UNAPPLIED_RETENTION_FACTOR = 4;
const TEMPORARY_FILE_RETENTION_MS = 60 * 60 * 1000;

/**
 * Reads GODOT_SAFE_CHANGE_PLAN_RETENTION_DAYS. `0` disables pruning; anything
 * that is not a non-negative integer falls back to the default.
 */
export function resolvePlanRetentionDays(value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value.trim())) {
    return DEFAULT_PLAN_RETENTION_DAYS;
  }
  return Number.parseInt(value.trim(), 10);
}

export interface PlanPruneOptions {
  /** Retention for accepted and rolled-back plans; unapplied plans keep 4x as long. */
  retentionDays: number;
  now: number;
}

export interface PlanPruneResult {
  removedPlanIds: string[];
}

/**
 * Decides whether a plan record may be removed. Applied plans and anything on
 * the applied stack are never pruned because rollback and accept still need them.
 */
export function isPlanExpired(
  state: PlanState | null,
  ageMs: number,
  retentionDays: number,
): boolean {
  const terminalRetentionMs = retentionDays * DAY_MS;
  switch (state) {
    case "applied":
      return false;
    case "preview":
    case "confirmed":
      return ageMs > terminalRetentionMs * UNAPPLIED_RETENTION_FACTOR;
    case "accepted":
    case "rolled_back":
    case null:
      return ageMs > terminalRetentionMs;
  }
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
  /** Removes expired plan records; `retentionDays: 0` disables pruning. */
  prune(projectRoot: string, options: PlanPruneOptions): Promise<PlanPruneResult>;
}

export class InMemoryChangePlanStore implements ChangePlanStore {
  private readonly plans = new Map<string, StoredPlan>();
  private readonly savedAt = new Map<string, number>();
  private readonly stacks = new Map<string, string[]>();

  constructor(private readonly clock: () => number = Date.now) {}

  async load(projectRoot: string, planId: string): Promise<StoredPlan | null> {
    const stored = this.plans.get(projectRoot + "\0" + planId);
    return stored === undefined ? null : structuredClone(stored);
  }

  async save(projectRoot: string, storedPlan: StoredPlan): Promise<void> {
    const key = projectRoot + "\0" + storedPlan.plan.planId;
    this.plans.set(key, structuredClone(storedPlan));
    this.savedAt.set(key, this.clock());
  }

  async readAppliedStack(projectRoot: string): Promise<string[]> {
    return [...(this.stacks.get(projectRoot) ?? [])];
  }

  async writeAppliedStack(projectRoot: string, planIds: string[]): Promise<void> {
    this.stacks.set(projectRoot, [...planIds]);
  }

  async prune(projectRoot: string, options: PlanPruneOptions): Promise<PlanPruneResult> {
    if (options.retentionDays <= 0) {
      return { removedPlanIds: [] };
    }
    const prefix = projectRoot + "\0";
    const protectedIds = new Set(this.stacks.get(projectRoot) ?? []);
    const removedPlanIds: string[] = [];
    for (const [key, stored] of this.plans) {
      const planId = key.slice(prefix.length);
      if (!key.startsWith(prefix) || protectedIds.has(planId)) {
        continue;
      }
      const ageMs = options.now - (this.savedAt.get(key) ?? options.now);
      if (isPlanExpired(stored.state, ageMs, options.retentionDays)) {
        this.plans.delete(key);
        this.savedAt.delete(key);
        removedPlanIds.push(planId);
      }
    }
    return { removedPlanIds: removedPlanIds.sort() };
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

  async prune(projectRoot: string, options: PlanPruneOptions): Promise<PlanPruneResult> {
    if (options.retentionDays <= 0) {
      return { removedPlanIds: [] };
    }
    const directory = this.plansDirectory(projectRoot);
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return { removedPlanIds: [] };
      }
      throw error;
    }
    const protectedIds = new Set(await this.readAppliedStack(projectRoot));
    const removedPlanIds: string[] = [];
    for (const entry of entries) {
      const filePath = path.join(directory, entry);
      if (entry.startsWith(".") && entry.endsWith(".tmp")) {
        const modifiedAt = await this.modifiedAt(filePath);
        if (modifiedAt !== null && options.now - modifiedAt > TEMPORARY_FILE_RETENTION_MS) {
          await this.unlinkIfUnchanged(filePath, modifiedAt);
        }
        continue;
      }
      if (!entry.endsWith(".json") || entry === "applied-stack.json") {
        continue;
      }
      const planId = entry.slice(0, -".json".length);
      if (!isSafePlanId(planId) || protectedIds.has(planId)) {
        continue;
      }
      const modifiedAt = await this.modifiedAt(filePath);
      if (modifiedAt === null) {
        continue;
      }
      const stored = await this.load(projectRoot, planId);
      if (isPlanExpired(stored?.state ?? null, options.now - modifiedAt, options.retentionDays)
        && (await this.unlinkIfUnchanged(filePath, modifiedAt))) {
        removedPlanIds.push(planId);
      }
    }
    return { removedPlanIds: removedPlanIds.sort() };
  }

  private async modifiedAt(filePath: string): Promise<number | null> {
    try {
      return (await stat(filePath)).mtimeMs;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  // A concurrent save renames a fresh file into place; skip the unlink when the
  // record changed after it was judged expired.
  private async unlinkIfUnchanged(filePath: string, expectedModifiedAt: number): Promise<boolean> {
    if ((await this.modifiedAt(filePath)) !== expectedModifiedAt) {
      return false;
    }
    try {
      await unlink(filePath);
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return false;
      }
      throw error;
    }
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
