# 从变更审查到游戏内验证

本指南适用于当前源码。将整个 `godot-plugin` 目录复制为测试项目的 `res://addons/godot-safe-change-bridge/`，在项目设置中启用插件。使用同一份源码启动 MCP，替换下文中的 `/path/to/project`。先在 `examples/starter` 的副本上试用。运行游戏会执行项目自己的代码，Godot 的运行前保存偏好也可能生效，请先处理未保存的修改。

## 先在编辑器里验证菜单

1. 打开 `main.tscn`，用 `editor_context` 确认项目和场景。修改已有节点前，可调用 `analyze_change_impact` 并传入 `projectRoot` 和 `nodePath`，例如 `Canvas/Title`。它按节点末段名称查找 `.gd`、`.tscn`、`.tres` 中的字面量，返回文件、行号和候选类别。动态路径可能漏报，同名节点可能误报。最多返回 100 条，单文件限 2 MiB，总读取预算 24 MiB。检查 `skipped` 和 `truncated`。
2. 调用 `preview_ui_menu`。以下请求会创建一个纵向容器和三个子控件，共七个操作。名称需要在同级中唯一。

```json
{
  "projectRoot": "/path/to/project",
  "menu": {
    "parentPath": "Canvas",
    "name": "DemoMenu",
    "children": [
      {"type": "Label", "name": "Heading", "text": "Demo"},
      {"type": "Button", "name": "Start", "text": "Start"},
      {"type": "Button", "name": "Options", "text": "Options"}
    ]
  }
}
```

3. 在 Godot 的 SafeChangeDock 中选中预览。展开树查看操作及其原始参数，点击具体操作可定位已有节点。最近 20 个预览可切换。`STALE` 表示场景版本变化，文件内容仍会在确认和应用时重新核对。启用 `Require dock approval` 可要求当前编辑器会话对选中的完整计划批准后才应用。`Reject` 会阻止该计划在当前会话应用。重新启动编辑器会清空面板决定。
4. 点击 `Approve` 后将 `projectRoot` 和 `confirm: {planId, expectedRevision}` 传给 `sync_editor_review`。只传项目目录时它只查询面板状态。原有 `confirm_scene_change` 路径仍可用。应用始终单独调用 `apply_scene_change`。如果计划已过期，重新预览。
5. 调用 `verify_ui_layout`，传 `paths: ["Canvas/DemoMenu/Start", "Canvas/DemoMenu/Options"]` 和项目目录。它检查选定 Control 的可见性、空矩形、越界和同级重叠。项目视口坐标与运行时缩放可能不同。容器会计算子控件尺寸。菜单不会自动绑定按钮逻辑。
6. `capture_editor_viewport` 返回编辑器 2D 视口 PNG。用 `compare_screenshots` 比较两次响应中的 `sample`，参数为 `before` 和 `after`。返回 32×32 RGB 采样中任一通道差值大于 8 的像素数及平均差值。画面变化是否符合需求仍需结合断言和人工审查。
7. 点击 `Request rollback of latest` 后用 `sync_editor_review` 传 `projectRoot` 和 `rollbackPlanId`，或调用 `rollback_scene_change`。仅栈顶可回滚。需要保存时，另行预览和确认 `scene.save`。该保存也会占用一个栈位。`accept_scene_change` 会同时定稿更早的计划。

[查看 8 秒面板演示](assets/review-dock.gif)。下图为使用示例数据在 Godot 4.7.2 中独立渲染的面板。编辑器主题会影响颜色和间距。

![Godot 审查面板展示节点树、文字变更和批准按钮](assets/review-dock.png)

通用批量预览使用 `preview_scene_change` 的 `operations` 数组，每次 2–10 个内存场景操作，与单项 `operation` 互斥。每个操作都能引用前一步创建的节点。保存、脚本文件、设置和文件恢复必须单独预览。中途失败会逆序补偿，遇到 `ROLLBACK_FAILED` 要先检查实际状态和剩余操作。

## 回放真实输入

测试项目需在 Project Settings 的 Autoload 中手动注册 `res://addons/godot-safe-change-bridge/playtest_runtime.gd`，名称为 `SafePlaytest`。只在调试运行且调试器已连接时生效。普通场景编辑不需要安装该 Autoload。可将仓库的 `tests/godot-fixture/playtest.tscn` 复制到测试项目根目录，使用 `run_playtest` 执行以下步骤。

```json
{
  "projectRoot": "/path/to/project",
  "scenePath": "res://playtest.tscn",
  "steps": [
    {"action": "wait_scene", "scene": "res://playtest.tscn"},
    {"action": "wait_node", "path": "Start", "timeoutMs": 2000},
    {"action": "click", "path": "Start"},
    {"action": "assert_text", "path": "Start", "text": "Ready"},
    {"action": "input", "name": "ui_right"},
    {"action": "assert_text", "path": "Start", "text": "Playing"},
    {"action": "capture"},
    {"action": "capture", "path": "Start"}
  ]
}
```

无窗口测试请去掉两条 `capture`。每次最多 20 步、两张图。还支持 `assert_node`。约 15 秒内开始执行各步，单次等待最多 5 秒。首个失败会停止后续步骤。报告包含 `runId`、`passed`、步骤结果及诊断，客户端通过 MCP 图片内容接收 PNG。项目操作历史仅记录本次测试的场景、运行编号及结论。输入发送后请用断言验证实际效果。

传 `previewRepair: true` 时，若被测试场景仍在编辑器中打开，工具会使用首条受支持的 `scene.create_node` 诊断提示生成修复预览。检查 `repairPlan` 后照常确认、应用、按需保存，再次运行原测试。没有提示时请根据失败步骤定位原因。不会自动批准、写入或无限重试。

## 跨会话恢复

`file_checkpoints` 参数示例

```json
{
  "projectRoot": "/path/to/project",
  "request": {"action":"create", "paths":["res://main.tscn", "res://ui/hud.tscn"]}
}
```

- `create` 保存 1–10 个现有 UTF-8 文件，支持 `.gd`、`.tscn`、`.tres`，合计最多 512 KiB。仅采集磁盘内容，跳过内存中的未保存编辑。快照以 SHA-256 编号保存在项目的 `.godot/safe-change-checkpoints/`。清空 `.godot` 会移除这些副本。
- 同一工具用 `request: {action:"list"}` 获取 ID，用 `{action:"compare", id}` 查看内容差异，用 `{action:"delete", id}` 删除不再需要的副本。
- 调用 `preview_scene_change` 并传 `projectRoot`、`reason`、`operation: {kind:"checkpoint.restore", id}`。核对完整差异后确认和应用。恢复前检查整组文件并创建反向快照。每个文件单独替换，若后续失败则逆序恢复。跨文件写入不具备断电原子性。`ROLLBACK_FAILED` 时检查 `remaining` 和 `backupId`，先保护外部修改。恢复只写磁盘，请先处理未保存的标签页并在验证后重新加载受影响的文件。
- 单个 `.gd` 也可用 `create_checkpoint` 传 `scriptPath` 保存到 MCP 状态目录。用 `list_checkpoints`、`compare_checkpoint`、`preview_restore_checkpoint` 和 `delete_checkpoint` 管理 UUID 副本。恢复预览需要比较结果的 `currentRevision`，复用 `script.replace_range`。两类副本的编号和存储位置各自独立。

## 本地验收

```sh
npm run typecheck
npm test
npm run package:check
GODOT_BIN=/path/to/Godot node tests/godot-runtime-smoke.mjs
GODOT_BIN=/path/to/Godot node tests/starter-multiprocess-smoke.mjs
GODOT_RENDERED_SMOKE=1 GODOT_BIN=/path/to/Godot node tests/godot-runtime-smoke.mjs
```

按顺序执行，避免占用相同的本地端口。最后一项需要图形桌面。测试在临时项目中运行并清理，包含控件点击、状态变化、面板审批、拒绝、失败停止、跨编辑器重启和文件冲突。非 root 的 Unix 环境还会注入第二个文件写入失败。
