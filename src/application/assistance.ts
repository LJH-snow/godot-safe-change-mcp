import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  nodeNameSchema,
  nodePathSchema,
  type ChangeOperation,
} from "../domain/change-contracts.js";
import { ProjectIndexCache } from "../infrastructure/project-index.js";

export const menuSchema = z
  .object({
    parentPath: nodePathSchema,
    name: nodeNameSchema,
    children: z
      .array(
        z
          .object({
            name: nodeNameSchema,
            type: z.enum(["Button", "Label"]),
            text: z.string().max(500),
          })
          .strict(),
      )
      .min(1)
      .max(4),
  })
  .strict();

export function menuOperations(
  menu: z.infer<typeof menuSchema>,
): ChangeOperation[] {
  const operations: ChangeOperation[] = [
    {
      kind: "scene.create_node",
      parentPath: menu.parentPath,
      nodeName: menu.name,
      nodeType: "VBoxContainer",
    },
  ];
  const parentPath =
    menu.parentPath === "." ? menu.name : `${menu.parentPath}/${menu.name}`;
  for (const child of menu.children) {
    operations.push(
      {
        kind: "scene.create_node",
        parentPath,
        nodeName: child.name,
        nodeType: child.type,
      },
      {
        kind: "scene.set_property",
        nodePath: `${parentPath}/${child.name}`,
        property: "text",
        value: child.text,
      },
    );
  }
  return operations;
}

/** Literal candidates only. Never return source lines or infer that a rename is safe. */
export async function analyzeImpact(projectRoot: string, nodePath: string) {
  const name = nodeNameSchema.parse(
    nodePathSchema.parse(nodePath).split("/").at(-1),
  );
  const files = await new ProjectIndexCache().getOrScan(projectRoot);
  const pattern = new RegExp(`(?:^|[^A-Za-z0-9_])${name}(?![A-Za-z0-9_])`);
  const hits: { path: string; line: number; category: string }[] = [];
  let skipped = 0,
    scanned = 0,
    budget = 24 * 1024 * 1024;
  for (const file of files) {
    if (![".gd", ".tscn", ".tres"].includes(file.extension)) continue;
    if (file.size > Math.min(budget, 2 * 1024 * 1024)) {
      skipped++;
      continue;
    }
    budget -= file.size;
    const text = await readFile(file.absolutePath, "utf8").catch(() => null);
    if (text === null) {
      skipped++;
      continue;
    }
    scanned++;
    for (const [i, line] of text.split("\n").entries()) {
      if (!pattern.test(line) || line.trimStart().startsWith("#")) continue;
      const category = /\[connection /.test(line)
        ? "signal"
        : /tracks\/\d+\/path/.test(line)
          ? "animation"
          : /\$|%|get_node|NodePath/.test(line)
            ? "node_path"
            : "literal";
      hits.push({ path: `res://${file.relativePath}`, line: i + 1, category });
      if (hits.length === 100)
        return { nodePath, scanned, skipped, hits, truncated: true };
    }
  }
  return { nodePath, scanned, skipped, hits, truncated: false };
}
