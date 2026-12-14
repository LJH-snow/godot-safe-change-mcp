import { readFile } from "node:fs/promises";
import { ProjectIndexCache } from "../infrastructure/project-index.js";
import type { HttpGodotBridge } from "../infrastructure/http-godot-bridge.js";
import { DomainError } from "../domain/errors.js";
import { z } from "zod";

export async function doctor(
  bridge: Pick<HttpGodotBridge, "assist">,
  root: string,
  version: string,
) {
  const fixes: string[] = [];
  try {
    const status = z
      .object({
        plugin: z.string(),
        engine: z.string(),
        display: z.string(),
        scene: z.string(),
        autoload: z.boolean(),
        running: z.boolean(),
        approval: z.boolean(),
      })
      .parse(await bridge.assist("doctor", root));
    const compatible = version === status.plugin;
    if (!compatible)
      fixes.push(
        `Copy godot-plugin from server ${version} into addons/godot-safe-change-bridge and restart the editor.`,
      );
    if (!status.scene)
      fixes.push("Open and save a .tscn scene in this editor.");
    if (!status.autoload)
      fixes.push(
        "For replay, register SafePlaytest at res://addons/godot-safe-change-bridge/playtest_runtime.gd under Project Settings > Globals > Autoload.",
      );
    if (status.running) fixes.push("Stop the running game before replay.");
    if (status.display === "headless")
      fixes.push("Start a graphical editor to capture screenshots.");
    return {
      server: version,
      connected: true,
      compatible,
      ...status,
      playtestReady:
        compatible && status.autoload && !status.running && !!status.scene,
      fixes,
    };
  } catch (e) {
    const code = e instanceof DomainError ? e.code : "BRIDGE_PROTOCOL_ERROR";
    fixes.push(
      code === "PROJECT_NOT_FOUND"
        ? "Open the requested project and check projectRoot."
        : code === "EDITOR_UNAVAILABLE"
          ? "Enable Safe Change Bridge in the editor and check GODOT_BRIDGE_URL (default 127.0.0.1:8765)."
          : `Install the matching ${version} bridge, restart Godot and check its connection panel.`,
    );
    return {
      server: version,
      connected: false,
      compatible: false,
      playtestReady: false,
      code,
      fixes,
    };
  }
}

// Literal evidence only. Preserve line numbers, never send whole source lines.
export async function dependencies(root: string) {
  const files = await new ProjectIndexCache().getOrScan(root);
  const paths = new Set(files.map((f) => "res://" + f.relativePath));
  const edges: {
    from: string;
    to: string;
    kind: string;
    line: number;
    missing?: boolean;
  }[] = [];
  const nodes: { scene: string; path: string; line: number }[] = [];
  let skipped = 0,
    budget = 24 * 1024 * 1024,
    truncated = false;
  outer: for (const file of files) {
    if (![".gd", ".tscn", ".tres", ".cs", ".gdshader"].includes(file.extension))
      continue;
    if (file.size > Math.min(budget, 2 * 1024 * 1024)) {
      skipped++;
      continue;
    }
    budget -= file.size;
    const source = await readFile(file.absolutePath, "utf8").catch(() => null);
    if (source === null) {
      skipped++;
      continue;
    }
    const from = "res://" + file.relativePath;
    const resources = new Map<string, string>();
    for (const [index, raw] of source.split("\n").entries()) {
      const line = index + 1,
        text = raw.trim();
      if (!text || text.startsWith("#") || text.startsWith(";")) continue;
      if (text.length > 8192) {
        skipped++;
        continue;
      }
      const add = (kind: string, to: string) => {
        if (edges.length >= 1500) {
          truncated = true;
          return;
        }
        edges.push({
          from,
          to,
          kind,
          line,
          ...(to.startsWith("res://") ? { missing: !paths.has(to) } : {}),
        });
      };
      const attr = (name: string) =>
        new RegExp(`\\b${name}="([^"]*)"`).exec(text)?.[1];
      if (text.startsWith("[ext_resource") && attr("path") && attr("id"))
        resources.set(attr("id")!, attr("path")!);
      if (text.startsWith("[node ") && attr("name")) {
        const parent = attr("parent");
        nodes.push({
          scene: from,
          path: !parent
            ? "."
            : parent === "."
              ? attr("name")!
              : parent + "/" + attr("name"),
          line,
        });
      }
      if (text.startsWith("[connection "))
        add(
          "signal",
          `${attr("from")}.${attr("signal")} -> ${attr("to")}.${attr("method")}`,
        );
      for (const m of text.matchAll(
        /\b(instance|script)\s*=\s*ExtResource\(\s*"([^"]+)"/g,
      ))
        add(m[1], resources.get(m[2]) ?? `id:${m[2]}`);
      for (const m of text.matchAll(/["'](res:\/\/[^"']+)["']/g))
        add(
          text.startsWith("extends ")
            ? "extends"
            : text.includes("preload(")
              ? "preload"
              : "resource",
          m[1],
        );
      for (const m of text.matchAll(
        /(?:\$|%)([\w/]+)|(?:get_node(?:_or_null)?|NodePath)\(\s*["']([^"']+)["']|\$"([^"]+)"/g,
      ))
        add("node", m[1] ?? m[2] ?? m[3]);
      if (edges.length >= 1500 || nodes.length >= 1500) {
        truncated = true;
        break outer;
      }
    }
  }
  return {
    edges,
    nodes,
    skipped,
    truncated,
    coverage:
      "Static literal candidates. Dynamic paths, UIDs, binary assets and ignored directories require manual review.",
  };
}

export function diagnose(action: string, error?: string) {
  switch (action) {
    case "assert_text":
      return "Check the saved label or button text and runtime translations.";
    case "click":
      return "Check button visibility, disabled state and overlapping controls.";
    case "layout":
      return "Inspect window limits, anchors, minimum sizes and sibling bounds.";
    case "profile":
      return "Compare p95 frame time and draw calls on the same hardware.";
    case "wait_node":
    case "assert_node":
      return "Check the node path and scene initialization order.";
    default:
      return (
        error || "Check runtime diagnostics, debug autoload and scene startup."
      );
  }
}
