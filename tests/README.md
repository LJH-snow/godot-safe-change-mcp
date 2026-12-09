# Test boundaries

Automated coverage currently includes:

- contracts and application: preview, explicit confirmation, revision conflicts, property-specific diffs, active-plan identity, apply reports and run diagnostics through a fake bridge;
- change contracts: strict visible/position/size/text/color value shapes, finite numeric ranges, safe relative NodePaths, scene subtree deletion/reparent/rename/duplicate preview/apply/rollback checks, and project-local script/resource identifiers;
- search index: read-only scene/script/resource/node matching, signal declarations, input actions, truncation and symlink safety;
- operation audit: lifecycle operation IDs, inputs, outputs, revisions, failure evidence and JSONL restart recovery;
- task contract boundaries: unique step IDs, slug-safe task IDs, lease TTL limits, inclusive timeline time ranges and bounded timeline limits;
- project lease: atomic owner acquisition, concurrent-owner rejection and expired-lease recovery;
- multi-process lease recovery: independent worker processes, stable `PROJECT_BUSY`, single expired-lease takeover, crashed running-step recovery and operation ID continuity;
- task lease/recovery: acquire, renew, release, heartbeat failure pause, same-window and cross-window TTL takeover, interrupted-step operationId recovery, filtered task timeline and conflict handling;
- diagnostics: source/line/NodePath association and preview generation from explicit repair hints;
- script and resource changes: bounded .gd/resource replacement, new script creation with path/content gates, temporary-file atomic apply, file revision guard, user-edit conflict and rollback;
- scene changes: UndoRedo-backed create, property, signal connect/disconnect, group membership, sibling reorder, unique-name exposure and script-attachment operations with rollback history/version/action guards;
- input actions: bounded ProjectSettings key addition/removal/replacement for physical keys, direct-plugin rejection of equal, logical, duplicate and occupied keys, settings revision guard and rollback after external edits;
- project settings: bounded project.setting.set coverage for the exact three-key allowlist (main scene and viewport dimensions), project-level preview/apply/rollback without a current scene, unconfigured main-scene exists=false/value=null snapshots, integer/path/uid bounds, strict payloads, full project.godot byte revisions, independent ConfigFile disk readback after ProjectSettings.save(), verbatim path/uid snapshots, no-op rejection, byte-preserving atomic recovery, structured recoveryRequired/phase handling, rollback conflict preservation after external edits, cross-editor change-lock rejection and stale takeover, and pre-mutation adoption of a crashed editor's recovery journal;
- autoload management: bounded project.godot singleton registration/removal with name and script-path gates, settings revision guard, save-failure restoration and rollback;
- multi-step tasks: bounded task state machine with apply/rollback/run/scene/resource/diagnostics verification and diagnostic-repair preview+apply steps, pause/resume/cancel transitions, explicit lease acquire/renew/release, retry budget, project-directory persistence and restart recovery; repair apply is gated by a separate confirmation and can chain a rerun with diagnostics threshold verification that tolerates an already-applied plan on retry;
- HTTP bridge: loopback protocol envelopes, context/search/apply requests, current-scene and specified-scene run status polling, and an actionable EDITOR_UNAVAILABLE error when the bridge endpoint answers with a non-protocol payload;
- plugin boundary: fixed TCPServer transport, independent validation of forged apply/rollback requests, unchanged project state after rejected payloads, context/apply/rollback/run/run-scene routes, safe paths and forbidden-operation checks.
- real Godot integration: two MCP processes sharing one EditorPlugin bridge, starter and fixture lease contention, write apply rejection, forced owner termination, TTL takeover, and task execution plus rollback through the real bridge.

Run the automated suite with:

~~~bash
npm test
~~~

验证发布包边界：

~~~bash
npm run package:check
~~~

该检查会构建并打包，然后在临时消费者中验证 bin/mcp-server.mjs、MCP bundle 和 Godot 插件文件，并拒绝 tests、src、.agents 和计划/进度文件进入 tarball；本机受 npm 脚本白名单限制时会使用 tarball 解包 fallback。

## Godot manual acceptance

The real EditorPlugin check uses godot-fixture and requires a local Godot 4.x editor. The repository smoke harness runs the same flow with Godot 4.7.2 when `GODOT_BIN` is available; the Linux workflow wraps it in `xvfb-run` because a launched scene may require a display.

1. Copy godot-plugin into tests/godot-fixture as res://addons/godot-safe-change-bridge/.
2. Open a saved scene with a Node2D root and enable the plugin.
3. Start the MCP server with npm run dev and open its Inspector.
4. Call editor_context with the absolute Godot project path and verify connection, currentScene and revision.
5. Call search_project for Main, diagnostic, main and theme; verify node, script, scene and resource results include paths and NodePath where applicable.
6. Verify currentScene.nodes includes the full scene tree and safe properties such as position, visible, text or color.
7. Call preview_scene_change for a Node2D named SafeMarker under parentPath . Verify that only a diff is returned.
7a. Preview, confirm, apply, and roll back a signal connection from Canvas/Title.visibility_changed to the scene root method _ready; unknown signals, missing methods, duplicate connections, and unsafe NodePaths must be rejected.
7b. Preview, confirm, apply, and roll back an exact disconnect of that signal connection; an absent tuple must be rejected without touching other connections.
7c. Preview, confirm, apply, and roll back a scene.add_group on the scene root; a duplicate add and a remove_group on an absent membership must be rejected, and editor_context must expose the node's groups.
7d. Preview, confirm, apply, and roll back a scene.reorder_node moving a fixture node to a new sibling index; verify editor_context reports the new order after apply and the original order after rollback, and a same-index reorder must be rejected.
7e. Preview, confirm, apply, and roll back a scene.set_unique_name on a fixture node; verify editor_context reports the flag after apply and its absence after rollback, and a same-state toggle must be rejected.
7f. Create a node, then preview, confirm, and apply a scene.save of res://main.tscn: the file must contain the new node, a scene.save of a scene that is not open must be rejected, an external edit of the saved file must block rollback without being overwritten, and rolling back the save must restore the original bytes exactly while the in-memory node remains.
8. Send a direct loopback `/v1/changes/apply` request with `nodePath: "../Canvas"` and verify the plugin itself returns HTTP 400 with `VALIDATION_FAILED`, without relying on MCP/Zod validation.
9. Call confirm_scene_change with the returned planId and expectedRevision.
10. Call apply_scene_change and verify the node appears in the scene tree and the report contains an undo label and new revision.
11. Call rollback_scene_change while the applied revision is current and verify the node is undone with a rolled_back report.
12. For `scene.set_property`, round-trip visible, position, rotation_degrees, scale, size, text and color on compatible fixture nodes; verify each revision changes on apply, the property value changes, the UndoRedo label is specific, and rollback restores the prior value.
13. Instantiate `res://instance_source.tscn` under the current scene root, verify the instance and child NodePaths appear after apply and disappear after rollback; a source-file revision change before apply must be rejected.
14. Attach `res://diagnostic_scene.gd` to the fixture's scriptless node, verify the script path appears after apply and returns to null after rollback; then detach the scene root's existing script and verify apply returns its path to null and rollback restores it; a second rollback must be rejected.
14a. Preview, confirm, and apply a script.create_file on a new project path, verify /v1/scripts/read returns the created content, then roll back and verify the file is deleted; a duplicate creation must be rejected.
15. Run run_current_scene and verify the returned run ID, status and diagnostics.
16. Call run_scene with `res://main.tscn` and verify the custom-scene output, run ID and stopped diagnostics; also verify a `.gd` or traversal path is rejected before the bridge.
17. Change the scene after apply and verify rollback_scene_change returns REVISION_CONFLICT; change a resource after apply and verify its user edit remains after the rejected rollback.
18. Call create_task with run, verify_resource_state, preview_diagnostic_repair carrying a bounded repairHint, apply_diagnostic_repair, rerun and verify_diagnostics steps; verify resource revision/match evidence and timeline links the run/diagnostic/plan, preview pauses, and apply succeeds only after confirm_scene_change; adding `rerunDiagnostics` thresholds to the apply step must rerun the referenced scene inside the step and record the passed verification, and a threshold failure must be retryable without re-applying the plan.
19. Create a second task, pause it and verify advance_task returns TASK_INVALID_STATUS; resume, advance once, then cancel and verify the remaining steps become "cancelled".
20. Restart the MCP server and call get_task; verify the task state is restored from `.godot-safe-change/tasks/` inside the project.
21. Call create_task with a `verify_script_state` step on a project script and verify contains/matchCounts assertions pass with bounded evidence; change the script and verify the revision conflict, then verify a failed assertion records observed/expected in the timeline without returning the script body.
22. Preview, confirm, and apply a project.autoload.add for an existing project script, verify the read snapshot reports the registration, then roll back and verify the autoload is gone; a duplicate registration must be rejected.
23. For `project.setting.set`, read all three allowlisted keys, including an unconfigured main scene as `exists=false`/`value=null`; preview a bounded viewport change without a current scene, confirm/apply it, verify `ProjectSettings.save()` persistence plus independent ConfigFile disk readback and changed full-file revision, reject no-op and forged payloads, preserve an external edit during rollback conflict, then restore and complete rollback; also reject a missing main scene, round-trip an existing `.tscn` path, and round-trip a registered `uid://` main-scene reference without changing its persisted form.
24. Exercise project-setting save/readback/rollback recovery failures and verify structured `recoveryRequired` plus `phase` details, byte-preserving atomic restoration, pending-recovery apply blocking, and retry behavior; never overwrite a file that differs from the captured applied bytes.
25. For the uid main-scene path, verify the TypeScript contract accepts only the bounded `uid://<identifier>` shape, the Godot plugin resolves it through `ResourceUID` to an existing project-local `.tscn`, and an unknown uid returns `VALIDATION_FAILED` during apply without changing project.godot.
26. On POSIX systems, make the project directory read-only and verify a project.setting.set apply returns `OPERATION_REJECTED` with `phase=save` and `recoveryRequired=false` while project.godot stays byte-identical, then applies and rolls back cleanly after permissions are restored; with the applied state in place, verify a read-only directory makes rollback return `phase=rollback` with `recoveryRequired=true`, that the pending recovery is mirrored to the `.godot` journal while the applied value stays readable, and that a rollback retry after restoring permissions completes with the original bytes and clears the recovery state.
27. For the cross-editor change lock, verify an apply while a foreign owner record holds a live lock returns `PROJECT_BUSY` with the owner id and leaves project.godot unchanged, that an expired lock is removed and taken over by the next apply, and that an editor with no in-memory change state adopts a pending recovery journal before mutating: the apply returns `PROJECT_BUSY` with `phase=external-edit`, and after the user bytes are restored a recovery scan clears the state so a fresh plan applies and rolls back normally.

The first write-operation test must keep preview, confirmation, apply and rollback as separate states. These checks describe the tested bounded contract and are not a complete security audit.
