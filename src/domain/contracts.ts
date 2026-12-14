import { z } from "zod";
import {
  createNodeOperationSchema,
  mainSceneSettingValueSchema,
  methodNameSchema,
  nodePathSchema,
  scenePathSchema,
  signalNameSchema,
  type ChangeOperation,
  type ProjectSettingKey,
} from "./change-contracts.js";

export const projectSectionSchema = z.enum([
  "scenes",
  "scripts",
  "resources",
  "settings",
]);

export const projectOverviewInputSchema = z.object({
  projectRoot: z
    .string()
    .min(1)
    .describe("Absolute or workspace-relative path to the Godot project."),
  include: z
    .array(projectSectionSchema)
    .min(1)
    .optional()
    .describe("Project sections to include in the overview."),
});

export type ProjectSection = z.infer<typeof projectSectionSchema>;
export type ProjectOverviewInput = z.infer<typeof projectOverviewInputSchema>;

export interface ProjectOverview {
  schemaVersion: "0.1";
  projectRoot: string;
  connection: "disconnected" | "connected";
  revision: string | null;
  sections: ProjectSection[];
  counts: {
    scenes: number;
    scripts: number;
    resources: number;
    settings: number;
  };
  notes: string[];
}

export const projectOverviewSchema = z.object({
  schemaVersion: z.literal("0.1"),
  projectRoot: z.string().min(1),
  connection: z.enum(["disconnected", "connected"]),
  revision: z.string().nullable(),
  sections: z.array(projectSectionSchema),
  counts: z.object({
    scenes: z.number().int().nonnegative(),
    scripts: z.number().int().nonnegative(),
    resources: z.number().int().nonnegative(),
    settings: z.number().int().nonnegative(),
  }),
  notes: z.array(z.string()),
});

export const diagnosticRepairHintSchema = createNodeOperationSchema.extend({
  reason: z.string().min(1).max(500),
});

export const diagnosticEntrySchema = z.object({
  message: z.string(),
  source: z.string().optional(),
  line: z.number().int().nonnegative().optional(),
  column: z.number().int().nonnegative().optional(),
  nodePath: z.string().optional(),
  operationId: z.string().optional(),
  repairHint: diagnosticRepairHintSchema.optional(),
});

export const diagnosticsSchema = z.object({
  output: z.array(z.string()),
  warnings: z.array(diagnosticEntrySchema),
  errors: z.array(diagnosticEntrySchema),
});

export const editorRunStateSchema = z.object({
  status: z.enum(["idle", "starting", "running", "stopped", "failed"]),
  scenePath: z.string().nullable(),
  runId: z.string().nullable(),
});

export const sceneNodeSchema = z.object({
  path: z.string(),
  name: z.string(),
  type: z.string(),
  properties: z.record(z.string(), z.unknown()),
  groups: z.array(z.string()).optional(),
  uniqueNameInOwner: z.boolean().optional(),
});

export const editorContextSchema = z.object({
  schemaVersion: z.literal("0.2"),
  projectRoot: z.string().min(1),
  connection: z.enum(["disconnected", "connected"]),
  revision: z.string().nullable(),
  project: z.object({
    name: z.string(),
    path: z.string(),
  }),
  currentScene: z.object({
    path: z.string().nullable(),
    rootName: z.string().nullable(),
    rootType: z.string().nullable(),
    nodes: z.array(sceneNodeSchema),
  }),
  selection: z.array(sceneNodeSchema),
  openResources: z.array(z.string()),
  /** Random id of the running editor process; rollback state never survives a restart. */
  editorSessionId: z.string().min(1).optional(),
  /** What the connected plugin supports; absent for plugins older than 1.7.0. */
  capabilities: z
    .object({
      reviewDock: z.boolean().optional(),
      maxOperationsPerPlan: z.number().int().positive(),
    })
    .optional(),
  projectSettingRecovery: z
    .object({
      pending: z.boolean(),
      settingKey: z.string().nullable(),
      phase: z.string().nullable(),
    })
    .optional(),
  run: editorRunStateSchema,
  diagnostics: diagnosticsSchema,
});

export type DiagnosticEntry = z.infer<typeof diagnosticEntrySchema>;
export type DiagnosticRepairHint = z.infer<typeof diagnosticRepairHintSchema>;
export type Diagnostics = z.infer<typeof diagnosticsSchema>;

export const previewRepairFromDiagnosticInputSchema = z.object({
  projectRoot: z.string().min(1),
  diagnostic: diagnosticEntrySchema,
});

export type PreviewRepairFromDiagnosticInput = z.infer<
  typeof previewRepairFromDiagnosticInputSchema
>;
export type EditorRunState = z.infer<typeof editorRunStateSchema>;
export type SceneNode = z.infer<typeof sceneNodeSchema>;
export type EditorContext = z.infer<typeof editorContextSchema>;

export const searchProjectKindSchema = z.enum([
  "scene",
  "node",
  "script",
  "resource",
  "signal",
  "input",
]);

export const searchProjectInputSchema = z.object({
  projectRoot: z
    .string()
    .min(1)
    .describe("Absolute or workspace-relative path to the Godot project."),
  query: z
    .string()
    .min(1)
    .max(200)
    .describe(
      "Case-insensitive substring to match against file paths, node names and types, signal names and input actions.",
    ),
  kinds: z
    .array(searchProjectKindSchema)
    .min(1)
    .optional()
    .describe(
      "Result kinds to include; defaults to all kinds. The editor bridge serves scene, node, script and resource; signal and input always come from the local project index.",
    ),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum number of results to return; defaults to 50."),
});

export const searchResultSchema = z.object({
  kind: searchProjectKindSchema,
  path: z.string().min(1),
  name: z.string().min(1),
  nodePath: z.string().nullable(),
  nodeType: z.string().nullable(),
  matches: z.array(z.enum(["path", "name", "type", "node_path"])).min(1),
  source: z.enum(["editor", "local"]).optional(),
});

export const searchProjectReportSchema = z.object({
  schemaVersion: z.literal("0.3"),
  projectRoot: z.string().min(1),
  query: z.string().min(1),
  revision: z.string().nullable(),
  results: z.array(searchResultSchema),
  truncated: z.boolean().optional(),
});

export type SearchProjectKind = z.infer<typeof searchProjectKindSchema>;
export type SearchProjectInput = z.infer<typeof searchProjectInputSchema>;
export type SearchProjectRequest = Omit<SearchProjectInput, "projectRoot">;
export type SearchResult = z.infer<typeof searchResultSchema>;
export type SearchProjectReport = z.infer<typeof searchProjectReportSchema>;

export const scriptSnapshotSchema = z.object({
  path: z.string().min(1),
  revision: z.string().min(1),
  content: z.string(),
});

export type ScriptSnapshot = z.infer<typeof scriptSnapshotSchema>;

export const resourceSnapshotSchema = z.object({
  path: z.string().min(1),
  revision: z.string().min(1),
  content: z.string(),
});

export type ResourceSnapshot = z.infer<typeof resourceSnapshotSchema>;

export const inputActionEventSnapshotSchema = z.object({
  type: z.string().min(1),
  physicalKeycode: z.number().int().nullable(),
  keycode: z.number().int().nullable(),
});

export const inputActionSnapshotSchema = z.object({
  actionName: z.string().min(1),
  revision: z.string().min(1),
  exists: z.boolean(),
  deadzone: z.number().nullable(),
  events: z.array(inputActionEventSnapshotSchema),
});

export type InputActionSnapshot = z.infer<typeof inputActionSnapshotSchema>;

export const autoloadSnapshotSchema = z.object({
  name: z.string().min(1),
  revision: z.string().min(1),
  exists: z.boolean(),
  scriptPath: z.string().nullable(),
});

export type AutoloadSnapshot = z.infer<typeof autoloadSnapshotSchema>;

const projectSettingSnapshotBase = {
  revision: z.string().min(1),
  exists: z.boolean(),
};

export const projectSettingMainSceneSnapshotSchema = z
  .object({
    ...projectSettingSnapshotBase,
    settingKey: z.literal("application/run/main_scene"),
    value: mainSceneSettingValueSchema.nullable(),
  })
  .strict()
  .refine((snapshot) => snapshot.exists === (snapshot.value !== null));

export const projectSettingViewportWidthSnapshotSchema = z
  .object({
    ...projectSettingSnapshotBase,
    settingKey: z.literal("display/window/size/viewport_width"),
    value: z.number().int().min(1).max(16384).nullable(),
  })
  .strict()
  .refine((snapshot) => snapshot.exists === (snapshot.value !== null));

export const projectSettingViewportHeightSnapshotSchema = z
  .object({
    ...projectSettingSnapshotBase,
    settingKey: z.literal("display/window/size/viewport_height"),
    value: z.number().int().min(1).max(16384).nullable(),
  })
  .strict()
  .refine((snapshot) => snapshot.exists === (snapshot.value !== null));

export const projectSettingSnapshotSchema = z.discriminatedUnion("settingKey", [
  projectSettingMainSceneSnapshotSchema,
  projectSettingViewportWidthSnapshotSchema,
  projectSettingViewportHeightSnapshotSchema,
]);

export type ProjectSettingMainSceneSnapshot = z.infer<typeof projectSettingMainSceneSnapshotSchema>;
export type ProjectSettingViewportWidthSnapshot = z.infer<
  typeof projectSettingViewportWidthSnapshotSchema
>;
export type ProjectSettingViewportHeightSnapshot = z.infer<
  typeof projectSettingViewportHeightSnapshotSchema
>;
export type ParsedProjectSettingSnapshot = z.infer<typeof projectSettingSnapshotSchema>;

export interface ProjectSettingSnapshot {
  revision: string;
  exists: boolean;
  settingKey: ProjectSettingKey;
  value: string | number | null;
}

export const sceneSignalConnectionSchema = z.object({
  signalName: signalNameSchema,
  targetPath: nodePathSchema,
  methodName: z.string().min(1).max(256),
}).strict();

export const sceneSignalNodeSchema = z.object({
  nodePath: nodePathSchema,
  signals: z.array(signalNameSchema),
  methods: z.array(z.string().min(1).max(256)),
  connections: z.array(sceneSignalConnectionSchema),
}).strict();

export const sceneSignalsSnapshotSchema = z.object({
  path: z.string().min(1),
  revision: z.string().min(1),
  nodes: z.array(sceneSignalNodeSchema),
}).strict();

export type SceneSignalsSnapshot = z.infer<typeof sceneSignalsSnapshotSchema>;

export interface ApplyChangeRequest {
  planId: string;
  expectedRevision: string;
  expectedFileRevision?: string;
  /** Per-operation file revisions of a multi-operation plan; null where an operation reads no file. */
  expectedFileRevisions?: (string | null)[];
  operations: ChangeOperation[];
}

export interface RollbackRequest {
  planId: string;
  expectedRevision: string;
  expectedFileRevision?: string;
  /** Editor session that applied the plan; omitted for plans applied by older plugins. */
  editorSessionId?: string;
}

export const changeReportSchema = z.object({
  schemaVersion: z.literal("0.2"),
  planId: z.string().min(1),
  status: z.literal("applied"),
  revision: z.string().min(1),
  operationCount: z.number().int().nonnegative(),
  undoLabel: z.string().min(1),
  fileRevision: z.string().optional(),
  editorSessionId: z.string().min(1).optional(),
});

export type ChangeReport = z.infer<typeof changeReportSchema>;

export const rollbackReportSchema = z.object({
  schemaVersion: z.literal("0.2"),
  planId: z.string().min(1),
  status: z.literal("rolled_back"),
  revision: z.string().min(1),
  undoLabel: z.string().min(1),
  fileRevision: z.string().optional(),
});

export type RollbackReport = z.infer<typeof rollbackReportSchema>;

export interface AcceptRequest {
  planId: string;
}

export const bridgeAcceptReportSchema = z.object({
  schemaVersion: z.literal("0.2"),
  planId: z.string().min(1),
  status: z.literal("accepted"),
  releasedPlanIds: z.array(z.string().min(1)),
  remainingPlanIds: z.array(z.string().min(1)),
});

export type BridgeAcceptReport = z.infer<typeof bridgeAcceptReportSchema>;

export const acceptReportSchema = z.object({
  schemaVersion: z.literal("0.2"),
  planId: z.string().min(1),
  status: z.literal("accepted"),
  acceptedPlanIds: z
    .array(z.string().min(1))
    .describe("The accepted plan and every older applied plan, oldest first; none of them can be rolled back anymore."),
  remainingAppliedPlanIds: z
    .array(z.string().min(1))
    .describe("Newer applied plans that remain rollbackable, oldest first."),
  editorReleasedPlanIds: z
    .array(z.string().min(1))
    .describe("Plans whose rollback state the connected editor released; empty when the editor no longer tracked them."),
});

export type AcceptReport = z.infer<typeof acceptReportSchema>;

export const runCurrentSceneInputSchema = z.object({
  projectRoot: z.string().min(1),
  timeoutMs: z.number().int().min(100).max(30000).optional(),
});

export type RunCurrentSceneInput = z.infer<typeof runCurrentSceneInputSchema>;

export const runSceneInputSchema = z.object({
  projectRoot: z.string().min(1),
  scenePath: z
    .string()
    .min(1)
    .max(256)
    .regex(/^res:\/\/[^\0]+\.tscn$/, "scenePath must be a res:// .tscn path.")
    .refine((value) => !value.includes(".."), "scenePath must not contain parent traversal."),
  timeoutMs: z.number().int().min(100).max(30000).optional(),
});

export type RunSceneInput = z.infer<typeof runSceneInputSchema>;

export const runDiagnosticsSchema = z.object({
  schemaVersion: z.literal("0.2"),
  runId: z.string().min(1),
  status: z.enum(["starting", "running", "stopped", "failed"]),
  scenePath: z.string().nullable(),
  output: z.array(z.string()),
  warnings: z.array(diagnosticEntrySchema),
  errors: z.array(diagnosticEntrySchema),
});

export type RunDiagnostics = z.infer<typeof runDiagnosticsSchema>;

export const operationKindSchema = z.enum(["preview", "confirm", "apply", "rollback", "accept", "run"]);
export const operationStatusSchema = z.enum(["running", "succeeded", "failed"]);

export const operationAuditEntrySchema = z.object({
  operationId: z.string().min(1),
  kind: operationKindSchema,
  status: operationStatusSchema,
  projectRoot: z.string().min(1),
  planId: z.string().nullable(),
  startedAt: z.string().min(1),
  finishedAt: z.string().nullable(),
  input: z.unknown(),
  output: z.unknown().optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      details: z.unknown().optional(),
    })
    .optional(),
});

export const operationHistoryInputSchema = z.object({
  projectRoot: z.string().min(1),
  limit: z.number().int().min(1).max(100).optional(),
});

export const operationHistoryReportSchema = z.object({
  schemaVersion: z.literal("0.1"),
  projectRoot: z.string().min(1),
  operations: z.array(operationAuditEntrySchema),
});

export const listAppliedPlansInputSchema = z.object({
  projectRoot: z.string().min(1),
});

export const appliedPlanBlockedReasonSchema = z.enum(["not_latest", "editor_session_ended", "editor_unavailable"]);

export const appliedPlanSummarySchema = z.object({
  planId: z.string().min(1),
  reason: z.string(),
  operationKind: z.string().min(1),
  /** Operations in the plan; more than 1 for a multi-operation scene plan. */
  operationCount: z.number().int().positive(),
  appliedRevision: z.string().nullable(),
  appliedEditorSessionId: z.string().nullable(),
  recoveryRequired: z.boolean(),
  /** True when the editor that applied the plan is no longer running. */
  sessionEnded: z.boolean(),
  /** Stack position and editor session allow rollback; revision guards are still checked on rollback. */
  rollbackAvailable: z.boolean(),
  blockedReason: appliedPlanBlockedReasonSchema.nullable(),
});

export const appliedPlansReportSchema = z.object({
  schemaVersion: z.literal("0.1"),
  projectRoot: z.string().min(1),
  editorConnection: z.enum(["connected", "disconnected"]),
  currentEditorSessionId: z.string().nullable(),
  maxAppliedPlans: z.number().int().positive(),
  latestPlanId: z.string().nullable(),
  /** Oldest first; only the last entry can be rolled back. */
  plans: z.array(appliedPlanSummarySchema),
  /** Ids listed on the applied stack whose plan record could not be loaded. */
  missingPlanIds: z.array(z.string()),
});

export type ListAppliedPlansInput = z.infer<typeof listAppliedPlansInputSchema>;
export type AppliedPlanSummary = z.infer<typeof appliedPlanSummarySchema>;
export type AppliedPlansReport = z.infer<typeof appliedPlansReportSchema>;

export type OperationKind = z.infer<typeof operationKindSchema>;
export type OperationAuditEntry = z.infer<typeof operationAuditEntrySchema>;
export type OperationHistoryInput = z.infer<typeof operationHistoryInputSchema>;
export type OperationHistoryReport = z.infer<typeof operationHistoryReportSchema>;
