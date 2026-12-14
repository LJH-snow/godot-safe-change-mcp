import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { scriptPathSchema } from "../domain/change-contracts.js";
import { DomainError, ERROR_CODES } from "../domain/errors.js";
import type { ChangeCoordinator } from "./change-coordinator.js";

const snapshot = z.object({
  id: z.uuid(),
  projectRoot: z.string(),
  scriptPath: scriptPathSchema,
  createdAt: z.string(),
  revision: z.string(),
  content: z.string().max(100000),
});
function metadata({ content, ...fields }: z.infer<typeof snapshot>) {
  return fields;
}
export class Checkpoints {
  constructor(
    private readonly changes: Pick<
      ChangeCoordinator,
      "readScript" | "previewSceneChange"
    >,
    private readonly base = process.env.GODOT_SAFE_CHANGE_STATE_DIR ??
      path.join(homedir(), ".godot-safe-change-mcp"),
  ) {}
  private directory(root: string) {
    return path.join(
      this.base,
      "checkpoints",
      createHash("sha256").update(root).digest("hex"),
    );
  }
  private file(root: string, id: string) {
    return path.join(this.directory(root), z.uuid().parse(id) + ".json");
  }
  async create(projectRoot: string, scriptPath: string) {
    const current = await this.changes.readScript(
      projectRoot,
      scriptPathSchema.parse(scriptPath),
    );
    const record = snapshot.parse({
      projectRoot,
      scriptPath,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      content: current.content,
      revision: current.revision,
    });
    await mkdir(this.directory(projectRoot), { recursive: true, mode: 0o700 });
    await writeFile(this.file(projectRoot, record.id), JSON.stringify(record), {
      flag: "wx",
      mode: 0o600,
    });
    return metadata(record);
  }
  private async load(root: string, id: string) {
    const record = snapshot.parse(
      JSON.parse(await readFile(this.file(root, id), "utf8")),
    );
    if (record.id !== id || record.projectRoot !== root)
      throw new DomainError(
        ERROR_CODES.VALIDATION_FAILED,
        "Checkpoint belongs to a different project or id.",
      );
    return record;
  }
  async list(root: string) {
    const entries = await readdir(this.directory(root)).catch((e) => {
      if (e.code === "ENOENT") return [] as string[];
      throw e;
    });
    const records = [];
    for (const file of entries) {
      if (
        file.endsWith(".json") &&
        z.uuid().safeParse(file.slice(0, -5)).success
      )
        records.push(metadata(await this.load(root, file.slice(0, -5))));
    }
    return {
      checkpoints: records.sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
    };
  }
  async delete(root: string, id: string) {
    await unlink(this.file(root, id));
    return { deleted: id };
  }
  async compare(root: string, id: string) {
    const record = await this.load(root, id);
    const now = await this.changes.readScript(root, record.scriptPath);
    return {
      ...metadata(record),
      currentRevision: now.revision,
      changed: now.content !== record.content,
    };
  }
  async preview(projectRoot: string, id: string, currentRevision: string) {
    const record = await this.load(projectRoot, id);
    const now = await this.changes.readScript(projectRoot, record.scriptPath);
    if (now.revision !== currentRevision)
      throw new DomainError(
        ERROR_CODES.REVISION_CONFLICT,
        "Compare the checkpoint again before restoring.",
      );
    if (now.content === record.content)
      throw new DomainError(
        ERROR_CODES.OPERATION_REJECTED,
        "Script already matches checkpoint.",
      );
    return this.changes.previewSceneChange(
      {
        projectRoot,
        reason: `Restore script checkpoint ${id}`,
        operation: {
          kind: "script.replace_range",
          scriptPath: record.scriptPath,
          startLine: 1,
          endLine: now.content.split("\n").length,
          replacement: record.content,
        },
      },
      currentRevision,
    );
  }
}
