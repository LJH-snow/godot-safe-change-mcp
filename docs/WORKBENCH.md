# Guided changes / 分步变更

## First run / 首次使用

Start with [Orbit Courier](../examples/orbit/README.md) for a disposable end-to-end demo. For manual use, copy the full `godot-plugin` folder to `res://addons/godot-safe-change-bridge/` in a **trusted copy** of the project. Enable the editor plugin. For automated input, register `res://addons/godot-safe-change-bridge/playtest_runtime.gd` as the `SafePlaytest` debug autoload. Open a saved scene and resolve any unrelated unsaved changes. Start `npm run dev` from the matching checkout. Connect your client to `http://127.0.0.1:3000/mcp`.

先用[轨道信使](../examples/orbit/README.md)跑通隔离示例。手动连接时，将完整 `godot-plugin` 目录复制到受信任副本的 `res://addons/godot-safe-change-bridge/`，在项目设置中启用插件。自动试玩还需注册 `playtest_runtime.gd` 为 `SafePlaytest` 调试 Autoload。打开已保存的场景，处理未保存的其他修改。用配套源码执行 `npm run dev`，连接上述 MCP 地址。试玩会执行游戏脚本，编辑器的运行前保存偏好可能生效。

1. Call `project_doctor` with the absolute `projectRoot`. Check version agreement, scene, renderer, autoload and `fixes`. The dock shows listener state, replay progress and a stop button. 用绝对项目路径检查版本、场景、图形模式和配置建议。面板显示监听状态与试玩进度，可停止试玩。
2. Use `project_dependencies` for resource links, instances, script inheritance, signals and node paths. `analyze_change_impact` finds more literal candidates. `preview_safe_rename` only considers saved leaves with a single declaration and no other matches. It leaves cross-file edits for review. 依赖图提供文件和行号。动态路径、UID、二进制文件、隐藏目录和无法读取的目录可能遗漏。`missing` 表示索引未找到，需人工核实。文本扫描限制为单文件 2 MiB、总量 24 MiB，图最多各返回 1500 个节点和关系。重命名前请复核运行时引用。
3. For a stored acceptance task, use `plan_feature` with `title`, `scenePath`, `projectRoot` and `checks` such as `[{"nodePath":"Launch","expectedProperties":[{"property":"text","expected":"Launch"}]}]`. It expands supplied checks into ordered editor verification and one scene run. Advance with `advance_task`. `list_tasks` returns up to 50 recent tasks. Use `get_task`, `task_timeline`, `pause_task`, `resume_task` and `generate_task_report` with the task ID. 任务保存在项目 `.godot-safe-change/tasks/`。重启后可查找进度，检查租约后继续。编辑器重启会丢失 UndoRedo 历史。

## Repair and replay / 修复与重测

With Orbit's `main.tscn` open, send this to `run_repair_loop`. 用示例副本的绝对路径替换下方路径。

```json
{
  "projectRoot":"/path/to/orbit",
  "request":{"maxRepairs":2,"test":{"scenePath":"res://main.tscn","steps":[
    {"action":"layout","width":640,"height":360,"paths":["Mission","Launch"]},
    {"action":"assert_text","path":"Launch","text":"Launch"},
    {"action":"click","path":"Launch"},
    {"action":"assert_text","path":"Mission","text":"IN ORBIT"},
    {"action":"profile","frames":30,"maxP95Ms":50}
  ]}}
}
```

At each `await_confirmation`, review `plan.diff`. Call `confirm_scene_change` with `projectRoot`, `planId` and `expectedRevision` after approval. For dock approval also approve the matching plan in Godot. Continue with `run_repair_loop` using `{"projectRoot":"/path/to/orbit","request":{"confirmedPlanId":"<planId>"}}`. This applies that plan. The separate `scene.save` writes the entire scene. Review and confirm it too. The loop then reruns the test. To decline, do not continue. To undo, send `rollback_scene_change` for each returned ID in `rollbackOrder`.

每次返回 `await_confirmation` 都要查看差异并单独确认，再传回对应 ID 继续。第一次应用内存修改，第二次写入整个场景并自动复测。拒绝时停止调用。需要撤销时按 `rollbackOrder` 依次回滚。最多允许 1–3 轮修复，相同差异、缺少修复建议或超限会停止。断线、错误、计划过期或服务重启后先查看 `list_applied_plans` 和 `operation_history`，避免重复应用。续接记录仅保留在当前服务内存中，最多 32 条，10 分钟有效。长期保护使用 [文件检查点](VERIFIED_WORKFLOW.md) 和版本控制。

`verify_feature` runs checks without proposing changes. `diagnose_failure` classifies supplied diagnostics. `preview_fix` reruns the supplied steps and can propose a matching Button/Label text fix or a supported diagnostic node-creation hint. `run_playtest` combines these with `previewRepair`. An assertion must reflect the desired behavior. Review localization and runtime-generated text manually. The [client loop](../scripts/repair-loop.mjs) demonstrates the same approvals across standard tool calls.

`layout` changes the logical game viewport until the run ends. Compare `viewport` and physical `window` separately. It checks selected Control bounds and sibling overlap. `profile` samples 3–120 process frames and returns p95 time, FPS, node count, orphan count, memory and draw calls. Compare equivalent scenes and hardware. Headless draw counts may be zero. Use `capture` after a layout step to inspect the result, up to two images per run. 截图与断言文本可能包含项目内容。布局测试使用逻辑视口，无法代表真实设备的安全区、触控或系统缩放。性能数据用于回归观察，不能单凭短采样判断内存泄漏。
