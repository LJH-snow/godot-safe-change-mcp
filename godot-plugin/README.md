# Godot Safe Change Bridge

This folder is the Godot-side EditorPlugin adapter for the TypeScript MCP server.

## Install

Copy this folder into a Godot project as:

~~~text
res://addons/godot-safe-change-bridge/
~~~

Enable Godot Safe Change Bridge in Project Settings > Plugins. The plugin starts a loopback-only HTTP server at 127.0.0.1:8765.

## Enabled routes

- POST /v1/context returns the current project, edited scene, selection, open scenes, run state and collected diagnostics.
- POST /v1/search returns read-only matches for scenes, nodes, scripts and resources from the editor filesystem and current scene tree.
- POST /v1/signals/read returns current-scene signal declarations, method names, existing in-scene connections, and a scene revision for preview validation.
- POST /v1/scripts/read returns a read-only script snapshot and content revision for safe preview generation.
- Script replace apply uses a bounded .gd path, expected file revision, temporary file and atomic rename; rollback restores the captured original content.
- POST /v1/changes/apply accepts one bounded scene operation, including scene.create_node, scene.instantiate_scene, scene.set_property, scene.attach_script, scene.detach_script and scene.disconnect_signal, and commits scene changes through EditorUndoRedoManager.
- scene.connect_signal and scene.disconnect_signal validate a current-scene signal, target method and exact connection, then record inverse callbacks in UndoRedo with the normal scene revision guard.
- POST /v1/changes/apply stacks plans: when a plan is already applied, its rollback state is snapshotted below the new plan (at most 20 rollbackable plans per editor), and a failed apply restores it unchanged.
- POST /v1/changes/rollback undoes only the latest applied plan when its plan ID and revision still match; after a successful rollback the next older applied plan becomes the latest one again.
- Each editor process has a random editorSessionId, reported in /v1/context and in every apply report. A rollback request may carry the editorSessionId that applied the plan; when it names an ended session and this editor does not hold the plan, the bridge returns EDITOR_SESSION_ENDED (409, with appliedSessionId and currentSessionId) without touching the project.
- POST /v1/changes/accept with {"projectRoot": ..., "planId": ...} releases the rollback state of that plan and every older applied plan in this editor and reports releasedPlanIds and remainingPlanIds. It never changes scenes or files; a plan with pending project-setting recovery cannot be accepted.
- scene.save saves only the scene currently open in the editor (EditorInterface.save_scene) after checking the scene revision and the .tscn file revision. The original bytes are kept, so rollback restores them through the same atomic write and file revision guard as resource changes; the in-memory scene is not touched, and an externally edited file is never overwritten.
- scene.detach_script clears only a node's existing project-local GDScript and records the original Script resource in UndoRedo for revision-guarded rollback.
- scene.instantiate_scene loads an existing project-local PackedScene, assigns the instance root to the edited scene owner, and records add/remove callbacks in UndoRedo; the source scene revision is checked before apply.
- POST /v1/project-settings/read returns one typed snapshot from the allowlisted project.godot settings. It is a project-level route and does not require a current scene; an unconfigured application/run/main_scene is reported as exists=false and value=null.
- POST /v1/project-settings/recovery reports the pending project-setting recovery status (pending, settingKey, phase, journalPresent) and optionally re-runs the startup journal scan with {"projectRoot": ..., "action": "scan"}. It is read-only plus scan; it never mutates settings directly.
- project.setting.set accepts exactly application/run/main_scene, display/window/size/viewport_width, or display/window/size/viewport_height. Main-scene writes require an existing project-local res:// .tscn, or a uid:// reference that the editor's ResourceUID registry resolves to one; the persisted value keeps the exact form supplied (path or uid). Viewport writes require integers from 1 through 16384.
- POST /v1/run/current starts the current saved scene and returns a run snapshot.
- POST /v1/run/status returns the current snapshot for the requested run ID.

### Project-setting hardening

For project.setting.set, the bridge derives the revision from the complete project.godot byte content at preview, confirmation, apply, and rollback. It separately reads the file from disk with ConfigFile to produce the typed key snapshot and to verify the persisted value after ProjectSettings.save(); an in-memory ProjectSettings value alone is not treated as sufficient readback.

Apply and rollback capture the original and attempted project.godot bytes. If persistence or verification cannot be completed, recovery writes the captured bytes through a temporary file and atomic rename, then compares the resulting bytes and revision. Recovery failures return structured error details with recoveryRequired and phase (for example save, verify, rollback, or rollback-verify); while a recovery is pending, another apply returns PROJECT_BUSY with the pending phase until recovery can be completed.

Every apply and rollback runs inside a project change lock: an atomic directory create at res://.godot/godot-safe-change/change-owner.lock with an owner.json record (owner process, purpose, 30-second TTL). A second editor instance that tries to mutate while a live lock exists receives PROJECT_BUSY with the owner details; a lock whose TTL expired is removed and taken over; if the lock directory cannot be created or removed for filesystem reasons the plugin logs a warning and continues under the full revision guards (the lock is advisory serialization, not a correctness mechanism). Before mutating, an editor with no in-memory change state also re-scans the recovery journal, so an editor that starts while another one crashed with pending recovery adopts that recovery instead of overwriting it.

Rollback never overwrites an external project.godot edit. It restores bytes only when the file still matches the applied byte snapshot (or is already the original snapshot); otherwise it returns REVISION_CONFLICT and preserves the current file, including during a pending recovery.

While a recovery is pending, the transaction (original/applied bytes and revisions, phase, plan id) is mirrored to a journal at res://.godot/godot-safe-change/project-settings-recovery.json, and /v1/context exposes a projectSettingRecovery status. On editor startup — and before any mutation in an editor that holds no in-memory change state — the plugin scans that journal: if the file still matches the journaled applied bytes it restores the original bytes through the same atomic path and clears the journal; if the file already matches the original bytes it only clears the journal; if the bytes differ from both (an external edit) it adopts the journal as pending recovery with phase external-edit, keeps the user's bytes untouched, and continues to return PROJECT_BUSY for new applies until recovery completes. The journal is written inside the project's .godot cache directory and is removed whenever recovery completes cleanly.

The server validates that projectRoot is the project currently open in the editor. It does not expose arbitrary GDScript, shell commands, file writes, method names or Godot object RPC. These statements describe the bounded implementation and its evidence scope; they are not a complete security audit.

## Diagnostics

The plugin tracks run lifecycle output and accepts bounded diagnostic messages through the Godot debugger channel godot_safe_change. A project scene may send severity, message, source, line, NodePath and a validated scene.create_node repair hint to make it visible to the MCP run result.

The TypeScript server polls /v1/run/status until the scene stops, fails, or the requested timeout expires.

## Review and verification

The dock receives previews through `POST /v1/review`. Select an operation to see its parameters and diff. Enable **Require dock approval** to require approval in this editor session. Click Approve, then use `sync_editor_review` with `projectRoot` and `confirm` containing `planId` and `expectedRevision`. Apply separately. Rejection blocks that plan in this session. A rollback request is consumed by `sync_editor_review` with `rollbackPlanId` through the coordinator.

`POST /v1/layout` checks selected Controls. `POST /v1/viewport` captures the rendered 2D viewport. For `POST /v1/playtest`, register `res://addons/godot-safe-change-bridge/playtest_runtime.gd` as **SafePlaytest** under Project Settings → Autoload in a trusted test project. The helper requires a debug build with an active debugger. A run executes the project's own code and uses the editor's run preferences. Resolve unsaved edits first. Stop and remove the autoload before removing the plugin folder.

`POST /v1/checkpoints` manages saved UTF-8 `.gd`, `.tscn` and `.tres` snapshots inside `.godot/safe-change-checkpoints/`. Restore through a standalone `checkpoint.restore` plan. The operation replaces files on disk. Reload affected tabs after verification. Clearing `.godot` removes these snapshots. Multi-file recovery uses reverse compensation and cannot guarantee atomicity across a process or power failure.

`POST /v1/doctor` reports the installed bridge version, engine, display, active scene, approval setting and optional SafePlaytest configuration. The dock displays replay progress and provides a stop button during a run. See the [bilingual replay guide](../docs/WORKBENCH.md) and [Orbit Courier](../examples/orbit/README.md).
