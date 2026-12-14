@tool
extends EditorPlugin

const SafeChangeBridgeServer = preload("res://addons/godot-safe-change-bridge/bridge_server.gd")
const SafeChangeDiagnosticsDebugger = preload("res://addons/godot-safe-change-bridge/diagnostics_debugger.gd")
const BRIDGE_PORT := 8765
const ALLOWED_NODE_TYPES := {
    "Node": true,
    "Node2D": true,
    "Control": true,
    "Label": true,
    "Button": true,
    "VBoxContainer": true,
    "ColorRect": true,
    "Sprite2D": true,
    "Marker2D": true,
    "Camera2D": true,
    "Timer": true,
    "AudioStreamPlayer": true,
    "CharacterBody2D": true,
    "StaticBody2D": true,
    "Area2D": true,
    "CollisionShape2D": true,
}
const ALLOWED_PROJECT_SETTINGS := {
    "application/run/main_scene": "scene_path",
    "display/window/size/viewport_width": "integer",
    "display/window/size/viewport_height": "integer",
}
const RECOVERY_JOURNAL_DIR := "res://.godot/godot-safe-change"
const RECOVERY_JOURNAL_PATH := "res://.godot/godot-safe-change/project-settings-recovery.json"
const RECOVERY_JOURNAL_SCHEMA_VERSION := "0.1"
const CHANGE_LOCK_DIR := "res://.godot/godot-safe-change/change-owner.lock"
const CHANGE_LOCK_OWNER_PATH := "res://.godot/godot-safe-change/change-owner.lock/owner.json"
const CHANGE_LOCK_SCHEMA_VERSION := "0.1"
const CHANGE_LOCK_TTL_SECONDS := 30.0
# Rollbackable applied plans held by this editor (the live top plus the stack below it).
const MAX_APPLIED_PLANS := 20
# Most operations one change plan may carry; only in-memory scene operations combine.
const MAX_OPERATIONS_PER_PLAN := 10
const BATCHABLE_OPERATION_KINDS := [
    "scene.create_node",
    "scene.delete_node",
    "scene.rename_node",
    "scene.reparent_node",
    "scene.duplicate_node",
    "scene.reorder_node",
    "scene.instantiate_scene",
    "scene.set_property",
    "scene.attach_script",
    "scene.detach_script",
    "scene.connect_signal",
    "scene.disconnect_signal",
    "scene.add_group",
    "scene.remove_group",
    "scene.set_unique_name",
]
# Every field that describes the latest applied plan. A new apply snapshots these
# into applied_stack so older plans stay rollbackable in last-in, first-out order.
const APPLIED_STATE_FIELDS := [
    "last_applied_plan_id",
    "last_applied_revision",
    "last_applied_kind",
    "last_applied_undo_history_id",
    "last_applied_undo_version",
    "last_applied_undo_action",
    "last_applied_undo_label",
    "last_applied_scene_path",
    "last_batch_positions",
    "last_script_path",
    "last_script_original_content",
    "last_script_applied_revision",
    "last_script_did_not_exist",
    "last_backup_id",
    "last_resource_path",
    "last_resource_original_content",
    "last_resource_applied_revision",
    "last_input_action_name",
    "last_input_action_original_setting",
    "last_input_action_applied_revision",
    "last_autoload_name",
    "last_autoload_original_setting",
    "last_autoload_applied_revision",
    "last_project_setting_key",
    "last_project_setting_original_exists",
    "last_project_setting_original_value",
    "last_project_setting_original_effective_value",
    "last_project_setting_original_bytes",
    "last_project_setting_original_revision",
    "last_project_setting_applied_value",
    "last_project_setting_applied_bytes",
    "last_project_setting_applied_revision",
    "last_project_setting_pending_recovery",
    "last_project_setting_recovery_phase",
]

var review := preload("res://addons/godot-safe-change-bridge/review_dock.gd").new()
const FileCheckpoints := preload("res://addons/godot-safe-change-bridge/file_checkpoints.gd")
var last_backup_id := ""
const Visual := preload("res://addons/godot-safe-change-bridge/visual.gd")
var next_review_check := 0
var test_steps: Array = []
var replay_status := ""
var replay_stop := Button.new()
var test_id := ""
var test_session := -1
var test_report: Dictionary = {}
var dock: PanelContainer
var status_label: Label
var bridge_server: SafeChangeBridgeServer
var diagnostics_debugger: SafeChangeDiagnosticsDebugger
var bridge_status := "stopped"
var run_status := "idle"
var run_id := ""
var run_scene_path := ""
var run_started_at := 0
var last_applied_plan_id := ""
var last_applied_revision := ""
var last_applied_kind := ""
var last_applied_undo_history_id := -1
var last_applied_undo_version := -1
var last_applied_undo_action := -1
var last_applied_undo_label := ""
var last_applied_scene_path := ""
# Scene UndoRedo position after each operation of a multi-operation plan, in apply order.
var last_batch_positions: Array = []
var last_script_path := ""
var last_script_original_content := ""
var last_script_applied_revision := ""
var last_script_did_not_exist := false
var last_resource_path := ""
var last_resource_original_content := ""
var last_resource_applied_revision := ""
var last_input_action_name := ""
var last_input_action_original_setting: Variant = null
var last_input_action_applied_revision := ""
var last_autoload_name := ""
var last_autoload_original_setting: Variant = null
var last_autoload_applied_revision := ""
var last_project_setting_key := ""
var last_project_setting_original_exists := false
var last_project_setting_original_value: Variant = null
var last_project_setting_original_effective_value: Variant = null
var last_project_setting_original_bytes := PackedByteArray()
var last_project_setting_original_revision := ""
var last_project_setting_applied_value: Variant = null
var last_project_setting_applied_bytes := PackedByteArray()
var last_project_setting_applied_revision := ""
var last_project_setting_pending_recovery := false
var last_project_setting_recovery_phase := ""
# Snapshots of older applied plans, oldest first; the live last_* fields are the top.
var applied_stack: Array = []
# Identifies this editor process; rollback state never survives a restart.
var editor_session_id := ""
var empty_applied_state: Dictionary = {}
var diagnostics := {
    "output": [],
    "warnings": [],
    "errors": [],
}

func _init() -> void:
    empty_applied_state = _capture_applied_state()
    editor_session_id = Crypto.new().generate_random_bytes(16).hex_encode()

func _enter_tree() -> void:
    _create_dock()
    var configured_port := int(ProjectSettings.get_setting("godot_safe_change/bridge_port", BRIDGE_PORT))
    if configured_port < 1 or configured_port > 65535:
        configured_port = BRIDGE_PORT
    bridge_server = SafeChangeBridgeServer.new(self, configured_port)
    var listen_error := bridge_server.start()
    bridge_status = "connected" if listen_error == OK else "error"

    diagnostics_debugger = SafeChangeDiagnosticsDebugger.new()
    diagnostics_debugger.configure(self)
    add_debugger_plugin(diagnostics_debugger)
    set_process(true)
    _scan_persistent_project_setting_recovery()
    _refresh_status_label()

func _exit_tree() -> void:
    _write_project_setting_recovery_journal()
    set_process(false)
    if diagnostics_debugger != null:
        remove_debugger_plugin(diagnostics_debugger)
        diagnostics_debugger = null
    if bridge_server != null:
        bridge_server.stop()
        bridge_server = null
    if is_instance_valid(dock):
        remove_control_from_docks(dock)
        dock.queue_free()
        dock = null

func _process(_delta: float) -> void:
    if bridge_server != null:
        bridge_server.poll()
    _update_run_state()
    if review.decision in ["pending", "approved"] and Time.get_ticks_msec() >= next_review_check:
        next_review_check = Time.get_ticks_msec() + 1500
        var root := EditorInterface.get_edited_scene_root()
        review.update_revision(_current_revision(root, root.scene_file_path if root != null else ""))
    if not test_id.is_empty() and Time.get_ticks_msec() - run_started_at > 30000:
        _finish_test()
    _refresh_status_label()

func handle_bridge_request(method: String, path: String, body: Variant) -> Dictionary:
    if method != "POST":
        return _failure("UNSAFE_OPERATION", "Only POST requests are accepted by the local bridge.", 405)

    var project_error := _validate_project(body)
    if not project_error.is_empty():
        return project_error

    match path:
        "/v1/doctor":
            var config := ConfigFile.new()
            config.load("res://addons/godot-safe-change-bridge/plugin.cfg")
            var scene := EditorInterface.get_edited_scene_root()
            return _success("report", {
                "plugin": config.get_value("plugin", "version", "unknown"),
                "engine": Engine.get_version_info().string,
                "display": DisplayServer.get_name(),
                "scene": scene.scene_file_path if scene else "",
                "autoload": _has_playtest(),
                "running": EditorInterface.is_playing_scene(),
                "approval": review.require_approval.button_pressed,
            })
        "/v1/checkpoints":
            var action: Variant = body.get("action")
            var id := String(body.get("id", ""))
            if action == "create" and body.get("paths") is Array:
                id = FileCheckpoints.save(FileCheckpoints.read_set(body.paths))
                if id.is_empty():
                    return _failure("OPERATION_REJECTED", "Check the project paths, file types and combined 512 KiB limit.")
                return _success("report", {"id":id, "paths":body.paths})
            if action == "list":
                var ids := []
                var directory := DirAccess.open(FileCheckpoints.DIRECTORY)
                if directory != null:
                    for file in directory.get_files():
                        if file.ends_with(".json") and FileCheckpoints.valid_id(file.get_basename()):
                            ids.append(file.get_basename())
                return _success("report", {"ids":ids})
            if action == "compare":
                var comparison := FileCheckpoints.compare(id)
                if not comparison.is_empty():
                    return _success("report", comparison)
            if action == "delete" and FileCheckpoints.valid_id(id):
                var in_use := [last_backup_id, last_resource_applied_revision]
                for entry in applied_stack:
                    in_use.append(entry.last_backup_id)
                    in_use.append(entry.last_resource_applied_revision)
                if in_use.has(id):
                    return _failure("PROJECT_BUSY", "An undo entry still needs this checkpoint.", 409)
                if DirAccess.remove_absolute(FileCheckpoints.DIRECTORY.path_join(id + ".json")) == OK:
                    return _success("report", {"deleted":id})
            return _failure("VALIDATION_FAILED", "Unknown checkpoint or unavailable files.")
        "/v1/viewport":
            if DisplayServer.get_name() == "headless":
                return _failure("OPERATION_REJECTED", "A rendered editor viewport is required.")
            var viewport := EditorInterface.get_editor_viewport_2d()
            if viewport == null or viewport.get_texture() == null:
                return _failure("OPERATION_REJECTED", "2D viewport unavailable.")
            var image := viewport.get_texture().get_image()
            if image == null or image.is_empty():
                return _failure("OPERATION_REJECTED", "No rendered frame.")
            return _success("report", Visual.encode(image))
        "/v1/layout":
            var root := EditorInterface.get_edited_scene_root()
            var paths: Variant = body.get("paths")
            if root == null or not paths is Array or paths.is_empty() or paths.size() > 64:
                return _failure("VALIDATION_FAILED", "Select 1-64 controls in an open scene.")
            for target in paths:
                if not target is String or not _is_safe_node_path(target):
                    return _failure("VALIDATION_FAILED", "Invalid control path.")
            return _success("report", Visual.layout(root, paths))
        "/v1/playtest":
            return _playtest(body)
        "/v1/review":
            if body.has("plan"):
                var plan: Variant = body.plan
                if not plan is Dictionary or not plan.get("planId") is String or not plan.get("reason") is String or not plan.get("operations") is Array or not plan.get("diff") is Array or plan.operations.size() != plan.diff.size() or plan.diff.is_empty() or plan.diff.size() > MAX_OPERATIONS_PER_PLAN:
                    return _failure("VALIDATION_FAILED", "Invalid dock preview.")
                for i in range(plan.diff.size()):
                    if not plan.operations[i] is Dictionary or not plan.diff[i] is Dictionary or not plan.diff[i].get("summary") is String or not plan.diff[i].get("kind") is String:
                        return _failure("VALIDATION_FAILED", "Invalid dock entry.")
                review.present(plan)
            return _success("report", {"planId": review.plan.get("planId", ""), "decision": review.decision, "rollbackRequest": review.rollback_request, "approvalRequired": review.require_approval.button_pressed})
        "/v1/context":
            return _success("context", _editor_context())
        "/v1/changes/apply":
            var applied := _apply_change(body)
            review.update_stack(_applied_plan_ids())
            return applied
        "/v1/changes/rollback":
            var result := _rollback_change(body)
            review.update_stack(_applied_plan_ids())
            return result
        "/v1/changes/accept":
            var accepted := _accept_change(body)
            review.update_stack(_applied_plan_ids())
            return accepted
        "/v1/search":
            return _search_project(body)
        "/v1/scripts/read":
            return _read_script(body)
        "/v1/resources/read":
            return _read_resource(body)
        "/v1/input-actions/read":
            return _read_input_action(body)
        "/v1/autoloads/read":
            return _read_autoload(body)
        "/v1/project-settings/read":
            return _read_project_setting(body)
        "/v1/project-settings/recovery":
            return _read_project_setting_recovery(body)
        "/v1/signals/read":
            return _read_scene_signals()
        "/v1/run/current":
            return _run_current_scene()
        "/v1/run/scene":
            return _run_specific_scene(body)
        "/v1/run/status":
            return _run_status_response(body)
        _:
            return _failure("UNSAFE_OPERATION", "The requested bridge route is not enabled.", 404)

func record_debugger_message(data: Array) -> void:
    if data.size() < 2:
        return
    var severity := String(data[0]).to_lower()
    var message := String(data[1])
    var entry := {"message": message}
    if data.size() > 2 and String(data[2]) != "":
        entry["source"] = String(data[2])
    if data.size() > 3 and int(data[3]) >= 0:
        entry["line"] = int(data[3])
    if data.size() > 4 and String(data[4]) != "":
        entry["nodePath"] = String(data[4])
    if data.size() > 5 and typeof(data[5]) == TYPE_DICTIONARY:
        var repair_hint := _safe_repair_hint(data[5])
        if not repair_hint.is_empty():
            entry["repairHint"] = repair_hint
    if severity == "run_complete":
        run_status = "stopped"
        diagnostics["output"].append(message)
    elif severity == "error":
        diagnostics["errors"].append(entry)
    elif severity == "warning":
        diagnostics["warnings"].append(entry)
    else:
        diagnostics["output"].append(message)

func _safe_repair_hint(value: Dictionary) -> Dictionary:
    var node_type := String(value.get("nodeType", ""))
    var parent_path := String(value.get("parentPath", ""))
    var node_name := String(value.get("nodeName", ""))
    var reason := String(value.get("reason", ""))
    if String(value.get("kind", "")) != "scene.create_node":
        return {}
    if not ALLOWED_NODE_TYPES.has(node_type) or not _is_safe_node_path(parent_path):
        return {}
    var name_regex := RegEx.new()
    name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    if name_regex.search(node_name) == null or reason == "":
        return {}
    return {
        "kind": "scene.create_node",
        "parentPath": parent_path,
        "nodeName": node_name,
        "nodeType": node_type,
        "reason": reason,
    }

func _read_script(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The script read request body must be a JSON object.")
    var request_body: Dictionary = body
    var script_path := String(request_body.get("scriptPath", ""))
    if not _is_safe_script_path(script_path):
        return _failure("UNSAFE_OPERATION", "Only project-relative .gd scripts can be read.")
    if not FileAccess.file_exists(script_path):
        return _failure("PROJECT_NOT_FOUND", "The requested script does not exist.", 404, {"scriptPath": script_path})

    var file := FileAccess.open(script_path, FileAccess.READ)
    if file == null:
        return _failure("OPERATION_REJECTED", "Godot could not read the requested script.", 409)
    var content := file.get_as_text()
    return _success("snapshot", {
        "path": script_path,
        "revision": str(content.hash()),
        "content": content,
    })

func _is_safe_script_path(script_path: String) -> bool:
    return _is_safe_project_path(script_path) and script_path.ends_with(".gd")

func _is_safe_project_path(project_path: String) -> bool:
    if project_path.length() < 7 or project_path.length() > 256 or not project_path.begins_with("res://"):
        return false
    var relative_path := project_path.substr(6)
    if relative_path == "" or relative_path.contains("//") or relative_path.contains("\\") or project_path.contains(".."):
        return false
    for segment in relative_path.split("/"):
        if segment == "" or segment == "." or segment == "..":
            return false
    return true

func _is_safe_node_path(node_path: String) -> bool:
    if node_path == ".":
        return true
    if node_path.length() < 1 or node_path.length() > 256 or node_path.begins_with("/") or node_path.contains("..") or node_path.contains("\\") or node_path.contains(":"):
        return false
    var segment_regex := RegEx.new()
    segment_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    for segment in node_path.split("/"):
        if segment == "" or segment_regex.search(segment) == null:
            return false
    return true

func _is_safe_resource_identifier(identifier: String) -> bool:
    if identifier.length() < 1 or identifier.length() > 300:
        return false
    if identifier.begins_with("uid://"):
        var uid_regex := RegEx.new()
        uid_regex.compile("^uid://[A-Za-z0-9_-]+$")
        return uid_regex.search(identifier) != null
    return _is_safe_project_path(identifier)

func _read_resource(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The resource read request body must be a JSON object.")
    var request_body: Dictionary = body
    var resource_path := String(request_body.get("resourcePath", ""))
    if not _is_safe_resource_path(resource_path):
        return _failure("UNSAFE_OPERATION", "Only project-relative scene/resource files can be read.")
    if not FileAccess.file_exists(resource_path):
        return _failure("PROJECT_NOT_FOUND", "The requested resource does not exist.", 404, {"resourcePath": resource_path})

    var file := FileAccess.open(resource_path, FileAccess.READ)
    if file == null:
        return _failure("OPERATION_REJECTED", "Godot could not read the requested resource.", 409)
    var content := file.get_as_text()
    return _success("snapshot", {
        "path": resource_path,
        "revision": str(content.hash()),
        "content": content,
    })

func _is_safe_resource_path(resource_path: String) -> bool:
    var extension := resource_path.get_extension().to_lower()
    return _is_safe_project_path(resource_path) and extension in ["tscn", "tres", "res"]

func _read_input_action(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The input action read request body must be a JSON object.")
    var request_body: Dictionary = body
    var action_name := String(request_body.get("actionName", ""))
    if not _is_safe_input_action_name(action_name):
        return _failure("UNSAFE_OPERATION", "Only bounded input action names can be read.")

    var setting_value: Variant = ProjectSettings.get_setting("input/" + action_name, null)
    var exists := typeof(setting_value) == TYPE_DICTIONARY
    var deadzone: Variant = null
    var events: Array = []
    if exists:
        var setting: Dictionary = setting_value
        deadzone = float(setting.get("deadzone", 0.5))
        var configured_events: Variant = setting.get("events", [])
        if typeof(configured_events) == TYPE_ARRAY:
            for event in configured_events:
                var event_snapshot := _input_event_snapshot(event)
                if not event_snapshot.is_empty():
                    events.append(event_snapshot)

    return _success("snapshot", {
        "actionName": action_name,
        "revision": _project_settings_revision(),
        "exists": exists,
        "deadzone": deadzone,
        "events": events,
    })

func _is_safe_autoload_name(autoload_name: String) -> bool:
    if autoload_name.length() < 1 or autoload_name.length() > 64:
        return false
    var name_regex := RegEx.new()
    name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    return name_regex.search(autoload_name) != null

func _read_autoload(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The autoload read request body must be a JSON object.")
    var request_body: Dictionary = body
    var autoload_name := String(request_body.get("name", ""))
    if not _is_safe_autoload_name(autoload_name):
        return _failure("UNSAFE_OPERATION", "Only bounded autoload names can be read.")

    var setting_value: Variant = ProjectSettings.get_setting("autoload/" + autoload_name, null)
    var exists := typeof(setting_value) == TYPE_STRING and String(setting_value) != ""
    var script_path := ""
    if exists:
        script_path = String(setting_value).trim_prefix("*")

    return _success("snapshot", {
        "name": autoload_name,
        "revision": _project_settings_revision(),
        "exists": exists,
        "scriptPath": script_path if script_path != "" else null,
    })

func _is_allowed_project_setting_key(setting_key: String) -> bool:
    return ALLOWED_PROJECT_SETTINGS.has(setting_key)

func _is_valid_project_setting_value(setting_key: String, value: Variant) -> bool:
    if not _is_allowed_project_setting_key(setting_key):
        return false
    var setting_type := String(ALLOWED_PROJECT_SETTINGS[setting_key])
    if setting_type == "scene_path":
        if typeof(value) != TYPE_STRING:
            return false
        var scene_value := String(value)
        if scene_value.begins_with("uid://"):
            return _resolve_main_scene_uid(scene_value) != ""
        return _is_safe_scene_path(scene_value) and FileAccess.file_exists(scene_value)
    if setting_type == "integer":
        return _is_valid_integer(value, 1.0, 16384.0)
    return false

func _resolve_main_scene_uid(uid_text: String) -> String:
    if not uid_text.begins_with("uid://"):
        return ""
    var uid_id := ResourceUID.text_to_id(uid_text)
    if uid_id == ResourceUID.INVALID_ID or not ResourceUID.has_id(uid_id):
        return ""
    var scene_path := ResourceUID.get_id_path(uid_id)
    if scene_path == "" or not _is_safe_scene_path(scene_path):
        return ""
    return scene_path

func _copy_project_setting_value(value: Variant) -> Variant:
    if typeof(value) == TYPE_ARRAY or typeof(value) == TYPE_DICTIONARY:
        return value.duplicate(true)
    return value

func _normalize_project_setting_value(setting_key: String, value: Variant) -> Variant:
    if String(ALLOWED_PROJECT_SETTINGS.get(setting_key, "")) == "integer":
        return int(value)
    return _copy_project_setting_value(value)

func _project_setting_values_equal(left: Variant, right: Variant) -> bool:
    if typeof(left) != typeof(right):
        return false
    return left == right

func _project_setting_disk_key(setting_key: String) -> Dictionary:
    match setting_key:
        "application/run/main_scene":
            return {"section": "application", "key": "run/main_scene"}
        "display/window/size/viewport_width":
            return {"section": "display", "key": "window/size/viewport_width"}
        "display/window/size/viewport_height":
            return {"section": "display", "key": "window/size/viewport_height"}
        _:
            return {}

func _project_setting_default_value(setting_key: String) -> Variant:
    match setting_key:
        "application/run/main_scene":
            return ""
        "display/window/size/viewport_width":
            return 1152
        "display/window/size/viewport_height":
            return 648
        _:
            return null

func _read_project_settings_bytes() -> PackedByteArray:
    var project_path := ProjectSettings.globalize_path("res://project.godot")
    if not FileAccess.file_exists(project_path):
        return PackedByteArray()
    var file := FileAccess.open(project_path, FileAccess.READ)
    if file == null:
        return PackedByteArray()
    var bytes := file.get_buffer(file.get_length())
    file.close()
    return bytes

func _project_settings_revision_from_bytes(bytes: PackedByteArray) -> String:
    var hashing_context := HashingContext.new()
    if hashing_context.start(HashingContext.HASH_SHA256) != OK:
        return ""
    if hashing_context.update(bytes) != OK:
        return ""
    return hashing_context.finish().hex_encode()

func _project_setting_disk_snapshot(setting_key: String) -> Dictionary:
    if not _is_allowed_project_setting_key(setting_key):
        return _failure("UNSAFE_OPERATION", "The requested project setting is not allowlisted.")

    var bytes := _read_project_settings_bytes()
    var revision := _project_settings_revision_from_bytes(bytes)
    if revision == "":
        return _failure("OPERATION_REJECTED", "Godot could not read the project settings file revision.", 409)

    var config := ConfigFile.new()
    var load_error := config.load("res://project.godot")
    if load_error != OK:
        return _failure("OPERATION_REJECTED", "Godot could not parse the project settings file.", 409, {"error": load_error})

    var disk_key := _project_setting_disk_key(setting_key)
    var persisted := config.has_section_key(String(disk_key["section"]), String(disk_key["key"]))
    var raw_value: Variant = null
    var effective_value: Variant = _project_setting_default_value(setting_key)
    if persisted:
        raw_value = config.get_value(String(disk_key["section"]), String(disk_key["key"]), null)
        effective_value = raw_value

    if String(ALLOWED_PROJECT_SETTINGS[setting_key]) == "scene_path":
        if not persisted or String(effective_value) == "":
            return {
                "ok": true,
                "snapshot": {"settingKey": setting_key, "exists": false, "value": null, "revision": revision},
                "bytes": bytes,
                "persisted": persisted,
                "effectiveValue": "",
            }
    if not _is_valid_project_setting_value(setting_key, effective_value):
        return _failure(
            "OPERATION_REJECTED",
            "The existing project setting does not match its bounded type.",
            409,
            {"settingKey": setting_key},
        )

    var normalized_value := _normalize_project_setting_value(setting_key, effective_value)
    return {
        "ok": true,
        "snapshot": {
            "settingKey": setting_key,
            "exists": persisted,
            "value": normalized_value if persisted else null,
            "revision": revision,
        },
        "bytes": bytes,
        "persisted": persisted,
        "effectiveValue": normalized_value,
    }

func _restore_project_setting_in_memory(setting_key: String, original_exists: bool, original_value: Variant) -> void:
    if not original_exists:
        ProjectSettings.clear(setting_key)
        return
    var value := _copy_project_setting_value(original_value)
    if value == null:
        ProjectSettings.clear(setting_key)
    else:
        ProjectSettings.set_setting(setting_key, value)

func _project_setting_snapshot(setting_key: String) -> Dictionary:
    var disk_result := _project_setting_disk_snapshot(setting_key)
    if not disk_result.get("ok", false):
        return disk_result
    return {"ok": true, "snapshot": disk_result["snapshot"]}

func _read_project_setting(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The project setting read request body must be a JSON object.")
    var request_body: Dictionary = body
    if not _has_exact_keys(request_body, ["projectRoot", "settingKey"]):
        return _failure("VALIDATION_FAILED", "The project setting read request contains unsupported or missing fields.")
    if typeof(request_body["projectRoot"]) != TYPE_STRING or String(request_body["projectRoot"]) == "":
        return _failure("VALIDATION_FAILED", "projectRoot is required.")
    if typeof(request_body["settingKey"]) != TYPE_STRING:
        return _failure("VALIDATION_FAILED", "settingKey must be a string.")

    var snapshot_result := _project_setting_snapshot(String(request_body["settingKey"]))
    if not snapshot_result.get("ok", false):
        return snapshot_result
    return _success("snapshot", snapshot_result["snapshot"])

func _read_scene_signals() -> Dictionary:
    var scene_root := EditorInterface.get_edited_scene_root()
    if scene_root == null:
        return _failure("VALIDATION_FAILED", "A current scene is required before reading signals.")
    var scene_path := String(scene_root.scene_file_path)
    return _success("snapshot", _scene_signals_snapshot(scene_root, scene_path))

func _scene_signals_snapshot(scene_root: Node, scene_path: String) -> Dictionary:
    var nodes: Array = []
    _append_scene_signal_node(scene_root, scene_root, nodes)
    return {
        "path": scene_path,
        "revision": _current_revision(scene_root, scene_path),
        "nodes": nodes,
    }

func _append_scene_signal_node(scene_root: Node, node: Node, nodes: Array) -> void:
    var signal_names: Array[String] = []
    for signal_info in node.get_signal_list():
        var signal_name := String(signal_info.get("name", ""))
        if signal_name != "":
            signal_names.append(signal_name)
    signal_names.sort()

    var method_names: Array[String] = []
    for method_info in node.get_method_list():
        var method_name := String(method_info.get("name", ""))
        if method_name != "":
            method_names.append(method_name)
    method_names.sort()

    var connections: Array = []
    for signal_name in signal_names:
        for raw_connection in node.get_signal_connection_list(signal_name):
            if typeof(raw_connection) != TYPE_DICTIONARY:
                continue
            var callable_variant: Variant = raw_connection.get("callable")
            if not callable_variant is Callable:
                continue
            var callable: Callable = callable_variant as Callable
            var target_variant: Variant = callable.get_object()
            if not target_variant is Node:
                continue
            var target_node: Node = target_variant as Node
            if target_node != scene_root and not scene_root.is_ancestor_of(target_node):
                continue
            connections.append({
                "signalName": signal_name,
                "targetPath": String(scene_root.get_path_to(target_node)),
                "methodName": callable.get_method(),
            })

    nodes.append({
        "nodePath": String(scene_root.get_path_to(node)),
        "signals": signal_names,
        "methods": method_names,
        "connections": connections,
    })
    for child in node.get_children():
        _append_scene_signal_node(scene_root, child, nodes)

func _is_safe_input_action_name(action_name: String) -> bool:
    if action_name.length() < 1 or action_name.length() > 128:
        return false
    var name_regex := RegEx.new()
    name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    return name_regex.search(action_name) != null

func _input_event_snapshot(event: Variant) -> Dictionary:
    if not event is InputEvent:
        return {}
    if event is InputEventKey:
        return {
            "type": "InputEventKey",
            "physicalKeycode": int(event.physical_keycode),
            "keycode": int(event.keycode),
        }
    return {
        "type": event.get_class(),
        "physicalKeycode": null,
        "keycode": null,
    }

func _project_settings_revision() -> String:
    return _project_settings_revision_from_bytes(_read_project_settings_bytes())

func _atomic_replace_project_settings_bytes(
    bytes: PackedByteArray,
    operation_id: String,
    expected_current_bytes: PackedByteArray = PackedByteArray(),
    has_expected_current: bool = false
) -> Dictionary:
    if bytes.is_empty():
        return _failure("OPERATION_REJECTED", "The original project settings file is empty or unreadable.", 409)
    var project_path := ProjectSettings.globalize_path("res://project.godot")
    var temporary_path := project_path + ".safe-change-" + operation_id + ".tmp"
    if FileAccess.file_exists(temporary_path):
        return _failure(
            "OPERATION_REJECTED",
            "A project settings recovery temporary file already exists.",
            409,
            {"phase": "restore", "temporaryPath": temporary_path},
        )
    if has_expected_current and _read_project_settings_bytes() != expected_current_bytes:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed before recovery could begin; refusing to overwrite external edits.",
            409,
            {"phase": "restore", "currentRevision": _project_settings_revision()},
        )

    var temporary_file := FileAccess.open(temporary_path, FileAccess.WRITE)
    if temporary_file == null:
        return _failure("OPERATION_REJECTED", "Godot could not create the project settings recovery file.", 409)
    temporary_file.store_buffer(bytes)
    var write_error := temporary_file.get_error()
    temporary_file.close()
    if write_error != OK:
        DirAccess.remove_absolute(temporary_path)
        return _failure(
            "OPERATION_REJECTED",
            "Godot could not write the project settings recovery file.",
            409,
            {"error": write_error, "phase": "restore"},
        )

    var temporary_read := FileAccess.open(temporary_path, FileAccess.READ)
    if temporary_read == null:
        DirAccess.remove_absolute(temporary_path)
        return _failure("OPERATION_REJECTED", "Godot could not verify the project settings recovery file.", 409)
    var temporary_bytes := temporary_read.get_buffer(temporary_read.get_length())
    var temporary_read_error := temporary_read.get_error()
    temporary_read.close()
    if temporary_read_error != OK or temporary_bytes != bytes:
        DirAccess.remove_absolute(temporary_path)
        return _failure(
            "OPERATION_REJECTED",
            "Godot could not verify the project settings recovery bytes.",
            409,
            {"phase": "restore-verify", "error": temporary_read_error},
        )
    if has_expected_current and _read_project_settings_bytes() != expected_current_bytes:
        DirAccess.remove_absolute(temporary_path)
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed during recovery; refusing to overwrite external edits.",
            409,
            {"phase": "restore", "currentRevision": _project_settings_revision()},
        )

    var rename_error := DirAccess.rename_absolute(temporary_path, project_path)
    if rename_error != OK:
        DirAccess.remove_absolute(temporary_path)
        return _failure(
            "OPERATION_REJECTED",
            "Godot could not atomically restore the project settings file.",
            409,
            {"error": rename_error, "phase": "restore"},
        )
    var restored_bytes := _read_project_settings_bytes()
    if restored_bytes != bytes:
        return _failure(
            "OPERATION_REJECTED",
            "Godot could not verify the restored project settings bytes.",
            409,
            {"recoveryRequired": true, "phase": "restore-verify"},
        )
    return {}

func _recover_project_setting_bytes(
    original_bytes: PackedByteArray,
    original_revision: String,
    attempted_bytes: PackedByteArray,
    setting_key: String,
    attempted_value: Variant,
    operation_id: String
) -> Dictionary:
    if original_bytes.is_empty() or original_revision == "":
        return _failure("OPERATION_REJECTED", "The original project settings state is unavailable.", 409)
    var current_bytes := _read_project_settings_bytes()
    var current_revision := _project_settings_revision_from_bytes(current_bytes)
    if current_revision == original_revision and current_bytes == original_bytes:
        return {}
    if current_bytes != attempted_bytes:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed during recovery; refusing to overwrite external edits.",
            409,
            {"originalRevision": original_revision, "currentRevision": current_revision},
        )
    var restore_result := _atomic_replace_project_settings_bytes(
        original_bytes,
        operation_id,
        attempted_bytes,
        true,
    )
    if not restore_result.is_empty():
        return restore_result
    if _project_settings_revision() != original_revision or _read_project_settings_bytes() != original_bytes:
        return _failure(
            "OPERATION_REJECTED",
            "The project settings recovery could not be verified.",
            409,
            {"recoveryRequired": true, "phase": "restore-verify", "originalRevision": original_revision, "currentRevision": _project_settings_revision()},
        )
    return {}

func _project_setting_recovery_error_code(result: Dictionary) -> String:
    var body: Variant = result.get("body", {})
    if typeof(body) != TYPE_DICTIONARY:
        return ""
    var error: Variant = body.get("error", {})
    if typeof(error) != TYPE_DICTIONARY:
        return ""
    return String(error.get("code", ""))

func _remember_project_setting_recovery(
    request_body: Dictionary,
    setting_key: String,
    original_exists: bool,
    original_value: Variant,
    original_bytes: PackedByteArray,
    original_revision: String,
    attempted_bytes: PackedByteArray,
    attempted_value: Variant,
    phase: String
) -> void:
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _project_settings_revision()
    last_applied_kind = "project_setting"
    last_project_setting_key = setting_key
    last_project_setting_original_exists = original_exists
    last_project_setting_original_value = _copy_project_setting_value(original_value)
    last_project_setting_original_effective_value = _copy_project_setting_value(original_value)
    last_project_setting_original_bytes = original_bytes
    last_project_setting_original_revision = original_revision
    last_project_setting_applied_value = _copy_project_setting_value(attempted_value)
    last_project_setting_applied_bytes = attempted_bytes
    last_project_setting_applied_revision = last_applied_revision
    last_project_setting_pending_recovery = true
    last_project_setting_recovery_phase = phase
    _write_project_setting_recovery_journal()

func _project_setting_recovery_status() -> Dictionary:
    return {
        "pending": last_project_setting_pending_recovery,
        "settingKey": last_project_setting_key if last_project_setting_key != "" else null,
        "phase": last_project_setting_recovery_phase if last_project_setting_recovery_phase != "" else null,
    }

func _write_project_setting_recovery_journal() -> void:
    if not last_project_setting_pending_recovery or last_project_setting_key == "":
        return
    var record := {
        "schemaVersion": RECOVERY_JOURNAL_SCHEMA_VERSION,
        "projectRoot": ProjectSettings.globalize_path("res://").simplify_path(),
        "settingKey": last_project_setting_key,
        "originalExists": last_project_setting_original_exists,
        "originalValue": last_project_setting_original_value,
        "originalEffectiveValue": last_project_setting_original_effective_value,
        "originalRevision": last_project_setting_original_revision,
        "originalBytes": Marshalls.raw_to_base64(last_project_setting_original_bytes),
        "appliedValue": last_project_setting_applied_value,
        "appliedRevision": last_project_setting_applied_revision,
        "appliedBytes": Marshalls.raw_to_base64(last_project_setting_applied_bytes),
        "phase": last_project_setting_recovery_phase,
        "planId": last_applied_plan_id,
        "savedAt": int(Time.get_unix_time_from_system()),
    }
    var directory_error := DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(RECOVERY_JOURNAL_DIR))
    if directory_error != OK:
        push_warning("Godot Safe Change: could not create the project setting recovery journal directory.")
        return
    var file := FileAccess.open(RECOVERY_JOURNAL_PATH, FileAccess.WRITE)
    if file == null:
        push_warning("Godot Safe Change: could not write the project setting recovery journal.")
        return
    file.store_string(JSON.stringify(record))
    file.close()
    var verification := _read_project_setting_recovery_journal()
    if verification.is_empty() or String(verification["planId"]) != last_applied_plan_id:
        push_warning("Godot Safe Change: the project setting recovery journal could not be verified after writing.")

func _read_project_setting_recovery_journal() -> Dictionary:
    if not FileAccess.file_exists(RECOVERY_JOURNAL_PATH):
        return {}
    var file := FileAccess.open(RECOVERY_JOURNAL_PATH, FileAccess.READ)
    if file == null:
        return {}
    var content := file.get_as_text()
    file.close()
    var parsed: Variant = JSON.parse_string(content)
    if typeof(parsed) != TYPE_DICTIONARY:
        return {}
    var record: Dictionary = parsed
    if String(record.get("schemaVersion", "")) != RECOVERY_JOURNAL_SCHEMA_VERSION:
        return {}
    if String(record.get("projectRoot", "")) != ProjectSettings.globalize_path("res://").simplify_path():
        return {}
    var setting_key := String(record.get("settingKey", ""))
    if not _is_allowed_project_setting_key(setting_key):
        return {}
    if String(record.get("originalRevision", "")) == "":
        return {}
    var original_bytes := Marshalls.base64_to_raw(String(record.get("originalBytes", "")))
    if original_bytes.is_empty():
        return {}
    return {
        "settingKey": setting_key,
        "originalExists": bool(record.get("originalExists", false)),
        "originalValue": record.get("originalValue", null),
        "originalEffectiveValue": record.get("originalEffectiveValue", null),
        "originalRevision": String(record.get("originalRevision", "")),
        "originalBytes": original_bytes,
        "appliedValue": record.get("appliedValue", null),
        "appliedRevision": String(record.get("appliedRevision", "")),
        "appliedBytes": Marshalls.base64_to_raw(String(record.get("appliedBytes", ""))),
        "phase": String(record.get("phase", "")),
        "planId": String(record.get("planId", "")),
    }

func _clear_project_setting_recovery_journal() -> void:
    if not FileAccess.file_exists(RECOVERY_JOURNAL_PATH):
        return
    if DirAccess.remove_absolute(ProjectSettings.globalize_path(RECOVERY_JOURNAL_PATH)) != OK:
        push_warning("Godot Safe Change: could not remove the project setting recovery journal.")

func _adopt_project_setting_recovery_from_journal(journal: Dictionary) -> void:
    var setting_key := String(journal.get("settingKey", ""))
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = String(journal.get("planId", ""))
    last_applied_revision = _project_settings_revision()
    last_applied_kind = "project_setting"
    last_project_setting_key = setting_key
    last_project_setting_original_exists = bool(journal.get("originalExists", false))
    last_project_setting_original_value = _normalize_project_setting_value(setting_key, journal.get("originalValue", null))
    last_project_setting_original_effective_value = _normalize_project_setting_value(setting_key, journal.get("originalEffectiveValue", null))
    last_project_setting_original_bytes = journal.get("originalBytes", PackedByteArray())
    last_project_setting_original_revision = String(journal.get("originalRevision", ""))
    last_project_setting_applied_value = _normalize_project_setting_value(setting_key, journal.get("appliedValue", null))
    last_project_setting_applied_bytes = journal.get("appliedBytes", PackedByteArray())
    last_project_setting_applied_revision = String(journal.get("appliedRevision", ""))
    last_project_setting_pending_recovery = true
    last_project_setting_recovery_phase = String(journal.get("phase", ""))

func _scan_persistent_project_setting_recovery() -> void:
    var journal := _read_project_setting_recovery_journal()
    if journal.is_empty():
        return
    var setting_key := String(journal["settingKey"])
    var original_bytes: PackedByteArray = journal["originalBytes"]
    var applied_bytes: PackedByteArray = journal["appliedBytes"]
    var original_value: Variant = _normalize_project_setting_value(setting_key, journal["originalValue"])
    var original_exists := bool(journal["originalExists"])
    var current_bytes := _read_project_settings_bytes()
    if current_bytes == original_bytes:
        _restore_project_setting_in_memory(setting_key, original_exists, original_value)
        _clear_applied_state()
        push_warning("Godot Safe Change: the journaled project setting recovery was already restored; the journal was cleared.")
        return
    _adopt_project_setting_recovery_from_journal(journal)
    if current_bytes == applied_bytes:
        var recovery := _recover_project_setting_bytes(
            original_bytes,
            String(journal["originalRevision"]),
            applied_bytes,
            setting_key,
            _normalize_project_setting_value(setting_key, journal["appliedValue"]),
            String(journal["planId"]) + "-startup",
        )
        if recovery.is_empty():
            _restore_project_setting_in_memory(setting_key, original_exists, original_value)
            _clear_applied_state()
            push_warning("Godot Safe Change: restored the project settings file from the recovery journal.")
            return
        last_project_setting_recovery_phase = "startup"
        _write_project_setting_recovery_journal()
        push_warning("Godot Safe Change: project setting recovery is still pending after the startup scan.")
        return
    last_project_setting_recovery_phase = "external-edit"
    _write_project_setting_recovery_journal()
    push_warning("Godot Safe Change: external project.godot edits were detected; project setting recovery stays pending.")

func _change_lock_owner_id() -> String:
    return "godot-%d" % OS.get_process_id()

func _read_change_lock_owner() -> Dictionary:
    if not FileAccess.file_exists(CHANGE_LOCK_OWNER_PATH):
        return {}
    var file := FileAccess.open(CHANGE_LOCK_OWNER_PATH, FileAccess.READ)
    if file == null:
        return {}
    var content := file.get_as_text()
    file.close()
    var parsed: Variant = JSON.parse_string(content)
    if typeof(parsed) != TYPE_DICTIONARY:
        return {}
    return parsed

func _write_change_lock_owner(purpose: String) -> void:
    var now := Time.get_unix_time_from_system()
    var record := {
        "schemaVersion": CHANGE_LOCK_SCHEMA_VERSION,
        "ownerId": _change_lock_owner_id(),
        "purpose": purpose,
        "acquiredAt": now,
        "expiresAt": now + CHANGE_LOCK_TTL_SECONDS,
    }
    var file := FileAccess.open(CHANGE_LOCK_OWNER_PATH, FileAccess.WRITE)
    if file == null:
        push_warning("Godot Safe Change: could not write the change lock owner record.")
        return
    file.store_string(JSON.stringify(record))
    file.close()

func _release_change_lock() -> void:
    var lock_dir := ProjectSettings.globalize_path(CHANGE_LOCK_DIR)
    if not DirAccess.dir_exists_absolute(lock_dir):
        return
    var owner := _read_change_lock_owner()
    if not owner.is_empty() and String(owner.get("ownerId", "")) != _change_lock_owner_id():
        return
    DirAccess.remove_absolute(ProjectSettings.globalize_path(CHANGE_LOCK_OWNER_PATH))
    if DirAccess.remove_absolute(lock_dir) != OK:
        push_warning("Godot Safe Change: could not remove the change lock directory; it will expire by TTL.")

func _acquire_change_lock(purpose: String) -> Dictionary:
    var lock_dir := ProjectSettings.globalize_path(CHANGE_LOCK_DIR)
    var base_error := DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(RECOVERY_JOURNAL_DIR))
    if base_error != OK:
        push_warning("Godot Safe Change: could not create the change lock base directory; continuing without the change lock.")
        return {}
    for attempt in range(2):
        var created := DirAccess.make_dir_absolute(lock_dir)
        if created == OK:
            _write_change_lock_owner(purpose)
            return {}
        var owner := _read_change_lock_owner()
        if not owner.is_empty() and float(owner.get("expiresAt", 0.0)) > Time.get_unix_time_from_system():
            return _failure(
                "PROJECT_BUSY",
                "Another editor instance is running a project change; retry after it completes.",
                409,
                {
                    "ownerId": String(owner.get("ownerId", "")),
                    "purpose": String(owner.get("purpose", "")),
                    "expiresAt": float(owner.get("expiresAt", 0.0)),
                },
            )
        if attempt == 0:
            DirAccess.remove_absolute(ProjectSettings.globalize_path(CHANGE_LOCK_OWNER_PATH))
            if DirAccess.remove_absolute(lock_dir) != OK:
                break
    push_warning("Godot Safe Change: the change lock is unavailable; continuing under the revision guards.")
    return {}

func _prepare_change_mutation(purpose: String) -> Dictionary:
    if last_applied_kind == "" and not last_project_setting_pending_recovery:
        _scan_persistent_project_setting_recovery()
    return _acquire_change_lock(purpose)

func _read_project_setting_recovery(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The project setting recovery request body must be a JSON object.")
    var request_body: Dictionary = body
    var action := String(request_body.get("action", ""))
    if action != "" and action != "scan":
        return _failure("VALIDATION_FAILED", "The requested recovery action is not supported.")
    var required_keys := ["projectRoot"]
    if action != "":
        required_keys.append("action")
    if not _has_exact_keys(request_body, required_keys):
        return _failure("VALIDATION_FAILED", "The project setting recovery request contains unsupported or missing fields.")
    if action == "scan":
        _scan_persistent_project_setting_recovery()
    var status := _project_setting_recovery_status()
    status["journalPresent"] = FileAccess.file_exists(RECOVERY_JOURNAL_PATH)
    return _success("recovery", status)

func _create_dock() -> void:
    dock = PanelContainer.new()
    dock.name = "SafeChangeDock"
    dock.custom_minimum_size = Vector2(280, 120)

    status_label = Label.new()
    status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
    dock.add_child(review)
    review.add_child(status_label)
    review.move_child(status_label, 0)
    replay_stop.text = "Stop playtest"
    replay_stop.hide()
    replay_stop.pressed.connect(func():
        if not test_id.is_empty() and run_id == test_id:
            test_report = {"passed":false, "error":"Stopped in Safe Change dock"}
            EditorInterface.stop_playing_scene()
            replay_stop.disabled = true
    )
    review.add_child(replay_stop)
    review.move_child(replay_stop, 1)
    add_control_to_dock(DOCK_SLOT_LEFT_BL, dock)

func _refresh_status_label() -> void:
    if status_label == null:
        return
    var text := "Safe Change    •    " + bridge_status + "    /    " + run_status
    text += "\nSafePlaytest  " + ("ready" if _has_playtest() else "off") + "   •   " + DisplayServer.get_name()
    if not replay_status.is_empty():
        text += "\n" + replay_status
    if status_label.text != text:
        status_label.text = text

func _validate_project(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The bridge request body must be a JSON object.")
    var request_body: Dictionary = body
    if not request_body.has("projectRoot"):
        return _failure("VALIDATION_FAILED", "projectRoot is required.")

    var requested_root := String(request_body["projectRoot"]).simplify_path()
    var current_root := ProjectSettings.globalize_path("res://").simplify_path()
    if requested_root != current_root:
        return _failure(
            "PROJECT_NOT_FOUND",
            "The requested project root is not the project opened in this editor.",
            404,
            {"projectRoot": requested_root},
        )
    return {}

func _editor_context() -> Dictionary:
    var scene_root := EditorInterface.get_edited_scene_root()
    var scene_path := ""
    var root_name := ""
    var root_type := ""
    var scene_nodes: Array = []
    var selection: Array = []

    if scene_root != null:
        scene_path = String(scene_root.scene_file_path)
        root_name = String(scene_root.name)
        root_type = String(scene_root.get_class())
        _append_scene_node(scene_root, scene_root, scene_nodes)
        var selected_nodes = EditorInterface.get_selection().get_selected_nodes()
        for selected_node in selected_nodes:
            selection.append(_node_context(scene_root, selected_node))

    var open_resources: Array = []
    for open_scene in EditorInterface.get_open_scenes():
        open_resources.append(String(open_scene))

    return {
        "schemaVersion": "0.2",
        "projectRoot": ProjectSettings.globalize_path("res://").simplify_path(),
        "connection": "connected",
        "revision": _current_revision(scene_root, scene_path),
        "project": {
            "name": String(ProjectSettings.get_setting("application/config/name", "")),
            "path": ProjectSettings.globalize_path("res://").simplify_path(),
        },
        "currentScene": {
            "path": scene_path if scene_path != "" else null,
            "rootName": root_name if root_name != "" else null,
            "rootType": root_type if root_type != "" else null,
            "nodes": scene_nodes,
        },
        "selection": selection,
        "openResources": open_resources,
        "editorSessionId": editor_session_id,
        "capabilities": {"maxOperationsPerPlan": MAX_OPERATIONS_PER_PLAN, "reviewDock": true},
        "projectSettingRecovery": _project_setting_recovery_status(),
        "run": {
            "status": run_status,
            "scenePath": run_scene_path if run_scene_path != "" else null,
            "runId": run_id if run_id != "" else null,
        },
        "diagnostics": diagnostics.duplicate(true),
    }

func _append_scene_node(scene_root: Node, node: Node, nodes: Array) -> void:
    nodes.append(_node_context(scene_root, node))
    for child in node.get_children():
        _append_scene_node(scene_root, child, nodes)

func _node_context(scene_root: Node, node: Node) -> Dictionary:
    var group_names: Array[String] = []
    for group_name in node.get_groups():
        group_names.append(String(group_name))
    group_names.sort()
    return {
        "path": String(scene_root.get_path_to(node)),
        "name": String(node.name),
        "type": String(node.get_class()),
        "properties": _safe_node_properties(node),
        "groups": group_names,
        "uniqueNameInOwner": node.unique_name_in_owner,
    }

func _scene_node(scene_root: Node, node_path: String) -> Node:
    if scene_root == null or not _is_safe_node_path(node_path):
        return null
    if node_path == ".":
        return scene_root
    var node := scene_root.get_node_or_null(NodePath(node_path))
    if node == null or not scene_root.is_ancestor_of(node):
        return null
    return node

func _safe_node_properties(node: Node) -> Dictionary:
    var properties := {}
    var script_resource: Variant = node.get_script()
    properties["scriptPath"] = String(script_resource.resource_path) if script_resource is Script and String(script_resource.resource_path) != "" else null
    if node is CanvasItem:
        properties["visible"] = node.visible
    if node is Node2D:
        properties["position"] = {"x": node.position.x, "y": node.position.y}
        properties["rotation_degrees"] = node.rotation_degrees
        properties["scale"] = {"x": node.scale.x, "y": node.scale.y}
    if node is Control:
        # Godot grows a Control to its minimum size one frame later (deferred update_minimum_size),
        # e.g. right after a Label's text changes; report the settled size so the scene revision
        # does not depend on whether that frame has run yet.
        var settled_size: Vector2 = node.size.max(node.get_combined_minimum_size())
        properties["size"] = {"x": settled_size.x, "y": settled_size.y}
    if (node is Label or node is Button):
        properties["text"] = node.text
    if node is ColorRect:
        properties["color"] = {
            "r": node.color.r,
            "g": node.color.g,
            "b": node.color.b,
            "a": node.color.a,
        }
    return properties

func _search_project(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The search request body must be a JSON object.")
    var request_body: Dictionary = body
    var query := String(request_body.get("query", "")).strip_edges().to_lower()
    if query == "":
        return _failure("VALIDATION_FAILED", "query is required.")

    var kinds: Array = request_body.get("kinds", ["scene", "node", "script", "resource"])
    if typeof(kinds) != TYPE_ARRAY or kinds.is_empty():
        return _failure("VALIDATION_FAILED", "kinds must be a non-empty array.")
    for kind in kinds:
        if not ["scene", "node", "script", "resource"].has(String(kind)):
            return _failure("VALIDATION_FAILED", "kinds contains an unsupported value.")

    var max_results := clamp(int(request_body.get("maxResults", 50)), 1, 100)
    var results: Array = []
    var scene_root := EditorInterface.get_edited_scene_root()
    var scene_path := ""
    var revision := ""
    if scene_root != null:
        scene_path = String(scene_root.scene_file_path)
        revision = _current_revision(scene_root, scene_path)
        if kinds.has("node"):
            _search_scene_nodes(scene_root, scene_root, query, results, max_results)

    var resource_filesystem = EditorInterface.get_resource_filesystem()
    if resource_filesystem != null and results.size() < max_results:
        var filesystem = resource_filesystem.get_filesystem()
        if filesystem != null:
            _search_filesystem_directory(filesystem, query, kinds, results, max_results, resource_filesystem)

    return _success("report", {
        "schemaVersion": "0.3",
        "projectRoot": ProjectSettings.globalize_path("res://").simplify_path(),
        "query": query,
        "revision": revision,
        "results": results,
    })

func _search_scene_nodes(scene_root: Node, node: Node, query: String, results: Array, max_results: int) -> void:
    if results.size() >= max_results:
        return
    var context := _node_context(scene_root, node)
    var matches := _field_matches(query, [context["path"], context["name"], context["type"]])
    if not matches.is_empty():
        results.append({
            "kind": "node",
            "path": String(scene_root.scene_file_path),
            "name": context["name"],
            "nodePath": context["path"],
            "nodeType": context["type"],
            "matches": matches,
        })
    for child in node.get_children():
        _search_scene_nodes(scene_root, child, query, results, max_results)
        if results.size() >= max_results:
            return

func _search_filesystem_directory(directory, query: String, kinds: Array, results: Array, max_results: int, resource_filesystem) -> void:
    for file_index in range(directory.get_file_count()):
        if results.size() >= max_results:
            return
        var file_path := String(directory.get_file_path(file_index))
        var kind := _file_kind(file_path)
        if not kinds.has(kind):
            continue
        var file_type := String(resource_filesystem.get_file_type(file_path))
        var matches := _field_matches(query, [file_path, file_path.get_file(), file_type])
        if matches.is_empty():
            continue
        results.append({
            "kind": kind,
            "path": file_path,
            "name": file_path.get_file(),
            "nodePath": null,
            "nodeType": null,
            "matches": matches,
        })

    for subdir_index in range(directory.get_subdir_count()):
        if results.size() >= max_results:
            return
        _search_filesystem_directory(directory.get_subdir(subdir_index), query, kinds, results, max_results, resource_filesystem)

func _file_kind(file_path: String) -> String:
    var extension := file_path.get_extension().to_lower()
    if extension == "tscn" or extension == "scn":
        return "scene"
    if extension == "gd":
        return "script"
    return "resource"

func _field_matches(query: String, fields: Array) -> Array:
    var matches: Array = []
    var field_names := ["path", "name", "type"]
    for index in range(min(fields.size(), field_names.size())):
        if String(fields[index]).to_lower().contains(query):
            matches.append(field_names[index])
    return matches

func _has_exact_keys(value: Dictionary, required: Array, optional: Array = []) -> bool:
    for key in required:
        if not value.has(key):
            return false
    for key in value.keys():
        if not required.has(key) and not optional.has(key):
            return false
    return true

func _is_finite_number(value: Variant) -> bool:
    if typeof(value) != TYPE_INT and typeof(value) != TYPE_FLOAT:
        return false
    return is_finite(float(value))

func _is_valid_number(value: Variant, minimum: float, maximum: float) -> bool:
    return _is_finite_number(value) and float(value) >= minimum and float(value) <= maximum

func _is_valid_integer(value: Variant, minimum: float, maximum: float) -> bool:
    return _is_valid_number(value, minimum, maximum) and int(value) == float(value)

func _is_valid_point(value: Variant, minimum: float, maximum: float) -> bool:
    if typeof(value) != TYPE_DICTIONARY:
        return false
    var point: Dictionary = value
    if not _has_exact_keys(point, ["x", "y"]):
        return false
    return _is_valid_number(point["x"], minimum, maximum) and _is_valid_number(point["y"], minimum, maximum)

func _is_valid_color(value: Variant) -> bool:
    if typeof(value) != TYPE_DICTIONARY:
        return false
    var color: Dictionary = value
    if not _has_exact_keys(color, ["r", "g", "b", "a"]):
        return false
    return _is_valid_number(color["r"], 0.0, 1.0) \
        and _is_valid_number(color["g"], 0.0, 1.0) \
        and _is_valid_number(color["b"], 0.0, 1.0) \
        and _is_valid_number(color["a"], 0.0, 1.0)

func _is_safe_plan_id(plan_id: String) -> bool:
    var plan_regex := RegEx.new()
    plan_regex.compile("^[A-Za-z0-9_-]{1,128}$")
    return plan_regex.search(plan_id) != null

func _validate_project_setting_operation(operation: Dictionary) -> Dictionary:
    if not _has_exact_keys(operation, ["kind", "settingKey", "value"]):
        return _failure("VALIDATION_FAILED", "project.setting.set contains unsupported or missing fields.")
    if typeof(operation["settingKey"]) != TYPE_STRING:
        return _failure("VALIDATION_FAILED", "settingKey must be a string.")
    var setting_key := String(operation["settingKey"])
    if not _is_allowed_project_setting_key(setting_key):
        return _failure("UNSAFE_OPERATION", "The requested project setting is not allowlisted.")
    if not _is_valid_project_setting_value(setting_key, operation["value"]):
        if String(ALLOWED_PROJECT_SETTINGS[setting_key]) == "scene_path":
            return _failure("VALIDATION_FAILED", "value must be an existing project-relative res:// .tscn scene path or a uid:// reference that resolves to one.")
        return _failure("VALIDATION_FAILED", "value must be an integer from 1 through 16384.")
    return {}

func _validate_change_request(request_body: Dictionary) -> Dictionary:
    if not _has_exact_keys(request_body, ["projectRoot", "planId", "expectedRevision", "operations"], ["expectedFileRevision"]):
        return _failure("VALIDATION_FAILED", "The change request contains unsupported or missing fields.")
    if typeof(request_body.get("projectRoot")) != TYPE_STRING or String(request_body["projectRoot"]) == "":
        return _failure("VALIDATION_FAILED", "projectRoot is required.")
    if not _is_safe_plan_id(String(request_body.get("planId", ""))):
        return _failure("VALIDATION_FAILED", "planId contains unsupported characters.")
    if typeof(request_body.get("expectedRevision")) != TYPE_STRING or String(request_body["expectedRevision"]) == "":
        return _failure("VALIDATION_FAILED", "expectedRevision is required.")
    if request_body.has("expectedFileRevision") and (typeof(request_body["expectedFileRevision"]) != TYPE_STRING or String(request_body["expectedFileRevision"]) == ""):
        return _failure("VALIDATION_FAILED", "expectedFileRevision must be a non-empty string when provided.")
    var operations: Variant = request_body["operations"]
    if typeof(operations) != TYPE_ARRAY or operations.size() != 1 or typeof(operations[0]) != TYPE_DICTIONARY:
        return _failure("UNSAFE_OPERATION", "Exactly one bounded operation is supported.")
    var operation: Dictionary = operations[0]
    var kind := String(operation.get("kind", ""))
    if kind == "scene.create_node":
        if not _has_exact_keys(operation, ["kind", "parentPath", "nodeName", "nodeType"]):
            return _failure("VALIDATION_FAILED", "scene.create_node contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["parentPath"])):
            return _failure("VALIDATION_FAILED", "parentPath must be a safe relative NodePath.")
        if typeof(operation["nodeName"]) != TYPE_STRING or String(operation["nodeName"]) == "":
            return _failure("VALIDATION_FAILED", "nodeName is required.")
        var node_name_regex := RegEx.new()
        node_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
        if node_name_regex.search(String(operation["nodeName"])) == null:
            return _failure("VALIDATION_FAILED", "nodeName contains unsupported characters.")
        if not ALLOWED_NODE_TYPES.has(String(operation["nodeType"])):
            return _failure("UNSAFE_OPERATION", "The requested node type is not allowlisted.")
    elif kind == "scene.delete_node":
        if not _has_exact_keys(operation, ["kind", "nodePath"]):
            return _failure("VALIDATION_FAILED", "scene.delete_node contains unsupported or missing fields.")
        var node_path := String(operation["nodePath"])
        if not _is_safe_node_path(node_path):
            return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
        if node_path == ".":
            return _failure("UNSAFE_OPERATION", "The current scene root cannot be deleted.")
    elif kind == "scene.reparent_node":
        if not _has_exact_keys(operation, ["kind", "nodePath", "newParentPath", "keepGlobalTransform"]):
            return _failure("VALIDATION_FAILED", "scene.reparent_node contains unsupported or missing fields.")
        var node_path := String(operation["nodePath"])
        var new_parent_path := String(operation["newParentPath"])
        if not _is_safe_node_path(node_path) or not _is_safe_node_path(new_parent_path):
            return _failure("VALIDATION_FAILED", "nodePath and newParentPath must be safe relative NodePaths.")
        if node_path == ".":
            return _failure("UNSAFE_OPERATION", "The current scene root cannot be reparented.")
        if typeof(operation["keepGlobalTransform"]) != TYPE_BOOL:
            return _failure("VALIDATION_FAILED", "keepGlobalTransform must be a boolean.")
        if new_parent_path == node_path or new_parent_path.begins_with(node_path + "/"):
            return _failure("UNSAFE_OPERATION", "A node cannot be reparented beneath itself or one of its descendants.")
    elif kind == "scene.rename_node":
        if not _has_exact_keys(operation, ["kind", "nodePath", "newName"]):
            return _failure("VALIDATION_FAILED", "scene.rename_node contains unsupported or missing fields.")
        var node_path := String(operation["nodePath"])
        var new_name := String(operation["newName"])
        if not _is_safe_node_path(node_path):
            return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
        if node_path == ".":
            return _failure("UNSAFE_OPERATION", "The current scene root cannot be renamed.")
        var rename_name_regex := RegEx.new()
        rename_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
        if rename_name_regex.search(new_name) == null:
            return _failure("VALIDATION_FAILED", "newName contains unsupported characters.")
    elif kind == "scene.duplicate_node":
        if not _has_exact_keys(operation, ["kind", "nodePath", "newParentPath", "newName", "keepGlobalTransform"]):
            return _failure("VALIDATION_FAILED", "scene.duplicate_node contains unsupported or missing fields.")
        var node_path := String(operation["nodePath"])
        var new_parent_path := String(operation["newParentPath"])
        if not _is_safe_node_path(node_path) or not _is_safe_node_path(new_parent_path):
            return _failure("VALIDATION_FAILED", "nodePath and newParentPath must be safe relative NodePaths.")
        if node_path == ".":
            return _failure("UNSAFE_OPERATION", "The current scene root cannot be duplicated.")
        var duplicate_name_regex := RegEx.new()
        duplicate_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
        if duplicate_name_regex.search(String(operation["newName"])) == null:
            return _failure("VALIDATION_FAILED", "newName contains unsupported characters.")
        if typeof(operation["keepGlobalTransform"]) != TYPE_BOOL:
            return _failure("VALIDATION_FAILED", "keepGlobalTransform must be a boolean.")
        if new_parent_path == node_path or new_parent_path.begins_with(node_path + "/"):
            return _failure("UNSAFE_OPERATION", "A node cannot be duplicated beneath itself or one of its descendants.")
    elif kind == "scene.instantiate_scene":
        if not _has_exact_keys(operation, ["kind", "parentPath", "scenePath", "nodeName"]):
            return _failure("VALIDATION_FAILED", "scene.instantiate_scene contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["parentPath"])):
            return _failure("VALIDATION_FAILED", "parentPath must be a safe relative NodePath.")
        if not _is_safe_scene_path(String(operation["scenePath"])):
            return _failure("UNSAFE_OPERATION", "Only project-relative .tscn scenes can be instantiated.")
        var instance_name_regex := RegEx.new()
        instance_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
        if instance_name_regex.search(String(operation["nodeName"])) == null:
            return _failure("VALIDATION_FAILED", "nodeName contains unsupported characters.")
    elif kind == "scene.connect_signal":
        if not _has_exact_keys(operation, ["kind", "sourcePath", "signalName", "targetPath", "methodName"]):
            return _failure("VALIDATION_FAILED", "scene.connect_signal contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["sourcePath"])) or not _is_safe_node_path(String(operation["targetPath"])):
            return _failure("VALIDATION_FAILED", "sourcePath and targetPath must be safe relative NodePaths.")
        var signal_name_regex := RegEx.new()
        signal_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
        if signal_name_regex.search(String(operation["signalName"])) == null:
            return _failure("VALIDATION_FAILED", "signalName contains unsupported characters.")
        if signal_name_regex.search(String(operation["methodName"])) == null:
            return _failure("VALIDATION_FAILED", "methodName contains unsupported characters.")
    elif kind == "scene.disconnect_signal":
        if not _has_exact_keys(operation, ["kind", "sourcePath", "signalName", "targetPath", "methodName"]):
            return _failure("VALIDATION_FAILED", "scene.disconnect_signal contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["sourcePath"])) or not _is_safe_node_path(String(operation["targetPath"])):
            return _failure("VALIDATION_FAILED", "sourcePath and targetPath must be safe relative NodePaths.")
        var disconnect_signal_name_regex := RegEx.new()
        disconnect_signal_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
        if disconnect_signal_name_regex.search(String(operation["signalName"])) == null:
            return _failure("VALIDATION_FAILED", "signalName contains unsupported characters.")
        if disconnect_signal_name_regex.search(String(operation["methodName"])) == null:
            return _failure("VALIDATION_FAILED", "methodName contains unsupported characters.")
    elif kind == "scene.add_group" or kind == "scene.remove_group":
        if not _has_exact_keys(operation, ["kind", "nodePath", "group"]):
            return _failure("VALIDATION_FAILED", "scene.add_group / scene.remove_group contain unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["nodePath"])):
            return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
        var group_name_regex := RegEx.new()
        group_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]{0,63}$")
        if group_name_regex.search(String(operation["group"])) == null:
            return _failure("VALIDATION_FAILED", "group contains unsupported characters.")
    elif kind == "scene.reorder_node":
        if not _has_exact_keys(operation, ["kind", "nodePath", "index"]):
            return _failure("VALIDATION_FAILED", "scene.reorder_node contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["nodePath"])):
            return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
        if not _is_valid_integer(operation["index"], 0.0, 10000.0) or int(operation["index"]) != float(operation["index"]):
            return _failure("VALIDATION_FAILED", "index must be a non-negative integer.")
    elif kind == "scene.set_unique_name":
        if not _has_exact_keys(operation, ["kind", "nodePath", "enabled"]):
            return _failure("VALIDATION_FAILED", "scene.set_unique_name contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["nodePath"])):
            return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
        if typeof(operation["enabled"]) != TYPE_BOOL:
            return _failure("VALIDATION_FAILED", "enabled must be a boolean.")
    elif kind == "scene.set_property":
        if not _has_exact_keys(operation, ["kind", "nodePath", "property", "value"]):
            return _failure("VALIDATION_FAILED", "scene.set_property contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["nodePath"])):
            return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
        var property := String(operation["property"])
        var value: Variant = operation["value"]
        if property == "visible":
            if typeof(value) != TYPE_BOOL:
                return _failure("VALIDATION_FAILED", "visible must be a boolean.")
        elif property == "position":
            if not _is_valid_point(value, -1000000.0, 1000000.0):
                return _failure("VALIDATION_FAILED", "position must contain finite x and y values in range.")
        elif property == "rotation_degrees":
            if not _is_valid_number(value, -360000.0, 360000.0):
                return _failure("VALIDATION_FAILED", "rotation_degrees must be finite and within range.")
        elif property == "scale":
            if not _is_valid_point(value, -1000.0, 1000.0):
                return _failure("VALIDATION_FAILED", "scale must contain finite x and y values in range.")
        elif property == "size":
            if not _is_valid_point(value, 0.0, 1000000.0):
                return _failure("VALIDATION_FAILED", "size must contain finite non-negative x and y values.")
        elif property == "text":
            if typeof(value) != TYPE_STRING or String(value).length() > 10000:
                return _failure("VALIDATION_FAILED", "text must be a bounded string.")
        elif property == "color":
            if not _is_valid_color(value):
                return _failure("VALIDATION_FAILED", "color must contain finite channel values from 0 to 1.")
        else:
            return _failure("UNSAFE_OPERATION", "The requested node property is not allowlisted.")
    elif kind == "scene.attach_script":
        if not _has_exact_keys(operation, ["kind", "nodePath", "scriptPath"]):
            return _failure("VALIDATION_FAILED", "scene.attach_script contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["nodePath"])) or not _is_safe_script_path(String(operation["scriptPath"])):
            return _failure("UNSAFE_OPERATION", "Only safe scene node paths and project-relative scripts can be attached.")
    elif kind == "scene.detach_script":
        if not _has_exact_keys(operation, ["kind", "nodePath"]):
            return _failure("VALIDATION_FAILED", "scene.detach_script contains unsupported or missing fields.")
        if not _is_safe_node_path(String(operation["nodePath"])):
            return _failure("UNSAFE_OPERATION", "Only safe scene node paths can have scripts detached.")
    elif kind == "checkpoint.restore":
        if not _has_exact_keys(operation, ["kind", "id"]) or not FileCheckpoints.valid_id(String(operation.id)):
            return _failure("VALIDATION_FAILED", "Expected a checkpoint digest.")
    elif kind == "scene.save":
        if not _has_exact_keys(operation, ["kind", "scenePath"]):
            return _failure("VALIDATION_FAILED", "scene.save contains unsupported or missing fields.")
        var save_path := String(operation["scenePath"])
        if not _is_safe_resource_path(save_path) or save_path.get_extension().to_lower() != "tscn":
            return _failure("UNSAFE_OPERATION", "Only the current project-relative .tscn scene can be saved.")
    elif kind == "resource.replace_reference":
        if not _has_exact_keys(operation, ["kind", "resourcePath", "from", "to"]):
            return _failure("VALIDATION_FAILED", "resource.replace_reference contains unsupported or missing fields.")
        if not _is_safe_resource_path(String(operation["resourcePath"])) or not _is_safe_resource_identifier(String(operation["from"])) or not _is_safe_resource_identifier(String(operation["to"])):
            return _failure("UNSAFE_OPERATION", "Only safe resource paths and identifiers can be changed.")
    elif kind == "project.input_action.add_key":
        if not _has_exact_keys(operation, ["kind", "actionName", "physicalKeycode"], ["deadzone"]):
            return _failure("VALIDATION_FAILED", "project.input_action.add_key contains unsupported or missing fields.")
        var physical_keycode_value: Variant = operation["physicalKeycode"]
        if not _is_safe_input_action_name(String(operation["actionName"])) or not _is_valid_number(physical_keycode_value, 1.0, 10000.0) or int(physical_keycode_value) != float(physical_keycode_value):
            return _failure("VALIDATION_FAILED", "The input action name or physical keycode is invalid.")
        if operation.has("deadzone") and not _is_valid_number(operation["deadzone"], 0.0, 1.0):
            return _failure("VALIDATION_FAILED", "deadzone must be a finite number from 0 to 1.")
    elif kind == "project.input_action.remove_key":
        if not _has_exact_keys(operation, ["kind", "actionName", "physicalKeycode"]):
            return _failure("VALIDATION_FAILED", "project.input_action.remove_key contains unsupported or missing fields.")
        var physical_keycode_value: Variant = operation["physicalKeycode"]
        if not _is_safe_input_action_name(String(operation["actionName"])) or not _is_valid_integer(physical_keycode_value, 1.0, 10000.0):
            return _failure("VALIDATION_FAILED", "The input action name or physical keycode is invalid.")
    elif kind == "project.input_action.replace_key":
        if not _has_exact_keys(operation, ["kind", "actionName", "fromPhysicalKeycode", "toPhysicalKeycode"]):
            return _failure("VALIDATION_FAILED", "project.input_action.replace_key contains unsupported or missing fields.")
        var from_physical_keycode: Variant = operation["fromPhysicalKeycode"]
        var to_physical_keycode: Variant = operation["toPhysicalKeycode"]
        if not _is_safe_input_action_name(String(operation["actionName"])) or not _is_valid_integer(from_physical_keycode, 1.0, 10000.0) or not _is_valid_integer(to_physical_keycode, 1.0, 10000.0):
            return _failure("VALIDATION_FAILED", "The input action name or physical keycode is invalid.")
        if int(from_physical_keycode) == int(to_physical_keycode):
            return _failure("VALIDATION_FAILED", "The source and target physical keycodes must differ.")
    elif kind == "project.autoload.add":
        if not _has_exact_keys(operation, ["kind", "name", "scriptPath"]):
            return _failure("VALIDATION_FAILED", "project.autoload.add contains unsupported or missing fields.")
        if not _is_safe_autoload_name(String(operation["name"])):
            return _failure("VALIDATION_FAILED", "name contains unsupported characters.")
        if not _is_safe_script_path(String(operation["scriptPath"])):
            return _failure("UNSAFE_OPERATION", "scriptPath must be a safe project GDScript path.")
    elif kind == "project.autoload.remove":
        if not _has_exact_keys(operation, ["kind", "name"]):
            return _failure("VALIDATION_FAILED", "project.autoload.remove contains unsupported or missing fields.")
        if not _is_safe_autoload_name(String(operation["name"])):
            return _failure("VALIDATION_FAILED", "name contains unsupported characters.")
    elif kind == "project.setting.set":
        var project_setting_error := _validate_project_setting_operation(operation)
        if not project_setting_error.is_empty():
            return project_setting_error
    elif kind == "script.replace_range":
        if not _has_exact_keys(operation, ["kind", "scriptPath", "startLine", "endLine", "replacement"]):
            return _failure("VALIDATION_FAILED", "script.replace_range contains unsupported or missing fields.")
        if not _is_safe_script_path(String(operation["scriptPath"])) or not _is_valid_integer(operation["startLine"], 1.0, 1000000.0) or not _is_valid_integer(operation["endLine"], 1.0, 1000000.0) or int(operation["endLine"]) < int(operation["startLine"]) or typeof(operation["replacement"]) != TYPE_STRING or String(operation["replacement"]).length() > 100000:
            return _failure("VALIDATION_FAILED", "The script replacement range or content is invalid.")
    elif kind == "script.create_file":
        if not _has_exact_keys(operation, ["kind", "scriptPath", "content"]):
            return _failure("VALIDATION_FAILED", "script.create_file contains unsupported or missing fields.")
        if not _is_safe_script_path(String(operation["scriptPath"])):
            return _failure("UNSAFE_OPERATION", "scriptPath must be a safe project GDScript path.")
        if typeof(operation["content"]) != TYPE_STRING or String(operation["content"]).is_empty() or String(operation["content"]).length() > 100000:
            return _failure("VALIDATION_FAILED", "content must be a non-empty string of at most 100000 characters.")
    else:
        return _failure("UNSAFE_OPERATION", "Only the bounded safe change operations are enabled.")
    return {}

func _apply_change(body: Variant) -> Dictionary:
    if not review.allows(body):
        return _failure("CONFIRMATION_REQUIRED", "Review this exact plan in the Godot dock before applying.", 409)
    var prepared := _prepare_change_mutation("apply")
    if not prepared.is_empty():
        return prepared
    var result := _apply_change_on_stack(body)
    var result_body: Dictionary = result["body"]
    if bool(result_body.get("ok", false)) and typeof(result_body.get("report")) == TYPE_DICTIONARY:
        result_body["report"]["editorSessionId"] = editor_session_id
        review.mark_applied(String(body.planId))
    _release_change_lock()
    return result

func _capture_applied_state() -> Dictionary:
    var state := {}
    for field in APPLIED_STATE_FIELDS:
        var value: Variant = get(field)
        if value is Dictionary or value is Array:
            value = value.duplicate(true)
        state[field] = value
    return state

func _restore_applied_state(state: Dictionary) -> void:
    for field in APPLIED_STATE_FIELDS:
        set(field, state[field])

func _applied_plan_ids() -> Array:
    var plan_ids := []
    for entry in applied_stack:
        plan_ids.append(String(entry["last_applied_plan_id"]))
    if last_applied_plan_id != "":
        plan_ids.append(last_applied_plan_id)
    return plan_ids

func _apply_change_on_stack(body: Variant) -> Dictionary:
    var plan_id := ""
    if typeof(body) == TYPE_DICTIONARY:
        plan_id = String(body.get("planId", ""))
    # Without a live applied plan, or while recovery is pending, the dispatcher's own guards apply unchanged.
    if last_applied_plan_id == "" or last_project_setting_pending_recovery or plan_id == "" or plan_id == last_applied_plan_id:
        return _dispatch_apply_change(body)
    if _applied_plan_ids().has(plan_id):
        return _failure("PLAN_ALREADY_APPLIED", "The plan is already applied through this editor bridge.", 409, {"planId": plan_id})
    if applied_stack.size() + 1 >= MAX_APPLIED_PLANS:
        return _failure(
            "OPERATION_REJECTED",
            "Too many applied plans are still rollbackable; accept or roll back earlier plans before applying another.",
            409,
            {"appliedPlanCount": applied_stack.size() + 1, "maxAppliedPlans": MAX_APPLIED_PLANS},
        )
    var previous := _capture_applied_state()
    _restore_applied_state(empty_applied_state)
    var result := _dispatch_apply_change(body)
    if last_applied_plan_id == plan_id:
        # Applied, or adopted as this plan's pending project-setting recovery.
        applied_stack.append(previous)
    else:
        _restore_applied_state(previous)
    return result

func _accept_change(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The accept request body must be a JSON object.")
    var request_body: Dictionary = body
    if not _has_exact_keys(request_body, ["planId"], ["projectRoot"]):
        return _failure("VALIDATION_FAILED", "The accept request contains unsupported or missing fields.")
    var plan_id := String(request_body.get("planId", ""))
    if not _is_safe_plan_id(plan_id):
        return _failure("VALIDATION_FAILED", "planId contains unsupported characters.")

    var released := []
    if plan_id == last_applied_plan_id:
        if last_project_setting_pending_recovery:
            return _failure(
                "PROJECT_BUSY",
                "The plan still requires project setting recovery; roll it back instead of accepting it.",
                409,
                {"phase": last_project_setting_recovery_phase},
            )
        released = _applied_plan_ids()
        applied_stack.clear()
        _restore_applied_state(empty_applied_state)
    else:
        var index := -1
        for position in range(applied_stack.size()):
            if String(applied_stack[position]["last_applied_plan_id"]) == plan_id:
                index = position
                break
        if index >= 0:
            for position in range(index + 1):
                released.append(String(applied_stack[position]["last_applied_plan_id"]))
            applied_stack = applied_stack.slice(index + 1)

    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "accepted",
        "releasedPlanIds": released,
        "remainingPlanIds": _applied_plan_ids(),
    })

func _dispatch_apply_change(body: Variant) -> Dictionary:
    var request_body: Dictionary = body
    var requested_operations: Variant = request_body.get("operations", [])
    if typeof(requested_operations) == TYPE_ARRAY and requested_operations.size() > 1:
        return _apply_scene_batch(request_body)
    var request_error := _validate_change_request(request_body)
    if not request_error.is_empty():
        return request_error

    var operations: Variant = request_body.get("operations", [])
    if typeof(operations) != TYPE_ARRAY or operations.size() != 1:
        return _failure("UNSAFE_OPERATION", "Exactly one bounded operation is supported.")
    var operation: Variant = operations[0]
    if typeof(operation) != TYPE_DICTIONARY:
        return _failure("UNSAFE_OPERATION", "The operation must be a bounded object.")

    if last_project_setting_pending_recovery and String(operation.get("kind", "")) != "project.setting.set":
        return _failure(
            "PROJECT_BUSY",
            "A previous project setting persistence operation still requires recovery; resolve it before applying another change.",
            409,
            {"phase": last_project_setting_recovery_phase},
        )

    if String(operation.get("kind", "")) == "project.setting.set":
        var expected_project_revision := String(request_body.get("expectedRevision", ""))
        var actual_project_revision := _project_settings_revision()
        if expected_project_revision == "" or expected_project_revision != actual_project_revision:
            return _failure(
                "REVISION_CONFLICT",
                "The project settings revision does not match the requested revision.",
                409,
                {"expectedRevision": expected_project_revision, "actualRevision": actual_project_revision},
            )
        if last_project_setting_pending_recovery:
            return _failure(
                "PROJECT_BUSY",
                "A previous project setting persistence operation still requires recovery; resolve it before applying another change.",
                409,
                {"phase": last_project_setting_recovery_phase},
            )
        if last_applied_plan_id != "":
            return _failure(
                "PLAN_ALREADY_APPLIED",
                "The plan is already applied through this editor bridge.",
                409,
                {"planId": last_applied_plan_id},
            )
        return _apply_project_setting_change(request_body)

    var scene_root := EditorInterface.get_edited_scene_root()
    if scene_root == null:
        return _failure("VALIDATION_FAILED", "A current scene is required before applying a change.")

    var expected_revision := String(request_body.get("expectedRevision", ""))
    var scene_path := String(scene_root.scene_file_path)
    var actual_revision := _current_revision(scene_root, scene_path)
    if expected_revision == "" or expected_revision != actual_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The current editor revision does not match the requested revision.",
            409,
            {"expectedRevision": expected_revision, "actualRevision": actual_revision},
        )
    if last_applied_plan_id != "":
        return _failure(
            "PLAN_ALREADY_APPLIED",
            "The plan is already applied through this editor bridge.",
            409,
            {"planId": last_applied_plan_id},
        )

    if String(operation.get("kind", "")) == "checkpoint.restore":
        var backup := String(request_body.get("expectedFileRevision", ""))
        var restored := FileCheckpoints.restore(operation.id, backup)
        if restored.has("error"):
            return _failure(restored.error, "Checkpoint restore failed. Inspect file revisions and any remaining paths.", 409, restored)
        _clear_scene_action_state()
        _clear_file_action_state()
        last_backup_id = backup
        last_applied_kind = "checkpoint"
        last_applied_plan_id = request_body.planId
        last_applied_revision = actual_revision
        last_resource_applied_revision = operation.id
        return _success("report", {"schemaVersion":"0.2", "planId":last_applied_plan_id, "revision":actual_revision, "fileRevision":operation.id, "operationCount":1, "status":"applied", "undoLabel":"Restore file checkpoint"})
    if String(operation.get("kind", "")) == "script.replace_range":
        return _apply_script_change(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "script.create_file":
        return _apply_script_create(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.set_property":
        return _apply_scene_property_change(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.attach_script":
        return _apply_attach_script(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.detach_script":
        return _apply_detach_script(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.reparent_node":
        var reparent_result := _apply_reparent_node(scene_root, operation)
        if not reparent_result.is_empty():
            return reparent_result
        var reparent_revision := _current_revision(scene_root, scene_path)
        last_applied_plan_id = String(request_body.get("planId", ""))
        last_applied_revision = reparent_revision
        _clear_file_action_state()
        _record_scene_action(scene_root, scene_path, "scene.reparent_node", "Godot Safe Change: Reparent node")
        return _success("report", {
            "schemaVersion": "0.2",
            "planId": last_applied_plan_id,
            "status": "applied",
            "revision": reparent_revision,
            "operationCount": 1,
            "undoLabel": last_applied_undo_label,
        })
    if String(operation.get("kind", "")) == "scene.rename_node":
        var rename_result := _apply_rename_node(scene_root, operation)
        if not rename_result.is_empty():
            return rename_result
        var rename_revision := _current_revision(scene_root, scene_path)
        last_applied_plan_id = String(request_body.get("planId", ""))
        last_applied_revision = rename_revision
        _clear_file_action_state()
        _record_scene_action(scene_root, scene_path, "scene.rename_node", "Godot Safe Change: Rename node")
        return _success("report", {
            "schemaVersion": "0.2",
            "planId": last_applied_plan_id,
            "status": "applied",
            "revision": rename_revision,
            "operationCount": 1,
            "undoLabel": last_applied_undo_label,
        })
    if String(operation.get("kind", "")) == "scene.duplicate_node":
        var duplicate_result := _apply_duplicate_node(scene_root, operation)
        if not duplicate_result.is_empty():
            return duplicate_result
        var duplicate_revision := _current_revision(scene_root, scene_path)
        last_applied_plan_id = String(request_body.get("planId", ""))
        last_applied_revision = duplicate_revision
        _clear_file_action_state()
        _record_scene_action(scene_root, scene_path, "scene.duplicate_node", "Godot Safe Change: Duplicate node")
        return _success("report", {
            "schemaVersion": "0.2",
            "planId": last_applied_plan_id,
            "status": "applied",
            "revision": duplicate_revision,
            "operationCount": 1,
            "undoLabel": last_applied_undo_label,
        })
    if String(operation.get("kind", "")) == "scene.instantiate_scene":
        return _apply_instantiate_scene(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.connect_signal":
        return _apply_connect_signal(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.disconnect_signal":
        return _apply_disconnect_signal(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.add_group":
        return _apply_add_group(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.remove_group":
        return _apply_remove_group(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.reorder_node":
        return _apply_reorder_node(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.set_unique_name":
        return _apply_set_unique_name(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "resource.replace_reference":
        return _apply_resource_change(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) == "scene.save":
        return _apply_scene_save(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) in ["project.input_action.add_key", "project.input_action.remove_key", "project.input_action.replace_key"]:
        return _apply_input_action_change(request_body, scene_root, scene_path)
    if String(operation.get("kind", "")) in ["project.autoload.add", "project.autoload.remove"]:
        return _apply_autoload_change(request_body, scene_root, scene_path)
    var operation_kind := String(operation.get("kind", ""))
    var action_label := ""
    if operation_kind == "scene.delete_node":
        var delete_result := _apply_delete_node(scene_root, operation)
        if not delete_result.is_empty():
            return delete_result
        action_label = "Godot Safe Change: Delete node"
    elif operation_kind == "scene.create_node":
        var create_result := _apply_create_node(scene_root, operation)
        if not create_result.is_empty():
            return create_result
        action_label = "Godot Safe Change: Add node"
    else:
        return _failure("UNSAFE_OPERATION", "Only the bounded safe change operations are enabled.")

    var applied_revision := _current_revision(scene_root, scene_path)
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = applied_revision
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, operation_kind, action_label)
    var report := {
        "schemaVersion": "0.2",
        "planId": String(request_body.get("planId", "")),
        "status": "applied",
        "revision": applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    }
    return _success("report", report)

func _apply_scene_property_change(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var node_path := String(operation.get("nodePath", ""))
    var property := String(operation.get("property", ""))
    if not _is_safe_node_path(node_path):
        return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
    var node: Node = _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The requested scene node does not exist.")

    if property == "size" and node.get_parent() is VBoxContainer:
        return _failure("VALIDATION_FAILED", "The parent VBoxContainer controls this node's size.")
    var converted = _property_value(node, property, operation.get("value"))
    if converted == null:
        return _failure("UNSAFE_OPERATION", "The requested node property is not allowlisted for this node type.")
    var old_value = _property_snapshot(node, property)
    if old_value == null:
        return _failure("VALIDATION_FAILED", "The requested node property is not readable.")

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Set property")
    undo_redo.add_do_property(node, property, converted)
    undo_redo.add_undo_property(node, property, _property_value(node, property, old_value))
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.set_property", "Godot Safe Change: Set property")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": String(request_body.get("planId", "")),
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _apply_attach_script(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var node_path := String(operation.get("nodePath", ""))
    var script_path := String(operation.get("scriptPath", ""))
    if not _is_safe_node_path(node_path) or not _is_safe_script_path(script_path):
        return _failure("UNSAFE_OPERATION", "Only safe scene node paths and project-relative .gd scripts can be attached.")
    var node: Node = _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The requested scene node does not exist.")
    var script_resource: Variant = ResourceLoader.load(script_path)
    if script_resource == null or not script_resource is Script:
        return _failure("OPERATION_REJECTED", "The requested resource is not an attachable script.")

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Attach script")
    undo_redo.add_do_property(node, "script", script_resource)
    undo_redo.add_undo_property(node, "script", node.get_script())
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.attach_script", "Godot Safe Change: Attach script")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _apply_detach_script(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var node_path := String(operation.get("nodePath", ""))
    if not _is_safe_node_path(node_path):
        return _failure("UNSAFE_OPERATION", "Only safe scene node paths can have scripts detached.")
    var node: Node = _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The requested scene node does not exist.")
    var script_resource: Variant = node.get_script()
    if script_resource == null or not script_resource is Script:
        return _failure("VALIDATION_FAILED", "The requested scene node does not have a script.")
    var script_path := String(script_resource.resource_path)
    if not _is_safe_script_path(script_path):
        return _failure("UNSAFE_OPERATION", "Only existing project-local GDScripts can be detached.")

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Detach script", 0, scene_root)
    undo_redo.add_do_property(node, "script", null)
    undo_redo.add_undo_property(node, "script", script_resource)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.detach_script", "Godot Safe Change: Detach script")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _apply_resource_change(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var resource_path := String(operation.get("resourcePath", ""))
    var from_path := String(operation.get("from", ""))
    var to_path := String(operation.get("to", ""))
    if not _is_safe_resource_path(resource_path):
        return _failure("UNSAFE_OPERATION", "Only project-relative scene/resource files can be modified.")
    if not _is_safe_resource_identifier(from_path) or not _is_safe_resource_identifier(to_path):
        return _failure("VALIDATION_FAILED", "Resource references must use safe res:// or uid:// identifiers.")

    var snapshot_result := _read_resource_snapshot(resource_path)
    if snapshot_result.is_empty() or not snapshot_result.get("ok", false):
        return snapshot_result
    var snapshot: Dictionary = snapshot_result["snapshot"]
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    if expected_file_revision == "" or expected_file_revision != String(snapshot["revision"]):
        return _failure("REVISION_CONFLICT", "The resource changed after preview.", 409)
    var content := String(snapshot["content"])
    if not content.contains(from_path):
        return _failure("VALIDATION_FAILED", "The resource reference was not found in the target file.")
    var next_content := content.replace(from_path, to_path)
    var plan_id := String(request_body.get("planId", ""))
    var write_error := _atomic_replace_script(resource_path, next_content, plan_id)
    if not write_error.is_empty():
        return write_error

    var file_revision := str(next_content.hash())
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = plan_id
    last_applied_revision = _current_revision(scene_root, scene_path)
    last_applied_kind = "resource"
    last_resource_path = resource_path
    last_resource_original_content = content
    last_resource_applied_revision = file_revision
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "fileRevision": file_revision,
        "operationCount": 1,
        "undoLabel": "Godot Safe Change: Replace resource reference",
    })

# Saves the edited scene to its own .tscn. The original bytes are kept so the
# save rolls back like a resource file change (byte restore behind a file
# revision guard); the in-memory scene is never touched.
func _apply_scene_save(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var requested_path := String(operation.get("scenePath", ""))
    if scene_path == "" or requested_path != scene_path:
        return _failure(
            "VALIDATION_FAILED",
            "scene.save only saves the scene that is currently open in the editor.",
            400,
            {"scenePath": requested_path, "currentScenePath": scene_path},
        )
    var snapshot_result := _read_resource_snapshot(scene_path)
    if snapshot_result.is_empty() or not snapshot_result.get("ok", false):
        return snapshot_result
    var snapshot: Dictionary = snapshot_result["snapshot"]
    var original_content := String(snapshot["content"])
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    if expected_file_revision == "" or expected_file_revision != String(snapshot["revision"]):
        return _failure("REVISION_CONFLICT", "The scene file changed on disk after preview.", 409)

    var plan_id := String(request_body.get("planId", ""))
    var save_error := EditorInterface.save_scene()
    var saved_result := _read_resource_snapshot(scene_path)
    if save_error != OK or saved_result.is_empty() or not saved_result.get("ok", false):
        if not saved_result.is_empty() and saved_result.get("ok", false) and String(saved_result["snapshot"]["revision"]) != String(snapshot["revision"]):
            _atomic_replace_script(scene_path, original_content, plan_id + "-save-failed")
        return _failure("OPERATION_REJECTED", "Godot could not save the current scene.", 409, {"error": save_error, "scenePath": scene_path})

    var file_revision := String(saved_result["snapshot"]["revision"])
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = plan_id
    last_applied_revision = _current_revision(scene_root, scene_path)
    last_applied_kind = "resource"
    last_resource_path = scene_path
    last_resource_original_content = original_content
    last_resource_applied_revision = file_revision
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "fileRevision": file_revision,
        "operationCount": 1,
        "undoLabel": "Godot Safe Change: Save scene",
    })

func _apply_input_action_change(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var operation_kind := String(operation.get("kind", ""))
    var removing_key := operation_kind == "project.input_action.remove_key"
    var replacing_key := operation_kind == "project.input_action.replace_key"
    var action_name := String(operation.get("actionName", ""))
    var physical_keycode_value: Variant = operation.get("fromPhysicalKeycode") if replacing_key else operation.get("physicalKeycode")
    if not _is_safe_input_action_name(action_name) or not _is_valid_integer(physical_keycode_value, 1.0, 10000.0):
        return _failure("VALIDATION_FAILED", "The input action name or physical keycode is invalid.")
    var physical_keycode := int(physical_keycode_value)
    var target_physical_keycode := -1
    if replacing_key:
        var target_value: Variant = operation.get("toPhysicalKeycode")
        if not _is_valid_integer(target_value, 1.0, 10000.0) or int(target_value) == physical_keycode:
            return _failure("VALIDATION_FAILED", "The source and target physical keycodes must be different valid integers.")
        target_physical_keycode = int(target_value)
    if not removing_key and not replacing_key and operation.has("deadzone") and not _is_valid_number(operation["deadzone"], 0.0, 1.0):
        return _failure("VALIDATION_FAILED", "deadzone must be a finite number from 0 to 1.")

    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    var actual_file_revision := _project_settings_revision()
    if expected_file_revision == "" or expected_file_revision != actual_file_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed after preview.",
            409,
            {"expectedFileRevision": expected_file_revision, "actualFileRevision": actual_file_revision},
        )

    var setting_key := "input/" + action_name
    var raw_setting: Variant = ProjectSettings.get_setting(setting_key, null)
    var original_setting: Variant = null
    var next_setting: Dictionary = {}
    var existing_events: Array = []
    var matching_key_indices: Array[int] = []
    var target_key_is_mapped := false
    if typeof(raw_setting) == TYPE_DICTIONARY:
        original_setting = raw_setting.duplicate(true)
        next_setting = raw_setting.duplicate(true)
        var configured_events: Variant = next_setting.get("events", [])
        if typeof(configured_events) == TYPE_ARRAY:
            existing_events = configured_events.duplicate(true)
    for event_index in range(existing_events.size()):
        var event_snapshot := _input_event_snapshot(existing_events[event_index])
        if event_snapshot.get("type") == "InputEventKey":
            if int(event_snapshot.get("physicalKeycode", -1)) == physical_keycode:
                matching_key_indices.append(event_index)
            if replacing_key and (int(event_snapshot.get("physicalKeycode", -1)) == target_physical_keycode or int(event_snapshot.get("keycode", -1)) == target_physical_keycode):
                target_key_is_mapped = true

    if removing_key:
        if typeof(raw_setting) != TYPE_DICTIONARY or matching_key_indices.is_empty():
            return _failure("VALIDATION_FAILED", "The physical key is not mapped to this input action.")
        if matching_key_indices.size() != 1:
            return _failure(
                "OPERATION_REJECTED",
                "The input action contains duplicate matching key events; refusing an ambiguous removal.",
                409,
                {"actionName": action_name, "physicalKeycode": physical_keycode, "matchCount": matching_key_indices.size()},
            )
        existing_events.remove_at(matching_key_indices[0])
    elif replacing_key:
        if typeof(raw_setting) != TYPE_DICTIONARY or matching_key_indices.is_empty():
            return _failure("VALIDATION_FAILED", "The physical key to replace is not mapped to this input action.")
        if matching_key_indices.size() != 1:
            return _failure(
                "OPERATION_REJECTED",
                "The input action contains duplicate matching key events; refusing an ambiguous replacement.",
                409,
                {"actionName": action_name, "physicalKeycode": physical_keycode, "matchCount": matching_key_indices.size()},
            )
        var source_key_event := existing_events[matching_key_indices[0]] as InputEventKey
        if source_key_event == null or source_key_event.keycode != 0:
            return _failure(
                "OPERATION_REJECTED",
                "Only an unambiguous pure physical key binding can be replaced.",
                409,
                {"actionName": action_name, "physicalKeycode": physical_keycode},
            )
        if target_key_is_mapped:
            return _failure("VALIDATION_FAILED", "The target key is already mapped to this input action.")
        var replacement_key_event := source_key_event.duplicate(true) as InputEventKey
        if replacement_key_event == null:
            return _failure("OPERATION_REJECTED", "Godot could not duplicate the input key event safely.")
        replacement_key_event.physical_keycode = target_physical_keycode
        existing_events[matching_key_indices[0]] = replacement_key_event
    else:
        if not matching_key_indices.is_empty():
            return _failure("VALIDATION_FAILED", "The physical key is already mapped to this input action.")
        var key_event := InputEventKey.new()
        key_event.physical_keycode = physical_keycode
        key_event.pressed = true
        var deadzone_value: Variant = operation.get("deadzone", next_setting.get("deadzone", 0.2))
        if not _is_valid_number(deadzone_value, 0.0, 1.0):
            return _failure("VALIDATION_FAILED", "deadzone must be a finite number from 0 to 1.")
        next_setting["deadzone"] = float(deadzone_value)
        existing_events.append(key_event)
    next_setting["events"] = existing_events
    ProjectSettings.set_setting(setting_key, next_setting)
    var save_error := ProjectSettings.save()
    if save_error != OK:
        if original_setting == null:
            ProjectSettings.set_setting(setting_key, null)
        else:
            ProjectSettings.set_setting(setting_key, original_setting)
        return _failure("OPERATION_REJECTED", "Godot could not save the input action change.", 409, {"error": save_error})
    InputMap.load_from_project_settings()

    var plan_id := String(request_body.get("planId", ""))
    var applied_revision := _current_revision(scene_root, scene_path)
    var applied_file_revision := _project_settings_revision()
    var input_action_verb := "Add"
    if removing_key:
        input_action_verb = "Remove"
    elif replacing_key:
        input_action_verb = "Replace"
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = plan_id
    last_applied_revision = applied_revision
    last_applied_kind = "input"
    last_input_action_name = action_name
    last_input_action_original_setting = original_setting
    last_input_action_applied_revision = applied_file_revision
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "applied",
        "revision": applied_revision,
        "fileRevision": applied_file_revision,
        "operationCount": 1,
        "undoLabel": "Godot Safe Change: " + input_action_verb + " input action key",
    })

func _apply_project_setting_change(request_body: Dictionary) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var validation_error := _validate_project_setting_operation(operation)
    if not validation_error.is_empty():
        return validation_error

    var setting_key := String(operation["settingKey"])
    var next_value: Variant = _normalize_project_setting_value(setting_key, operation["value"])
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    var original_result := _project_setting_disk_snapshot(setting_key)
    if not original_result.get("ok", false):
        return original_result
    var original_snapshot: Dictionary = original_result["snapshot"]
    var actual_file_revision := String(original_snapshot["revision"])
    if expected_file_revision == "" or expected_file_revision != actual_file_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed after preview.",
            409,
            {"expectedFileRevision": expected_file_revision, "actualFileRevision": actual_file_revision},
        )
    if last_project_setting_pending_recovery:
        return _failure(
            "PROJECT_BUSY",
            "A previous project setting persistence operation still requires recovery; resolve it before applying another change.",
            409,
            {"phase": last_project_setting_recovery_phase},
        )

    var original_exists := bool(original_snapshot.get("exists", false))
    var original_value: Variant = _copy_project_setting_value(original_result.get("effectiveValue", null))
    if _project_setting_values_equal(original_value, next_value):
        return _failure("OPERATION_REJECTED", "The requested project setting already has that effective value.")

    var original_bytes: PackedByteArray = original_result.get("bytes", PackedByteArray())
    ProjectSettings.set_setting(setting_key, next_value)
    var save_error := ProjectSettings.save()
    var attempted_bytes := _read_project_settings_bytes()
    if save_error != OK:
        _restore_project_setting_in_memory(setting_key, original_exists, original_value)
        var recovery := _recover_project_setting_bytes(original_bytes, actual_file_revision, attempted_bytes, setting_key, next_value, String(request_body.get("planId", "")) + "-save")
        if not recovery.is_empty():
            _remember_project_setting_recovery(request_body, setting_key, original_exists, original_value, original_bytes, actual_file_revision, attempted_bytes, next_value, "save")
            return _failure(
                "OPERATION_REJECTED",
                "Godot could not save the project setting and recovery is required.",
                409,
                {"error": save_error, "phase": "save", "recoveryRequired": true, "originalRevision": actual_file_revision, "currentRevision": _project_settings_revision()},
            )
        return _failure(
            "OPERATION_REJECTED",
            "Godot could not save the project setting change; the original file was restored.",
            409,
            {"error": save_error, "phase": "save", "recoveryRequired": false, "originalRevision": actual_file_revision},
        )

    var readback_result := _project_setting_disk_snapshot(setting_key)
    var readback_ok := readback_result.get("ok", false)
    if readback_ok:
        var readback_effective: Variant = readback_result.get("effectiveValue", null)
        readback_ok = _project_setting_values_equal(readback_effective, next_value)
    if not readback_ok:
        _restore_project_setting_in_memory(setting_key, original_exists, original_value)
        var recovery_error := _recover_project_setting_bytes(original_bytes, actual_file_revision, attempted_bytes, setting_key, next_value, String(request_body.get("planId", "")) + "-verify")
        if not recovery_error.is_empty():
            _remember_project_setting_recovery(request_body, setting_key, original_exists, original_value, original_bytes, actual_file_revision, attempted_bytes, next_value, "verify")
            return _failure(
                "OPERATION_REJECTED",
                "Godot could not verify the saved project setting and recovery is required.",
                409,
                {"phase": "verify", "recoveryRequired": true, "originalRevision": actual_file_revision, "currentRevision": _project_settings_revision()},
            )
        return _failure(
            "OPERATION_REJECTED",
            "Godot could not verify the saved project setting; the original file was restored.",
            409,
            {"phase": "verify", "recoveryRequired": false, "originalRevision": actual_file_revision},
        )

    var plan_id := String(request_body.get("planId", ""))
    var applied_file_revision := String(readback_result["snapshot"]["revision"])
    _clear_project_setting_recovery_journal()
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = plan_id
    last_applied_revision = applied_file_revision
    last_applied_kind = "project_setting"
    last_project_setting_key = setting_key
    last_project_setting_original_exists = original_exists
    last_project_setting_original_value = original_value
    last_project_setting_original_effective_value = original_value
    last_project_setting_original_bytes = original_bytes
    last_project_setting_original_revision = actual_file_revision
    last_project_setting_applied_value = next_value
    last_project_setting_applied_bytes = _read_project_settings_bytes()
    last_project_setting_applied_revision = applied_file_revision
    last_project_setting_pending_recovery = false
    last_project_setting_recovery_phase = ""
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "applied",
        "revision": applied_file_revision,
        "fileRevision": applied_file_revision,
        "operationCount": 1,
        "undoLabel": "Godot Safe Change: Set project setting",
    })

func _apply_autoload_change(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var operation_kind := String(operation.get("kind", ""))
    var adding_autoload := operation_kind == "project.autoload.add"
    var autoload_name := String(operation.get("name", ""))
    if not _is_safe_autoload_name(autoload_name):
        return _failure("VALIDATION_FAILED", "The autoload name is invalid.")

    var script_path := ""
    if adding_autoload:
        script_path = String(operation.get("scriptPath", ""))
        if not _is_safe_script_path(script_path):
            return _failure("UNSAFE_OPERATION", "scriptPath must be a safe project GDScript path.")

    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    var actual_file_revision := _project_settings_revision()
    if expected_file_revision == "" or expected_file_revision != actual_file_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed after preview.",
            409,
            {"expectedFileRevision": expected_file_revision, "actualFileRevision": actual_file_revision},
        )

    var setting_key := "autoload/" + autoload_name
    var raw_setting: Variant = ProjectSettings.get_setting(setting_key, null)
    var original_setting: Variant = null
    if typeof(raw_setting) == TYPE_STRING and String(raw_setting) != "":
        original_setting = String(raw_setting)

    var next_setting: Variant
    if adding_autoload:
        if original_setting != null:
            return _failure("VALIDATION_FAILED", "An autoload with the requested name already exists.")
        if not FileAccess.file_exists(script_path):
            return _failure("VALIDATION_FAILED", "The requested autoload script does not exist in the project.")
        next_setting = "*" + script_path
    else:
        if original_setting == null:
            return _failure("VALIDATION_FAILED", "The requested autoload does not exist.")
        next_setting = null

    if next_setting == null:
        ProjectSettings.set_setting(setting_key, null)
    else:
        ProjectSettings.set_setting(setting_key, next_setting)
    var save_error := ProjectSettings.save()
    if save_error != OK:
        if original_setting == null:
            ProjectSettings.set_setting(setting_key, null)
        else:
            ProjectSettings.set_setting(setting_key, original_setting)
        return _failure("OPERATION_REJECTED", "Godot could not save the autoload change.", 409, {"error": save_error})

    var plan_id := String(request_body.get("planId", ""))
    var applied_revision := _current_revision(scene_root, scene_path)
    var applied_file_revision := _project_settings_revision()
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = plan_id
    last_applied_revision = applied_revision
    last_applied_kind = "autoload"
    last_autoload_name = autoload_name
    last_autoload_original_setting = original_setting
    last_autoload_applied_revision = applied_file_revision
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "applied",
        "revision": applied_revision,
        "fileRevision": applied_file_revision,
        "operationCount": 1,
        "undoLabel": ("Godot Safe Change: Add autoload" if adding_autoload else "Godot Safe Change: Remove autoload"),
    })

func _read_resource_snapshot(resource_path: String) -> Dictionary:
    if not FileAccess.file_exists(resource_path):
        return _failure("PROJECT_NOT_FOUND", "The requested resource does not exist.", 404)
    var file := FileAccess.open(resource_path, FileAccess.READ)
    if file == null:
        return _failure("OPERATION_REJECTED", "Godot could not read the requested resource.", 409)
    var content := file.get_as_text()
    return {"ok": true, "snapshot": {"path": resource_path, "revision": str(content.hash()), "content": content}}

func _property_value(node: Node, property: String, value: Variant):
    if property == "visible" and node is CanvasItem and typeof(value) == TYPE_BOOL:
        return value
    if property == "text" and (node is Label or node is Button) and typeof(value) == TYPE_STRING and String(value).length() <= 10000:
        return value
    if property == "position" and node is Node2D and _is_valid_point(value, -1000000.0, 1000000.0):
        var position: Dictionary = value
        return Vector2(float(position["x"]), float(position["y"]))
    if property == "rotation_degrees" and node is Node2D and _is_valid_number(value, -360000.0, 360000.0):
        return float(value)
    if property == "scale" and node is Node2D and _is_valid_point(value, -1000.0, 1000.0):
        var scale: Dictionary = value
        return Vector2(float(scale["x"]), float(scale["y"]))
    if property == "size" and node is Control and _is_valid_point(value, 0.0, 1000000.0):
        var size: Dictionary = value
        return Vector2(float(size["x"]), float(size["y"]))
    if property == "color" and node is ColorRect and _is_valid_color(value):
        var color: Dictionary = value
        return Color(
            float(color["r"]),
            float(color["g"]),
            float(color["b"]),
            float(color["a"]),
        )
    return null

func _property_snapshot(node: Node, property: String):
    if property == "visible" and node is CanvasItem:
        return node.visible
    if property == "text" and (node is Label or node is Button):
        return node.text
    if property == "position" and node is Node2D:
        return {"x": node.position.x, "y": node.position.y}
    if property == "rotation_degrees" and node is Node2D:
        return node.rotation_degrees
    if property == "scale" and node is Node2D:
        return {"x": node.scale.x, "y": node.scale.y}
    if property == "size" and node is Control:
        return {"x": node.size.x, "y": node.size.y}
    if property == "color" and node is ColorRect:
        return {"r": node.color.r, "g": node.color.g, "b": node.color.b, "a": node.color.a}
    return null

func _record_scene_action(scene_root: Node, scene_path: String, kind: String, label: String) -> void:
    var undo_manager := get_undo_redo()
    var history_id := undo_manager.get_object_history_id(scene_root)
    var scene_undo_redo: UndoRedo = undo_manager.get_history_undo_redo(history_id)
    last_applied_undo_history_id = history_id
    last_applied_undo_version = scene_undo_redo.get_version()
    last_applied_undo_action = scene_undo_redo.get_current_action()
    last_applied_undo_label = scene_undo_redo.get_current_action_name()
    if last_applied_undo_label == "":
        last_applied_undo_label = label
    last_applied_kind = kind
    last_applied_scene_path = scene_path

func _clear_scene_action_state() -> void:
    last_applied_undo_history_id = -1
    last_applied_undo_version = -1
    last_applied_undo_action = -1
    last_applied_undo_label = ""
    last_applied_scene_path = ""
    last_batch_positions = []

func _clear_file_action_state() -> void:
    last_backup_id = ""
    last_script_path = ""
    last_script_original_content = ""
    last_script_applied_revision = ""
    last_script_did_not_exist = false
    last_resource_path = ""
    last_resource_original_content = ""
    last_resource_applied_revision = ""
    last_input_action_name = ""
    last_input_action_original_setting = null
    last_input_action_applied_revision = ""
    last_autoload_name = ""
    last_autoload_original_setting = null
    last_autoload_applied_revision = ""

func _clear_project_setting_state() -> void:
    last_project_setting_key = ""
    last_project_setting_original_exists = false
    last_project_setting_original_value = null
    last_project_setting_original_effective_value = null
    last_project_setting_original_bytes = PackedByteArray()
    last_project_setting_original_revision = ""
    last_project_setting_applied_value = null
    last_project_setting_applied_bytes = PackedByteArray()
    last_project_setting_applied_revision = ""
    last_project_setting_pending_recovery = false
    last_project_setting_recovery_phase = ""
    _clear_project_setting_recovery_journal()

func _clear_applied_state() -> void:
    last_applied_plan_id = ""
    last_applied_revision = ""
    last_applied_kind = ""
    _clear_scene_action_state()
    _clear_file_action_state()
    _clear_project_setting_state()

func _apply_script_create(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var script_path := String(operation.get("scriptPath", ""))
    var content := String(operation.get("content", ""))
    if not _is_safe_script_path(script_path):
        return _failure("UNSAFE_OPERATION", "Only project-relative .gd scripts can be created.")
    if content.is_empty():
        return _failure("VALIDATION_FAILED", "The new script content must not be empty.")
    if FileAccess.file_exists(script_path):
        return _failure(
            "VALIDATION_FAILED",
            "The requested script already exists; use script.replace_range to edit it.",
            400,
            {"scriptPath": script_path},
        )

    var plan_id := String(request_body.get("planId", ""))
    var write_error := _atomic_replace_script(script_path, content, plan_id)
    if not write_error.is_empty():
        return write_error

    var file_revision := str(content.hash())
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = plan_id
    last_applied_revision = _current_revision(scene_root, scene_path)
    last_applied_kind = "script"
    last_script_path = script_path
    last_script_original_content = ""
    last_script_did_not_exist = true
    last_script_applied_revision = file_revision
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "fileRevision": file_revision,
        "operationCount": 1,
        "undoLabel": "Godot Safe Change: Create script",
    })

func _apply_script_change(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var script_path := String(operation.get("scriptPath", ""))
    if not _is_safe_script_path(script_path):
        return _failure("UNSAFE_OPERATION", "Only project-relative .gd scripts can be modified.")

    var snapshot_result := _read_script_snapshot(script_path)
    if not snapshot_result.is_empty() and not snapshot_result.get("ok", false):
        return snapshot_result
    var snapshot: Dictionary = snapshot_result["snapshot"]
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    if expected_file_revision == "" or expected_file_revision != String(snapshot["revision"]):
        return _failure(
            "REVISION_CONFLICT",
            "The script changed after the preview was created.",
            409,
            {"expectedFileRevision": expected_file_revision, "actualFileRevision": snapshot["revision"]},
        )

    var content := String(snapshot["content"])
    var lines := content.split("\n")
    var start_line := int(operation.get("startLine", 0))
    var end_line := int(operation.get("endLine", 0))
    if start_line < 1 or end_line < start_line or end_line > lines.size():
        return _failure("VALIDATION_FAILED", "The script replacement range is outside the current file.")

    var next_lines: Array = []
    for line_index in range(start_line - 1):
        next_lines.append(lines[line_index])
    for replacement_line in String(operation.get("replacement", "")).split("\n"):
        next_lines.append(replacement_line)
    for line_index in range(end_line, lines.size()):
        next_lines.append(lines[line_index])
    var next_content := "\n".join(next_lines)
    var plan_id := String(request_body.get("planId", ""))
    var write_error := _atomic_replace_script(script_path, next_content, plan_id)
    if not write_error.is_empty():
        return write_error

    var file_revision := str(next_content.hash())
    _clear_scene_action_state()
    _clear_file_action_state()
    last_applied_plan_id = plan_id
    last_applied_revision = _current_revision(scene_root, scene_path)
    last_applied_kind = "script"
    last_script_path = script_path
    last_script_original_content = content
    last_script_applied_revision = file_revision
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "fileRevision": file_revision,
        "operationCount": 1,
        "undoLabel": "Godot Safe Change: Replace script range",
    })

func _read_script_snapshot(script_path: String) -> Dictionary:
    if not FileAccess.file_exists(script_path):
        return _failure("PROJECT_NOT_FOUND", "The requested script does not exist.", 404, {"scriptPath": script_path})
    var file := FileAccess.open(script_path, FileAccess.READ)
    if file == null:
        return _failure("OPERATION_REJECTED", "Godot could not read the requested script.", 409)
    var content := file.get_as_text()
    return {"ok": true, "snapshot": {"path": script_path, "revision": str(content.hash()), "content": content}}

func _atomic_replace_script(script_path: String, content: String, operation_id: String) -> Dictionary:
    var temporary_path := script_path + ".safe-change-" + operation_id + ".tmp"
    var temporary_file := FileAccess.open(temporary_path, FileAccess.WRITE)
    if temporary_file == null:
        return _failure("OPERATION_REJECTED", "Godot could not create the temporary script file.", 409)
    temporary_file.store_string(content)
    temporary_file.close()
    var rename_error := DirAccess.rename_absolute(
        ProjectSettings.globalize_path(temporary_path),
        ProjectSettings.globalize_path(script_path),
    )
    if rename_error != OK:
        DirAccess.remove_absolute(ProjectSettings.globalize_path(temporary_path))
        return _failure("OPERATION_REJECTED", "Godot could not atomically replace the script.", 409, {"error": rename_error})
    return {}

func _validate_rollback_request(request_body: Dictionary) -> Dictionary:
    if not _has_exact_keys(request_body, ["planId", "expectedRevision"], ["expectedFileRevision", "projectRoot", "editorSessionId"]):
        return _failure("VALIDATION_FAILED", "The rollback request contains unsupported or missing fields.")
    if request_body.has("editorSessionId") and (typeof(request_body["editorSessionId"]) != TYPE_STRING or not _is_safe_plan_id(String(request_body["editorSessionId"]))):
        return _failure("VALIDATION_FAILED", "editorSessionId contains unsupported characters.")
    if not _is_safe_plan_id(String(request_body.get("planId", ""))):
        return _failure("VALIDATION_FAILED", "planId contains unsupported characters.")
    if typeof(request_body.get("expectedRevision")) != TYPE_STRING or String(request_body["expectedRevision"]) == "":
        return _failure("VALIDATION_FAILED", "expectedRevision is required.")
    if request_body.has("expectedFileRevision") and (typeof(request_body["expectedFileRevision"]) != TYPE_STRING or String(request_body["expectedFileRevision"]) == ""):
        return _failure("VALIDATION_FAILED", "expectedFileRevision must be a non-empty string when provided.")
    return {}

func _rollback_change(body: Variant) -> Dictionary:
    var prepared := _prepare_change_mutation("rollback")
    if not prepared.is_empty():
        return prepared
    var result := _dispatch_rollback_change(body)
    if bool(result["body"].get("ok", false)) and last_applied_plan_id == "" and not applied_stack.is_empty():
        _restore_applied_state(applied_stack.pop_back())
    _release_change_lock()
    return result

func _dispatch_rollback_change(body: Variant) -> Dictionary:
    if typeof(body) != TYPE_DICTIONARY:
        return _failure("VALIDATION_FAILED", "The rollback request body must be a JSON object.")
    var request_body: Dictionary = body
    var request_error := _validate_rollback_request(request_body)
    if not request_error.is_empty():
        return request_error

    var plan_id := String(request_body.get("planId", ""))
    var expected_revision := String(request_body.get("expectedRevision", ""))
    var applied_session_id := String(request_body.get("editorSessionId", ""))
    if applied_session_id != "" and applied_session_id != editor_session_id and not _applied_plan_ids().has(plan_id):
        return _failure(
            "EDITOR_SESSION_ENDED",
            "The plan was applied in an editor session that has ended, so its rollback state is gone; accept it or make a new change plan to revert it.",
            409,
            {"planId": plan_id, "appliedSessionId": applied_session_id, "currentSessionId": editor_session_id},
        )
    if last_applied_kind == "project_setting":
        if plan_id == "" or plan_id != last_applied_plan_id:
            return _failure("PLAN_NOT_APPLIED", "The requested plan is not the latest applied plan.")
        return _rollback_project_setting_change(request_body, plan_id)

    var scene_root := EditorInterface.get_edited_scene_root()
    if scene_root == null:
        return _failure("VALIDATION_FAILED", "A current scene is required before rollback.")

    var scene_path := String(scene_root.scene_file_path)
    var actual_revision := _current_revision(scene_root, scene_path)
    if plan_id == "" or plan_id != last_applied_plan_id:
        return _failure("PLAN_NOT_APPLIED", "The requested plan is not the latest applied plan.")
    if expected_revision == "" or expected_revision != last_applied_revision or actual_revision != last_applied_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The editor changed after the plan was applied; refusing to undo another change.",
            409,
            {"expectedRevision": last_applied_revision, "actualRevision": actual_revision},
        )

    if last_applied_kind == "checkpoint":
        if request_body.get("expectedFileRevision") != last_resource_applied_revision:
            return _failure("REVISION_CONFLICT", "The active checkpoint changed.", 409)
        var restored := FileCheckpoints.restore(last_backup_id, last_resource_applied_revision)
        if restored.has("error"):
            return _failure(restored.error, "Checkpoint rollback failed.", 409, restored)
        _clear_applied_state()
        return _success("report", {"schemaVersion":"0.2", "planId":plan_id, "revision":actual_revision, "fileRevision":restored.revision, "status":"rolled_back", "undoLabel":"Undo file checkpoint"})
    if last_applied_kind == "script":
        return _rollback_script_change(request_body, scene_root, scene_path, plan_id)
    if last_applied_kind == "resource":
        return _rollback_resource_change(request_body, scene_root, scene_path, plan_id)
    if last_applied_kind == "input":
        return _rollback_input_action_change(request_body, scene_root, scene_path, plan_id)
    if last_applied_kind == "autoload":
        return _rollback_autoload_change(request_body, scene_root, scene_path, plan_id)
    if last_applied_scene_path != scene_path or last_applied_undo_history_id < 0 or last_applied_undo_version < 0:
        return _failure("REVISION_CONFLICT", "The applied scene history is no longer available for a safe rollback.", 409)

    var undo_manager := get_undo_redo()
    var history_id := undo_manager.get_object_history_id(scene_root)
    var scene_undo_redo: UndoRedo = undo_manager.get_history_undo_redo(history_id)
    var current_action := scene_undo_redo.get_current_action()
    var current_label := scene_undo_redo.get_current_action_name()
    if history_id != last_applied_undo_history_id \
        or scene_undo_redo.get_version() != last_applied_undo_version \
        or current_action != last_applied_undo_action \
        or current_label != last_applied_undo_label:
        return _failure(
            "REVISION_CONFLICT",
            "The editor UndoRedo history changed after the plan was applied; refusing to undo another action.",
            409,
            {
                "expectedHistoryId": last_applied_undo_history_id,
                "actualHistoryId": history_id,
                "expectedVersion": last_applied_undo_version,
                "actualVersion": scene_undo_redo.get_version(),
                "expectedAction": last_applied_undo_action,
                "actualAction": current_action,
                "expectedLabel": last_applied_undo_label,
                "actualLabel": current_label,
            },
        )
    if last_applied_kind == "scene_batch":
        return _rollback_scene_batch(scene_root, scene_path, plan_id)
    if not scene_undo_redo.undo():
        return _failure("ROLLBACK_FAILED", "Godot could not undo the applied scene change.", 409)

    var rollback_revision := _current_revision(scene_root, scene_path)
    var undo_label := last_applied_undo_label
    _clear_applied_state()
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "rolled_back",
        "revision": rollback_revision,
        "undoLabel": undo_label,
    })

func _scene_undo_position(scene_root: Node) -> Dictionary:
    var undo_manager := get_undo_redo()
    var history_id := undo_manager.get_object_history_id(scene_root)
    var scene_undo_redo: UndoRedo = undo_manager.get_history_undo_redo(history_id)
    return {
        "historyId": history_id,
        "version": scene_undo_redo.get_version(),
        "action": scene_undo_redo.get_current_action(),
    }

# Undoes recorded operations newest first. Each undo must find the scene history exactly
# where that operation left it, so another action is never undone; positions keeps what remains.
func _undo_batch_positions(scene_root: Node, positions: Array) -> Dictionary:
    var undone := 0
    while not positions.is_empty():
        var expected: Dictionary = positions.back()
        var current := _scene_undo_position(scene_root)
        if int(current["historyId"]) != int(expected["historyId"]) \
            or int(current["version"]) != int(expected["version"]) \
            or int(current["action"]) != int(expected["action"]):
            return {"ok": false, "undone": undone, "expected": expected, "actual": current}
        var scene_undo_redo: UndoRedo = get_undo_redo().get_history_undo_redo(int(expected["historyId"]))
        if not scene_undo_redo.undo():
            return {"ok": false, "undone": undone, "expected": expected, "actual": current}
        positions.pop_back()
        undone += 1
    return {"ok": true, "undone": undone}

# Applies 2-10 scene operations as one plan: each goes through the single-operation
# dispatcher against the live scene, and a failure undoes the operations already committed.
func _apply_scene_batch(request_body: Dictionary) -> Dictionary:
    if not _has_exact_keys(request_body, ["projectRoot", "planId", "expectedRevision", "operations"], ["expectedFileRevisions"]):
        return _failure("VALIDATION_FAILED", "The change request contains unsupported or missing fields.")
    if typeof(request_body.get("projectRoot")) != TYPE_STRING or String(request_body["projectRoot"]) == "":
        return _failure("VALIDATION_FAILED", "projectRoot is required.")
    var plan_id := String(request_body.get("planId", ""))
    if not _is_safe_plan_id(plan_id):
        return _failure("VALIDATION_FAILED", "planId contains unsupported characters.")
    var operations: Array = request_body["operations"]
    if operations.size() < 2 or operations.size() > MAX_OPERATIONS_PER_PLAN:
        return _failure(
            "UNSAFE_OPERATION",
            "A change plan may combine at most %d scene operations." % MAX_OPERATIONS_PER_PLAN,
            400,
            {"operationCount": operations.size(), "maxOperationsPerPlan": MAX_OPERATIONS_PER_PLAN},
        )
    var file_revisions: Array = []
    if request_body.has("expectedFileRevisions"):
        if typeof(request_body["expectedFileRevisions"]) != TYPE_ARRAY or request_body["expectedFileRevisions"].size() != operations.size():
            return _failure("VALIDATION_FAILED", "expectedFileRevisions must list one entry per operation.")
        file_revisions = request_body["expectedFileRevisions"]
    else:
        file_revisions.resize(operations.size())
    for index in range(operations.size()):
        var revision: Variant = file_revisions[index]
        if revision != null and (typeof(revision) != TYPE_STRING or String(revision) == ""):
            return _failure("VALIDATION_FAILED", "expectedFileRevisions entries must be null or non-empty strings.", 400, {"operationIndex": index})
        var operation: Variant = operations[index]
        var kind := String(operation.get("kind", "")) if typeof(operation) == TYPE_DICTIONARY else ""
        if not BATCHABLE_OPERATION_KINDS.has(kind):
            return _failure(
                "UNSAFE_OPERATION",
                "Only in-memory scene operations can be combined into one change plan.",
                400,
                {"operationIndex": index, "kind": kind},
            )
    if last_project_setting_pending_recovery:
        return _failure(
            "PROJECT_BUSY",
            "A previous project setting persistence operation still requires recovery; resolve it before applying another change.",
            409,
            {"phase": last_project_setting_recovery_phase},
        )

    var scene_root := EditorInterface.get_edited_scene_root()
    if scene_root == null:
        return _failure("VALIDATION_FAILED", "A current scene is required before applying a change.")
    var scene_path := String(scene_root.scene_file_path)
    var expected_revision := String(request_body.get("expectedRevision", ""))
    var actual_revision := _current_revision(scene_root, scene_path)
    if expected_revision == "" or expected_revision != actual_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The current editor revision does not match the requested revision.",
            409,
            {"expectedRevision": expected_revision, "actualRevision": actual_revision},
        )
    if last_applied_plan_id != "":
        return _failure(
            "PLAN_ALREADY_APPLIED",
            "The plan is already applied through this editor bridge.",
            409,
            {"planId": last_applied_plan_id},
        )

    var positions := []
    for index in range(operations.size()):
        var operation_request := {
            "projectRoot": request_body["projectRoot"],
            "planId": plan_id,
            "expectedRevision": _current_revision(scene_root, scene_path),
            "operations": [operations[index]],
        }
        if file_revisions[index] != null:
            operation_request["expectedFileRevision"] = String(file_revisions[index])
        var result := _dispatch_apply_change(operation_request)
        var result_body: Dictionary = result["body"]
        if not bool(result_body.get("ok", false)):
            _clear_applied_state()
            var undo_result := _undo_batch_positions(scene_root, positions)
            var operation_error: Dictionary = result_body.get("error", {})
            if not bool(undo_result["ok"]):
                return _failure(
                    "ROLLBACK_FAILED",
                    "Operation #%d failed and the operations before it could not all be undone; check the scene before continuing." % (index + 1),
                    409,
                    {
                        "operationIndex": index,
                        "undoneOperations": undo_result["undone"],
                        "remainingOperations": positions.size(),
                        "operationError": operation_error,
                    },
                )
            var details: Variant = operation_error.get("details", {})
            if typeof(details) != TYPE_DICTIONARY:
                details = {}
            details["operationIndex"] = index
            details["undoneOperations"] = undo_result["undone"]
            return _failure(
                String(operation_error.get("code", "OPERATION_REJECTED")),
                "Operation #%d: %s No operation of the plan remains applied." % [index + 1, String(operation_error.get("message", ""))],
                int(result.get("status", 409)),
                details,
            )
        positions.append({
            "historyId": last_applied_undo_history_id,
            "version": last_applied_undo_version,
            "action": last_applied_undo_action,
            "label": last_applied_undo_label,
        })
        _clear_applied_state()

    var last_position: Dictionary = positions.back()
    last_applied_plan_id = plan_id
    last_applied_revision = _current_revision(scene_root, scene_path)
    last_applied_kind = "scene_batch"
    last_applied_scene_path = scene_path
    last_applied_undo_history_id = int(last_position["historyId"])
    last_applied_undo_version = int(last_position["version"])
    last_applied_undo_action = int(last_position["action"])
    last_applied_undo_label = String(last_position["label"])
    last_batch_positions = positions
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": positions.size(),
        "undoLabel": last_applied_undo_label,
    })

func _rollback_scene_batch(scene_root: Node, scene_path: String, plan_id: String) -> Dictionary:
    var positions: Array = last_batch_positions.duplicate(true)
    var operation_count := positions.size()
    var undo_label := last_applied_undo_label
    var undo_result := _undo_batch_positions(scene_root, positions)
    if not bool(undo_result["ok"]):
        # Keep the operations that are still applied so the plan stays honest about its state.
        last_batch_positions = positions
        last_applied_revision = _current_revision(scene_root, scene_path)
        if not positions.is_empty():
            var top: Dictionary = positions.back()
            last_applied_undo_version = int(top["version"])
            last_applied_undo_action = int(top["action"])
            last_applied_undo_label = String(top["label"])
        return _failure(
            "ROLLBACK_FAILED",
            "Godot could not undo every operation of the plan; check the scene before continuing.",
            409,
            {
                "planId": plan_id,
                "operationCount": operation_count,
                "undoneOperations": undo_result["undone"],
                "remainingOperations": positions.size(),
            },
        )
    var rollback_revision := _current_revision(scene_root, scene_path)
    _clear_applied_state()
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "rolled_back",
        "revision": rollback_revision,
        "undoLabel": undo_label,
    })

func _rollback_script_change(request_body: Dictionary, scene_root: Node, scene_path: String, plan_id: String) -> Dictionary:
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    if expected_file_revision == "" or expected_file_revision != last_script_applied_revision:
        return _failure("REVISION_CONFLICT", "The script revision does not match the applied plan.", 409)

    if last_script_did_not_exist:
        var created_snapshot := _read_script_snapshot(last_script_path)
        if not created_snapshot.is_empty() and created_snapshot.get("ok", false):
            var created_content: Dictionary = created_snapshot["snapshot"]
            if String(created_content["revision"]) != last_script_applied_revision:
                return _failure(
                    "REVISION_CONFLICT",
                    "The created script changed after apply; refusing to delete it.",
                    409,
                    {"scriptPath": last_script_path},
                )
        var delete_error := DirAccess.remove_absolute(ProjectSettings.globalize_path(last_script_path))
        if delete_error != OK and FileAccess.file_exists(last_script_path):
            return _failure(
                "OPERATION_REJECTED",
                "Godot could not delete the created script during rollback.",
                409,
                {"error": delete_error},
            )
        var creation_rollback_revision := _current_revision(scene_root, scene_path)
        _clear_applied_state()
        return _success("report", {
            "schemaVersion": "0.2",
            "planId": plan_id,
            "status": "rolled_back",
            "revision": creation_rollback_revision,
            "undoLabel": "Godot Safe Change: Delete created script",
        })

    var snapshot_result := _read_script_snapshot(last_script_path)
    if snapshot_result.is_empty() or not snapshot_result.get("ok", false):
        return snapshot_result
    var current_snapshot: Dictionary = snapshot_result["snapshot"]
    if String(current_snapshot["revision"]) != last_script_applied_revision:
        return _failure("REVISION_CONFLICT", "The script changed after apply; refusing to overwrite it.", 409)

    var write_error := _atomic_replace_script(last_script_path, last_script_original_content, plan_id + "-rollback")
    if not write_error.is_empty():
        return write_error

    var rollback_revision := _current_revision(scene_root, scene_path)
    var restored_file_revision := str(last_script_original_content.hash())
    _clear_applied_state()
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "rolled_back",
        "revision": rollback_revision,
        "fileRevision": restored_file_revision,
        "undoLabel": "Godot Safe Change: Restore script content",
    })

func _rollback_resource_change(request_body: Dictionary, scene_root: Node, scene_path: String, plan_id: String) -> Dictionary:
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    if expected_file_revision == "" or expected_file_revision != last_resource_applied_revision:
        return _failure("REVISION_CONFLICT", "The resource revision does not match the applied plan.", 409)

    var snapshot_result := _read_resource_snapshot(last_resource_path)
    if snapshot_result.is_empty() or not snapshot_result.get("ok", false):
        return snapshot_result
    var current_snapshot: Dictionary = snapshot_result["snapshot"]
    if String(current_snapshot["revision"]) != last_resource_applied_revision:
        return _failure("REVISION_CONFLICT", "The resource changed after apply; refusing to overwrite it.", 409)

    var write_error := _atomic_replace_script(last_resource_path, last_resource_original_content, plan_id + "-rollback")
    if not write_error.is_empty():
        return write_error

    var rollback_revision := _current_revision(scene_root, scene_path)
    var restored_file_revision := str(last_resource_original_content.hash())
    _clear_applied_state()
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "rolled_back",
        "revision": rollback_revision,
        "fileRevision": restored_file_revision,
        "undoLabel": "Godot Safe Change: Restore resource content",
    })

func _rollback_input_action_change(request_body: Dictionary, scene_root: Node, scene_path: String, plan_id: String) -> Dictionary:
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    var actual_file_revision := _project_settings_revision()
    if expected_file_revision == "" or expected_file_revision != last_input_action_applied_revision or actual_file_revision != last_input_action_applied_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed after input action apply; refusing to overwrite it.",
            409,
            {"expectedFileRevision": last_input_action_applied_revision, "actualFileRevision": actual_file_revision},
        )

    var setting_key := "input/" + last_input_action_name
    if last_input_action_original_setting == null:
        ProjectSettings.set_setting(setting_key, null)
    else:
        ProjectSettings.set_setting(setting_key, last_input_action_original_setting)
    var save_error := ProjectSettings.save()
    if save_error != OK:
        return _failure("OPERATION_REJECTED", "Godot could not roll back the input action change.", 409, {"error": save_error})
    InputMap.load_from_project_settings()

    var rollback_revision := _current_revision(scene_root, scene_path)
    var restored_file_revision := _project_settings_revision()
    _clear_applied_state()
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "rolled_back",
        "revision": rollback_revision,
        "fileRevision": restored_file_revision,
        "undoLabel": "Godot Safe Change: Restore input action",
    })

func _rollback_autoload_change(request_body: Dictionary, scene_root: Node, scene_path: String, plan_id: String) -> Dictionary:
    var actual_file_revision := _project_settings_revision()
    if actual_file_revision != last_autoload_applied_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed after autoload apply; refusing to overwrite it.",
            409,
            {"expectedFileRevision": last_autoload_applied_revision, "actualFileRevision": actual_file_revision},
        )

    var setting_key := "autoload/" + last_autoload_name
    if last_autoload_original_setting == null:
        ProjectSettings.set_setting(setting_key, null)
    else:
        ProjectSettings.set_setting(setting_key, last_autoload_original_setting)
    var save_error := ProjectSettings.save()
    if save_error != OK:
        return _failure("OPERATION_REJECTED", "Godot could not roll back the autoload change.", 409, {"error": save_error})

    var rollback_revision := _current_revision(scene_root, scene_path)
    var restored_file_revision := _project_settings_revision()
    _clear_applied_state()
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "rolled_back",
        "revision": rollback_revision,
        "fileRevision": restored_file_revision,
        "undoLabel": "Godot Safe Change: Restore autoload",
    })

func _complete_project_setting_rollback(plan_id: String, setting_key: String) -> Dictionary:
    var restored_snapshot := _project_setting_disk_snapshot(setting_key)
    var restored_ok := restored_snapshot.get("ok", false)
    if restored_ok:
        restored_ok = _read_project_settings_bytes() == last_project_setting_original_bytes
        restored_ok = restored_ok and String(restored_snapshot["snapshot"]["revision"]) == last_project_setting_original_revision
        restored_ok = restored_ok and _project_setting_values_equal(
            restored_snapshot.get("effectiveValue", null),
            last_project_setting_original_effective_value,
        )
    if not restored_ok:
        last_project_setting_pending_recovery = true
        last_project_setting_recovery_phase = "rollback-verify"
        _write_project_setting_recovery_journal()
        return _failure(
            "OPERATION_REJECTED",
            "Godot could not verify the restored project setting and recovery is required.",
            409,
            {
                "phase": "rollback-verify",
                "recoveryRequired": true,
                "originalRevision": last_project_setting_original_revision,
                "currentRevision": _project_settings_revision(),
            },
        )

    var restored_file_revision := String(restored_snapshot["snapshot"]["revision"])
    _clear_applied_state()
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": plan_id,
        "status": "rolled_back",
        "revision": restored_file_revision,
        "fileRevision": restored_file_revision,
        "undoLabel": "Godot Safe Change: Restore project setting",
    })

func _rollback_project_setting_change(request_body: Dictionary, plan_id: String) -> Dictionary:
    var expected_revision := String(request_body.get("expectedRevision", ""))
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    var actual_file_revision := _project_settings_revision()
    var current_bytes := _read_project_settings_bytes()
    var setting_key := last_project_setting_key

    if last_project_setting_pending_recovery:
        if current_bytes == last_project_setting_original_bytes:
            _restore_project_setting_in_memory(
                setting_key,
                last_project_setting_original_exists,
                last_project_setting_original_value,
            )
            return _complete_project_setting_rollback(plan_id, setting_key)
        if current_bytes != last_project_setting_applied_bytes:
            return _failure(
                "REVISION_CONFLICT",
                "The project settings changed during recovery; refusing to overwrite external edits.",
                409,
                {
                    "originalRevision": last_project_setting_original_revision,
                    "currentRevision": actual_file_revision,
                },
            )
        if expected_revision == "" or expected_file_revision == "" \
            or actual_file_revision != last_project_setting_applied_revision \
            or expected_revision != actual_file_revision \
            or expected_file_revision != actual_file_revision:
            return _failure(
                "REVISION_CONFLICT",
                "The project settings changed during recovery; refusing to overwrite external edits.",
                409,
                {
                    "expectedRevision": last_project_setting_applied_revision,
                    "expectedFileRevision": last_project_setting_applied_revision,
                    "actualRevision": actual_file_revision,
                },
            )
        var recovery_result := _recover_project_setting_bytes(
            last_project_setting_original_bytes,
            last_project_setting_original_revision,
            last_project_setting_applied_bytes,
            setting_key,
            last_project_setting_applied_value,
            plan_id + "-rollback-recovery",
        )
        if not recovery_result.is_empty():
            if _project_setting_recovery_error_code(recovery_result) == "REVISION_CONFLICT":
                return recovery_result
            last_project_setting_recovery_phase = "rollback"
            _write_project_setting_recovery_journal()
            return _failure(
                "OPERATION_REJECTED",
                "Godot could not complete project setting recovery; retry rollback without changing the file.",
                409,
                {
                    "phase": "rollback",
                    "recoveryRequired": true,
                    "originalRevision": last_project_setting_original_revision,
                    "currentRevision": _project_settings_revision(),
                },
            )
        _restore_project_setting_in_memory(
            setting_key,
            last_project_setting_original_exists,
            last_project_setting_original_value,
        )
        return _complete_project_setting_rollback(plan_id, setting_key)

    if expected_revision == "" or expected_revision != actual_file_revision \
        or expected_file_revision == "" or expected_file_revision != actual_file_revision:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings changed after project setting apply; refusing to overwrite it.",
            409,
            {
                "expectedRevision": last_project_setting_applied_revision,
                "expectedFileRevision": last_project_setting_applied_revision,
                "actualRevision": actual_file_revision,
            },
        )
    if actual_file_revision != last_project_setting_applied_revision \
        or current_bytes != last_project_setting_applied_bytes:
        return _failure(
            "REVISION_CONFLICT",
            "The project settings bytes changed after apply; refusing to overwrite external edits.",
            409,
            {"expectedFileRevision": last_project_setting_applied_revision, "actualFileRevision": actual_file_revision},
        )
    var restore_error := _atomic_replace_project_settings_bytes(
        last_project_setting_original_bytes,
        plan_id + "-rollback",
        last_project_setting_applied_bytes,
        true,
    )
    if not restore_error.is_empty():
        if _project_setting_recovery_error_code(restore_error) == "REVISION_CONFLICT":
            return restore_error
        last_project_setting_pending_recovery = true
        last_project_setting_recovery_phase = "rollback"
        _write_project_setting_recovery_journal()
        return _failure(
            "OPERATION_REJECTED",
            "Godot could not roll back the project setting and recovery is required.",
            409,
            {
                "phase": "rollback",
                "recoveryRequired": true,
                "originalRevision": last_project_setting_original_revision,
                "currentRevision": _project_settings_revision(),
            },
        )
    _restore_project_setting_in_memory(setting_key, last_project_setting_original_exists, last_project_setting_original_value)
    return _complete_project_setting_rollback(plan_id, setting_key)

func _apply_create_node(scene_root: Node, operation: Dictionary) -> Dictionary:
    var parent_path := String(operation.get("parentPath", ""))
    var node_name := String(operation.get("nodeName", ""))
    var node_type := String(operation.get("nodeType", ""))
    if not _is_safe_node_path(parent_path):
        return _failure("VALIDATION_FAILED", "parentPath must be a safe relative NodePath.")
    if not ALLOWED_NODE_TYPES.has(node_type):
        return _failure("UNSAFE_OPERATION", "The requested node type is not allowlisted.")

    var name_regex := RegEx.new()
    name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    if name_regex.search(node_name) == null:
        return _failure("VALIDATION_FAILED", "nodeName contains unsupported characters.")

    var parent: Node = scene_root
    if parent_path != ".":
        parent = scene_root.get_node_or_null(NodePath(parent_path))
    if parent == null:
        return _failure("VALIDATION_FAILED", "The requested parent node does not exist.")
    if parent != scene_root and not scene_root.is_ancestor_of(parent):
        return _failure("UNSAFE_OPERATION", "The requested parent is outside the current scene.")
    if parent.get_node_or_null(NodePath(node_name)) != null:
        return _failure("VALIDATION_FAILED", "A node with that name already exists under the parent.")

    var node_variant: Variant = ClassDB.instantiate(node_type)
    if node_variant == null or not node_variant is Node:
        return _failure("OPERATION_REJECTED", "Godot could not instantiate the requested node type.")
    var new_node: Node = node_variant as Node
    new_node.name = node_name

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Add node")
    undo_redo.add_do_method(parent, "add_child", new_node)
    undo_redo.add_do_method(self, "_set_node_owner", new_node, scene_root)
    undo_redo.add_undo_method(self, "_undo_remove_node", parent, new_node)
    undo_redo.add_do_reference(new_node)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    return {}

func _apply_delete_node(scene_root: Node, operation: Dictionary) -> Dictionary:
    var node_path := String(operation.get("nodePath", ""))
    if not _is_safe_node_path(node_path) or node_path == ".":
        return _failure("UNSAFE_OPERATION", "Only a safe non-root scene node can be deleted.")
    var node := _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The requested scene node does not exist.")
    if node.owner != scene_root:
        return _failure("UNSAFE_OPERATION", "Only nodes owned by the current scene can be deleted.")
    var parent := node.get_parent()
    if parent == null:
        return _failure("UNSAFE_OPERATION", "The requested scene node has no parent in the current scene.")
    var child_index := node.get_index()
    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Delete node")
    undo_redo.add_do_method(parent, "remove_child", node)
    undo_redo.add_undo_method(self, "_restore_deleted_node", parent, node, child_index, scene_root)
    undo_redo.add_undo_reference(node)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    return {}

func _apply_reparent_node(scene_root: Node, operation: Dictionary) -> Dictionary:
    var node_path := String(operation.get("nodePath", ""))
    var new_parent_path := String(operation.get("newParentPath", ""))
    var keep_global_transform: bool = operation.get("keepGlobalTransform", true)
    if not _is_safe_node_path(node_path) or node_path == "." or not _is_safe_node_path(new_parent_path):
        return _failure("UNSAFE_OPERATION", "Only safe non-root scene paths can be reparented.")
    if new_parent_path == node_path or new_parent_path.begins_with(node_path + "/"):
        return _failure("UNSAFE_OPERATION", "A node cannot be reparented beneath itself or one of its descendants.")

    var node := _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The requested scene node does not exist.")
    if node.owner != scene_root:
        return _failure("UNSAFE_OPERATION", "Only nodes owned by the current scene can be reparented.")
    var new_parent := _scene_node(scene_root, new_parent_path)
    if new_parent == null:
        return _failure("VALIDATION_FAILED", "The requested new parent does not exist in the current scene.")
    if new_parent != scene_root and new_parent.owner != scene_root:
        return _failure("UNSAFE_OPERATION", "Only nodes owned by the current scene can be new parents.")
    if node.is_ancestor_of(new_parent):
        return _failure("UNSAFE_OPERATION", "A node cannot be reparented beneath one of its descendants.")

    var old_parent := node.get_parent()
    if old_parent == null:
        return _failure("UNSAFE_OPERATION", "The requested node has no parent in the current scene.")
    if old_parent == new_parent:
        return _failure("OPERATION_REJECTED", "The requested node is already a child of the new parent.")
    if new_parent.get_node_or_null(NodePath(String(node.name))) != null:
        return _failure("VALIDATION_FAILED", "A node with the same name already exists under the new parent.")

    var old_index := node.get_index()
    var new_index := new_parent.get_child_count()
    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Reparent node", 0, scene_root)
    undo_redo.add_do_method(self, "_move_scene_node", node, new_parent, new_index, keep_global_transform, scene_root)
    undo_redo.add_undo_method(self, "_move_scene_node", node, old_parent, old_index, keep_global_transform, scene_root)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    return {}

func _move_scene_node(node: Node, parent: Node, child_index: int, keep_global_transform: bool, scene_root: Node) -> void:
    if not is_instance_valid(node) or not is_instance_valid(parent) or not is_instance_valid(scene_root):
        return
    node.reparent(parent, keep_global_transform)
    parent.move_child(node, mini(child_index, parent.get_child_count() - 1))
    node.owner = scene_root

func _apply_rename_node(scene_root: Node, operation: Dictionary) -> Dictionary:
    var node_path := String(operation.get("nodePath", ""))
    var new_name := String(operation.get("newName", ""))
    if not _is_safe_node_path(node_path) or node_path == ".":
        return _failure("UNSAFE_OPERATION", "Only a safe non-root scene node can be renamed.")
    var node_name_regex := RegEx.new()
    node_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    if node_name_regex.search(new_name) == null:
        return _failure("VALIDATION_FAILED", "newName contains unsupported characters.")
    var node := _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The requested scene node does not exist.")
    if node.owner != scene_root:
        return _failure("UNSAFE_OPERATION", "Only nodes owned by the current scene can be renamed.")
    if String(node.name) == new_name:
        return _failure("OPERATION_REJECTED", "The requested node already has that name.")
    var parent := node.get_parent()
    if parent == null:
        return _failure("UNSAFE_OPERATION", "The requested node has no parent in the current scene.")
    if parent.get_node_or_null(NodePath(new_name)) != null:
        return _failure("VALIDATION_FAILED", "A sibling node already uses the requested name.")

    var previous_name := String(node.name)
    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Rename node", 0, scene_root)
    undo_redo.add_do_property(node, "name", new_name)
    undo_redo.add_undo_property(node, "name", previous_name)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    return {}

func _apply_duplicate_node(scene_root: Node, operation: Dictionary) -> Dictionary:
    var node_path := String(operation.get("nodePath", ""))
    var new_parent_path := String(operation.get("newParentPath", ""))
    var new_name := String(operation.get("newName", ""))
    var keep_global_transform: bool = operation.get("keepGlobalTransform", true)
    if not _is_safe_node_path(node_path) or node_path == "." or not _is_safe_node_path(new_parent_path):
        return _failure("UNSAFE_OPERATION", "Only safe non-root scene paths can be duplicated.")
    if new_parent_path == node_path or new_parent_path.begins_with(node_path + "/"):
        return _failure("UNSAFE_OPERATION", "A node cannot be duplicated beneath itself or one of its descendants.")
    var node_name_regex := RegEx.new()
    node_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    if node_name_regex.search(new_name) == null:
        return _failure("VALIDATION_FAILED", "newName contains unsupported characters.")

    var source := _scene_node(scene_root, node_path)
    if source == null:
        return _failure("VALIDATION_FAILED", "The requested source scene node does not exist.")
    if source.owner != scene_root or not _scene_subtree_owned_by(source, scene_root):
        return _failure("UNSAFE_OPERATION", "Only nodes owned by the current scene can be duplicated.")
    var new_parent := _scene_node(scene_root, new_parent_path)
    if new_parent == null:
        return _failure("VALIDATION_FAILED", "The requested duplicate parent does not exist in the current scene.")
    if new_parent != scene_root and new_parent.owner != scene_root:
        return _failure("UNSAFE_OPERATION", "Only nodes owned by the current scene can be duplicate parents.")
    if new_parent.get_node_or_null(NodePath(new_name)) != null:
        return _failure("VALIDATION_FAILED", "A node with the requested duplicate name already exists under the target parent.")

    var duplicate := source.duplicate()
    if duplicate == null:
        return _failure("OPERATION_REJECTED", "Godot could not duplicate the requested scene node.")
    duplicate.name = new_name
    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Duplicate node", 0, scene_root)
    undo_redo.add_do_method(self, "_add_duplicate_node", new_parent, duplicate, source, keep_global_transform, scene_root)
    undo_redo.add_undo_method(self, "_remove_duplicate_node", new_parent, duplicate)
    undo_redo.add_do_reference(duplicate)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    return {}

func _apply_instantiate_scene(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var parent_path := String(operation.get("parentPath", ""))
    var source_scene_path := String(operation.get("scenePath", ""))
    var node_name := String(operation.get("nodeName", ""))
    if not _is_safe_node_path(parent_path):
        return _failure("VALIDATION_FAILED", "parentPath must be a safe relative NodePath.")
    if not _is_safe_scene_path(source_scene_path):
        return _failure("UNSAFE_OPERATION", "Only project-relative .tscn scenes can be instantiated.")
    if source_scene_path == scene_path:
        return _failure("UNSAFE_OPERATION", "The current scene cannot be instantiated into itself.")
    var instance_name_regex := RegEx.new()
    instance_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    if instance_name_regex.search(node_name) == null:
        return _failure("VALIDATION_FAILED", "nodeName contains unsupported characters.")

    var parent: Node = _scene_node(scene_root, parent_path)
    if parent == null:
        return _failure("VALIDATION_FAILED", "The requested instance parent does not exist.")
    if parent.get_node_or_null(NodePath(node_name)) != null:
        return _failure("VALIDATION_FAILED", "A node with the requested instance name already exists under the target parent.")

    var snapshot_result := _read_resource_snapshot(source_scene_path)
    if snapshot_result.is_empty() or not snapshot_result.get("ok", false):
        return snapshot_result
    var expected_file_revision := String(request_body.get("expectedFileRevision", ""))
    var snapshot: Dictionary = snapshot_result["snapshot"]
    if expected_file_revision == "" or expected_file_revision != String(snapshot["revision"]):
        return _failure(
            "REVISION_CONFLICT",
            "The source scene changed after preview.",
            409,
            {"expectedFileRevision": expected_file_revision, "actualFileRevision": snapshot["revision"]},
        )

    var packed_scene: Variant = ResourceLoader.load(source_scene_path)
    if packed_scene == null or not packed_scene is PackedScene:
        return _failure("OPERATION_REJECTED", "The requested resource is not an instantiable scene.")
    var instance: Variant = (packed_scene as PackedScene).instantiate()
    if instance == null or not instance is Node:
        return _failure("OPERATION_REJECTED", "Godot could not instantiate the requested scene.")
    var instance_node: Node = instance as Node
    instance_node.name = node_name

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Instantiate scene", 0, scene_root)
    undo_redo.add_do_method(self, "_add_instanced_scene", parent, instance_node, scene_root)
    undo_redo.add_undo_method(self, "_remove_instanced_scene", parent, instance_node)
    undo_redo.add_do_reference(instance_node)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.instantiate_scene", "Godot Safe Change: Instantiate scene")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _apply_connect_signal(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var source_path := String(operation.get("sourcePath", ""))
    var signal_name := String(operation.get("signalName", ""))
    var target_path := String(operation.get("targetPath", ""))
    var method_name := String(operation.get("methodName", ""))
    if not _is_safe_node_path(source_path) or not _is_safe_node_path(target_path):
        return _failure("VALIDATION_FAILED", "sourcePath and targetPath must be safe relative NodePaths.")
    var member_name_regex := RegEx.new()
    member_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    if member_name_regex.search(signal_name) == null or member_name_regex.search(method_name) == null:
        return _failure("VALIDATION_FAILED", "signalName and methodName contain unsupported characters.")

    var source: Node = _scene_node(scene_root, source_path)
    var target: Node = _scene_node(scene_root, target_path)
    if source == null or target == null:
        return _failure("VALIDATION_FAILED", "The signal source and target nodes must exist in the current scene.")
    var source_signal_names: Array[String] = []
    for signal_info in source.get_signal_list():
        source_signal_names.append(String(signal_info.get("name", "")))
    if not source_signal_names.has(signal_name):
        return _failure("VALIDATION_FAILED", "The requested signal does not exist on the source node.")
    var target_method_names: Array[String] = []
    for method_info in target.get_method_list():
        target_method_names.append(String(method_info.get("name", "")))
    if not target_method_names.has(method_name):
        return _failure("VALIDATION_FAILED", "The requested target method does not exist on the target node.")
    var callable := Callable(target, method_name)
    if source.is_connected(signal_name, callable):
        return _failure("OPERATION_REJECTED", "The requested signal connection already exists.")

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Connect signal", 0, scene_root)
    undo_redo.add_do_method(self, "_connect_scene_signal", source, signal_name, target, method_name)
    undo_redo.add_undo_method(self, "_disconnect_scene_signal", source, signal_name, target, method_name)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.connect_signal", "Godot Safe Change: Connect signal")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _apply_disconnect_signal(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var source_path := String(operation.get("sourcePath", ""))
    var signal_name := String(operation.get("signalName", ""))
    var target_path := String(operation.get("targetPath", ""))
    var method_name := String(operation.get("methodName", ""))
    if not _is_safe_node_path(source_path) or not _is_safe_node_path(target_path):
        return _failure("VALIDATION_FAILED", "sourcePath and targetPath must be safe relative NodePaths.")
    var member_name_regex := RegEx.new()
    member_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]*$")
    if member_name_regex.search(signal_name) == null or member_name_regex.search(method_name) == null:
        return _failure("VALIDATION_FAILED", "signalName and methodName contain unsupported characters.")

    var source: Node = _scene_node(scene_root, source_path)
    var target: Node = _scene_node(scene_root, target_path)
    if source == null or target == null:
        return _failure("VALIDATION_FAILED", "The signal source and target nodes must exist in the current scene.")
    var source_signal_names: Array[String] = []
    for signal_info in source.get_signal_list():
        source_signal_names.append(String(signal_info.get("name", "")))
    if not source_signal_names.has(signal_name):
        return _failure("VALIDATION_FAILED", "The requested signal does not exist on the source node.")
    var target_method_names: Array[String] = []
    for method_info in target.get_method_list():
        target_method_names.append(String(method_info.get("name", "")))
    if not target_method_names.has(method_name):
        return _failure("VALIDATION_FAILED", "The requested target method does not exist on the target node.")
    var callable := Callable(target, method_name)
    if not source.is_connected(signal_name, callable):
        return _failure("OPERATION_REJECTED", "The requested signal connection does not exist.")

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Disconnect signal", 0, scene_root)
    undo_redo.add_do_method(self, "_disconnect_scene_signal", source, signal_name, target, method_name)
    undo_redo.add_undo_method(self, "_connect_scene_signal", source, signal_name, target, method_name)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.disconnect_signal", "Godot Safe Change: Disconnect signal")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _connect_scene_signal(source: Node, signal_name: String, target: Node, method_name: String) -> void:
    if not is_instance_valid(source) or not is_instance_valid(target):
        return
    var callable := Callable(target, method_name)
    if not source.is_connected(signal_name, callable):
        source.connect(signal_name, callable)

func _disconnect_scene_signal(source: Node, signal_name: String, target: Node, method_name: String) -> void:
    if not is_instance_valid(source) or not is_instance_valid(target):
        return
    var callable := Callable(target, method_name)
    if source.is_connected(signal_name, callable):
        source.disconnect(signal_name, callable)

func _apply_add_group(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var node_path := String(operation.get("nodePath", ""))
    var group_name := String(operation.get("group", ""))
    if not _is_safe_node_path(node_path):
        return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
    var group_name_regex := RegEx.new()
    group_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]{0,63}$")
    if group_name_regex.search(group_name) == null:
        return _failure("VALIDATION_FAILED", "group contains unsupported characters.")

    var node: Node = _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The target node must exist in the current scene.")
    if node.is_in_group(group_name):
        return _failure("OPERATION_REJECTED", "The node already belongs to the requested group.")

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Add group", 0, scene_root)
    undo_redo.add_do_method(self, "_add_scene_group", node, group_name)
    undo_redo.add_undo_method(self, "_remove_scene_group", node, group_name)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.add_group", "Godot Safe Change: Add group")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _apply_remove_group(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var node_path := String(operation.get("nodePath", ""))
    var group_name := String(operation.get("group", ""))
    if not _is_safe_node_path(node_path):
        return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
    var group_name_regex := RegEx.new()
    group_name_regex.compile("^[A-Za-z_][A-Za-z0-9_]{0,63}$")
    if group_name_regex.search(group_name) == null:
        return _failure("VALIDATION_FAILED", "group contains unsupported characters.")

    var node: Node = _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The target node must exist in the current scene.")
    if not node.is_in_group(group_name):
        return _failure("OPERATION_REJECTED", "The node does not belong to the requested group.")

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Remove group", 0, scene_root)
    undo_redo.add_do_method(self, "_remove_scene_group", node, group_name)
    undo_redo.add_undo_method(self, "_add_scene_group", node, group_name)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.remove_group", "Godot Safe Change: Remove group")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _add_scene_group(node: Node, group_name: String) -> void:
    if is_instance_valid(node) and not node.is_in_group(group_name):
        node.add_to_group(group_name)

func _remove_scene_group(node: Node, group_name: String) -> void:
    if is_instance_valid(node) and node.is_in_group(group_name):
        node.remove_from_group(group_name)

func _apply_reorder_node(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var node_path := String(operation.get("nodePath", ""))
    var index_value: Variant = operation.get("index")
    if not _is_safe_node_path(node_path):
        return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
    if node_path == ".":
        return _failure("UNSAFE_OPERATION", "The scene root cannot be reordered.")
    if not _is_valid_integer(index_value, 0.0, 10000.0) or int(index_value) != float(index_value):
        return _failure("VALIDATION_FAILED", "index must be a non-negative integer.")

    var node: Node = _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The target node must exist in the current scene.")
    var parent := node.get_parent()
    if parent == null:
        return _failure("UNSAFE_OPERATION", "The scene root cannot be reordered.")
    var to_index := int(index_value)
    if to_index >= parent.get_child_count():
        return _failure("VALIDATION_FAILED", "The requested index is outside the parent's child range.")
    var from_index := node.get_index()
    if to_index == from_index:
        return _failure("OPERATION_REJECTED", "The node already occupies the requested index.")

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Reorder node", 0, scene_root)
    undo_redo.add_do_method(self, "_reorder_scene_node", node, to_index)
    undo_redo.add_undo_method(self, "_reorder_scene_node", node, from_index)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.reorder_node", "Godot Safe Change: Reorder node")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _reorder_scene_node(node: Node, target_index: int) -> void:
    if not is_instance_valid(node):
        return
    var parent := node.get_parent()
    if parent == null:
        return
    var clamped := mini(target_index, parent.get_child_count() - 1)
    if clamped >= 0:
        parent.move_child(node, clamped)

func _apply_set_unique_name(request_body: Dictionary, scene_root: Node, scene_path: String) -> Dictionary:
    var operation: Dictionary = request_body["operations"][0]
    var node_path := String(operation.get("nodePath", ""))
    var enabled_value: Variant = operation.get("enabled")
    if not _is_safe_node_path(node_path):
        return _failure("VALIDATION_FAILED", "nodePath must be a safe relative NodePath.")
    if node_path == ".":
        return _failure("UNSAFE_OPERATION", "The scene root cannot expose a unique name.")
    if typeof(enabled_value) != TYPE_BOOL:
        return _failure("VALIDATION_FAILED", "enabled must be a boolean.")

    var node: Node = _scene_node(scene_root, node_path)
    if node == null:
        return _failure("VALIDATION_FAILED", "The target node must exist in the current scene.")
    var enabled := bool(enabled_value)
    var current := node.unique_name_in_owner
    if enabled == current:
        return _failure("OPERATION_REJECTED", "The node already " + ("has" if enabled else "does not have") + " the unique name flag.")
    if enabled and not _unique_name_is_free(scene_root, node):
        return _failure(
            "OPERATION_REJECTED",
            "Another node already uses the unique name %" + String(node.name) + ".",
            409,
            {"name": String(node.name)},
        )

    var undo_redo := get_undo_redo()
    undo_redo.create_action("Godot Safe Change: Set unique name", 0, scene_root)
    undo_redo.add_do_property(node, "unique_name_in_owner", enabled)
    undo_redo.add_undo_property(node, "unique_name_in_owner", current)
    undo_redo.commit_action()
    EditorInterface.mark_scene_as_unsaved()
    last_applied_plan_id = String(request_body.get("planId", ""))
    last_applied_revision = _current_revision(scene_root, scene_path)
    _clear_file_action_state()
    _record_scene_action(scene_root, scene_path, "scene.set_unique_name", "Godot Safe Change: Set unique name")
    return _success("report", {
        "schemaVersion": "0.2",
        "planId": last_applied_plan_id,
        "status": "applied",
        "revision": last_applied_revision,
        "operationCount": 1,
        "undoLabel": last_applied_undo_label,
    })

func _unique_name_is_free(scene_root: Node, node: Node) -> bool:
    var claimed_name := String(node.name)
    if scene_root != node and scene_root.unique_name_in_owner and String(scene_root.name) == claimed_name:
        return false
    for other in scene_root.find_children("*", "", true, false):
        if other is Node and other != node:
            var other_node := other as Node
            if other_node.unique_name_in_owner and String(other_node.name) == claimed_name:
                return false
    return true

func _scene_subtree_owned_by(node: Node, scene_root: Node) -> bool:
    if node != scene_root and node.owner != null and node.owner != scene_root:
        return false
    for child in node.get_children():
        if not _scene_subtree_owned_by(child, scene_root):
            return false
    return true

func _add_duplicate_node(parent: Node, duplicate: Node, source: Node, keep_global_transform: bool, scene_root: Node) -> void:
    if not is_instance_valid(parent) or not is_instance_valid(duplicate) or not is_instance_valid(source) or not is_instance_valid(scene_root):
        return
    if duplicate.get_parent() != null:
        return
    parent.add_child(duplicate)
    _set_owner_recursive(duplicate, scene_root)
    if keep_global_transform and source is CanvasItem and duplicate is CanvasItem:
        duplicate.global_transform = source.global_transform

func _remove_duplicate_node(parent: Node, duplicate: Node) -> void:
    if not is_instance_valid(parent) or not is_instance_valid(duplicate):
        return
    if duplicate.get_parent() == parent:
        parent.remove_child(duplicate)

func _add_instanced_scene(parent: Node, instance: Node, scene_root: Node) -> void:
    if not is_instance_valid(parent) or not is_instance_valid(instance) or not is_instance_valid(scene_root):
        return
    if instance.get_parent() != null:
        return
    parent.add_child(instance)
    instance.owner = scene_root

func _remove_instanced_scene(parent: Node, instance: Node) -> void:
    if not is_instance_valid(parent) or not is_instance_valid(instance):
        return
    if instance.get_parent() == parent:
        parent.remove_child(instance)

func _set_owner_recursive(node: Node, scene_root: Node) -> void:
    if not is_instance_valid(node) or not is_instance_valid(scene_root):
        return
    node.owner = scene_root
    for child in node.get_children():
        _set_owner_recursive(child, scene_root)

func _restore_deleted_node(parent: Node, node: Node, child_index: int, scene_root: Node) -> void:
    if not is_instance_valid(parent) or not is_instance_valid(node) or not is_instance_valid(scene_root):
        return
    if node.get_parent() != null:
        return
    parent.add_child(node)
    parent.move_child(node, mini(child_index, parent.get_child_count() - 1))
    node.owner = scene_root

func _set_node_owner(node: Node, scene_root: Node) -> void:
    if not is_instance_valid(node) or not is_instance_valid(scene_root):
        return
    node.owner = scene_root

func _undo_remove_node(parent: Node, node: Node) -> void:
    if not is_instance_valid(parent) or not is_instance_valid(node):
        return
    if node.get_parent() == parent:
        parent.remove_child(node)

func _run_current_scene() -> Dictionary:
    if not test_id.is_empty():
        return _failure("PROJECT_BUSY", "A playtest is active.", 409)
    var scene_root := EditorInterface.get_edited_scene_root()
    if scene_root == null or String(scene_root.scene_file_path) == "":
        return _failure("VALIDATION_FAILED", "A saved current scene is required before running.")
    if EditorInterface.is_playing_scene():
        return _success("diagnostics", _run_diagnostics_snapshot())

    diagnostics = {
        "output": ["current scene requested: " + String(scene_root.scene_file_path)],
        "warnings": [],
        "errors": [],
    }
    run_id = "run-" + str(Time.get_ticks_msec())
    run_scene_path = String(scene_root.scene_file_path)
    run_started_at = Time.get_ticks_msec()
    run_status = "starting"
    EditorInterface.play_current_scene()
    return _success("diagnostics", _run_diagnostics_snapshot())

func _run_scene(_scene: String, args: PackedStringArray) -> PackedStringArray:
    var adjusted_args := args.duplicate()
    if not adjusted_args.has("--headless"):
        adjusted_args.append("--headless")
    if not adjusted_args.has("--audio-driver"):
        adjusted_args.append("--audio-driver")
        adjusted_args.append("Dummy")
    return adjusted_args

func _run_specific_scene(body: Variant) -> Dictionary:
    if not test_id.is_empty():
        return _failure("PROJECT_BUSY", "A playtest is active.", 409)
    var scene_path := String(body.get("scenePath", ""))
    if not _is_safe_scene_path(scene_path):
        return _failure("VALIDATION_FAILED", "Only a res:// .tscn scene path without traversal is allowed.")
    if EditorInterface.is_playing_scene():
        return _failure("RUN_FAILED", "A scene is already playing; stop it before starting another run.")
    if not ResourceLoader.exists(scene_path):
        return _failure("VALIDATION_FAILED", "The scene path does not exist in the project.", 404)
    diagnostics = {
        "output": ["custom scene requested: " + scene_path],
        "warnings": [],
        "errors": [],
    }
    run_id = "run-" + str(Time.get_ticks_msec())
    run_scene_path = scene_path
    run_started_at = Time.get_ticks_msec()
    run_status = "starting"
    EditorInterface.play_custom_scene(scene_path)
    return _success("diagnostics", _run_diagnostics_snapshot())

func _is_safe_scene_path(scene_path: String) -> bool:
    return _is_safe_project_path(scene_path) and scene_path.ends_with(".tscn")

func _run_status_response(body: Variant) -> Dictionary:
    var requested_run_id := String(body.get("runId", ""))
    if requested_run_id != "" and requested_run_id != run_id:
        return _failure("RUN_FAILED", "The requested run ID is not active.", 404)
    return _success("diagnostics", _run_diagnostics_snapshot())

func _update_run_state() -> void:
    if run_status == "starting" and EditorInterface.is_playing_scene():
        run_status = "running"
        diagnostics["output"].append("scene started")
    elif run_status == "running" and not EditorInterface.is_playing_scene():
        run_status = "stopped"
        diagnostics["output"].append("scene stopped")
    elif run_status == "starting" and Time.get_ticks_msec() - run_started_at > 30000:
        run_status = "failed"
        diagnostics["errors"].append({"message": "The current scene did not start within 30 seconds."})

func _run_diagnostics_snapshot() -> Dictionary:
    return {
        "schemaVersion": "0.2",
        "runId": run_id,
        "status": run_status,
        "scenePath": run_scene_path if run_scene_path != "" else null,
        "output": diagnostics["output"].duplicate(),
        "warnings": diagnostics["warnings"].duplicate(true),
        "errors": diagnostics["errors"].duplicate(true),
    }

func _current_revision(scene_root: Node, scene_path: String) -> String:
    if scene_root == null:
        return ""
    return str((scene_path + "|" + _scene_fingerprint(scene_root)).hash())

func _scene_fingerprint(node: Node) -> String:
    return _scene_fingerprint_at(node, ".")

func _scene_fingerprint_at(node: Node, node_path: String) -> String:
    var script_resource: Variant = node.get_script()
    var script_path := String(script_resource.resource_path) if script_resource is Script else ""
    var fingerprint := node_path + ":" + String(node.name) + ":" + String(node.get_class()) + ":script=" + script_path
    var properties := _safe_node_properties(node)
    # A VBox sorts its children on a later frame. Hash the layout inputs so
    # the computed width of a short label does not invalidate an undo.
    if node is Control and node.get_parent() is VBoxContainer:
        properties.erase("size")
        properties["layout"] = [node.custom_minimum_size, node.size_flags_horizontal, node.size_flags_vertical, node.size_flags_stretch_ratio]
    fingerprint += ":properties=" + JSON.stringify(properties)
    for child in node.get_children():
        fingerprint += "[" + _scene_fingerprint_at(child, node_path + "/" + String(child.name) if node_path != "." else String(child.name)) + "]"
    return fingerprint

func _success(key: String, value: Variant) -> Dictionary:
    var body := {"ok": true}
    body[key] = value
    return {"status": 200, "body": body}

func _failure(code: String, message: String, status: int = 400, details: Variant = {}) -> Dictionary:
    return {
        "status": status,
        "body": {
            "ok": false,
            "error": {
                "code": code,
                "message": message,
                "details": details,
            },
        },
    }

func _has_playtest() -> bool:
    return String(ProjectSettings.get_setting("autoload/SafePlaytest", "")).trim_prefix("*") == "res://addons/godot-safe-change-bridge/playtest_runtime.gd"

func _playtest(body: Dictionary) -> Dictionary:
    if body.has("steps"):
        var steps: Variant = body.steps
        if not steps is Array or steps.is_empty() or steps.size() > 20:
            return _failure("VALIDATION_FAILED", "Expected 1-20 steps.")
        if not _has_playtest():
            return _failure("OPERATION_REJECTED", "Install the optional SafePlaytest debug autoload first.")
        if not test_id.is_empty():
            return _failure("PROJECT_BUSY", "Finish the active playtest first.")
        var started := _run_specific_scene(body)
        if not started.body.ok:
            return started
        replay_stop.show()
        replay_stop.disabled = false
        replay_status = "Playtest · starting"
        test_id = run_id
        test_session = -1
        test_steps = steps
        test_report = {}
        return _success("report", {"runId":test_id})
    if test_id.is_empty() or test_id != body.get("runId") or run_id != test_id:
        return _failure("RUN_FAILED", "Unknown playtest run.")
    if body.get("stop") == true or not test_report.is_empty() or run_status in ["stopped", "failed"]:
        return _finish_test()
    return _success("report", {"runId":test_id, "pending":true})

func _finish_test() -> Dictionary:
    var data := test_report.duplicate(true)
    if data.is_empty():
        data = {"passed":false, "error":"No report from debug autoload before timeout or scene exit."}
    data["runId"] = test_id
    data["diagnostics"] = _run_diagnostics_snapshot()
    if not diagnostics.errors.is_empty():
        data["passed"] = false
    if run_id == test_id and EditorInterface.is_playing_scene():
        EditorInterface.stop_playing_scene()
    replay_stop.hide()
    replay_status = "Playtest · %s · %d/%d steps reported" % ["PASS" if data.get("passed") == true else "FAIL", data.get("steps", []).size() if data.get("steps") is Array else 0, test_steps.size()]
    test_id = ""
    test_session = -1
    test_steps = []
    test_report = {}
    return _success("report", data)
