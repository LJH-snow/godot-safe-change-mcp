@tool
extends EditorDebuggerPlugin
class_name SafeChangeDiagnosticsDebugger

var plugin: Object

func configure(next_plugin: Object) -> void:
    plugin = next_plugin

func _has_capture(capture: String) -> bool:
    return capture in ["godot_safe_change", "safe_playtest"]

func _capture(message: String, data: Array, session_id: int) -> bool:
    if message == "safe_playtest:ready":
        var session := get_session(session_id)
        if session != null and session.is_active() and not plugin.test_steps.is_empty() and plugin.test_session == -1:
            plugin.test_session = session_id
            session.send_message("safe_playtest:run", [plugin.test_id, plugin.test_steps])
        return true
    if message == "safe_playtest:progress":
        if session_id == plugin.test_session and data.size() == 2 and data[0] == plugin.test_id and data[1] is int and data[1] >= 0 and data[1] < plugin.test_steps.size():
            plugin.replay_status = "Playtest · %d/%d" % [data[1] + 1, plugin.test_steps.size()]
        return true
    if message == "safe_playtest:report":
        if session_id == plugin.test_session and data.size() == 2 and data[0] == plugin.test_id and data[1] is Dictionary and plugin.test_report.is_empty():
            plugin.test_report = data[1]
        return true
    if message == "godot_safe_change:diagnostic" or message == "diagnostic":
        if plugin != null:
            plugin.record_debugger_message(data)
        return true
    return false
