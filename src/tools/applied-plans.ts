import type { MCPServer } from "mcp-use";
import {
  appliedPlansReportSchema,
  listAppliedPlansInputSchema,
  type ListAppliedPlansInput,
} from "../domain/contracts.js";
import { ChangeCoordinator } from "../application/change-coordinator.js";
import { toolError } from "./tool-errors.js";

export function registerListAppliedPlansTool(
  server: MCPServer,
  coordinator: ChangeCoordinator,
) {
  return server.tool(
    {
      name: "list_applied_plans",
      title: "List applied change plans",
      description:
        "List the project's applied change plans, oldest first, with which one can be rolled back now. " +
        "Only the latest plan is rollbackable; blockedReason explains why a plan is not (not_latest, " +
        "editor_session_ended after an editor restart, or editor_unavailable). Use accept_scene_change to finalize plans.",
      inputSchema: listAppliedPlansInputSchema,
      outputSchema: appliedPlansReportSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input: ListAppliedPlansInput) => {
      try {
        const report = await coordinator.listAppliedPlans(input);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(report, null, 2) }],
          structuredContent: report,
        };
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
