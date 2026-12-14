# Optional debug-only autoload. Never installed by enabling the editor plugin.
extends Node

const PREFIX := "safe_playtest"
var busy := false

func _ready() -> void:
    if OS.is_debug_build() and EngineDebugger.is_active():
        EngineDebugger.register_message_capture(PREFIX, _capture)
        EngineDebugger.send_message(PREFIX + ":ready", [])

func _exit_tree() -> void:
    if EngineDebugger.is_active() and EngineDebugger.has_capture(PREFIX):
        EngineDebugger.unregister_message_capture(PREFIX)

func _capture(message: String, data: Array) -> bool:
    if message != "run" or busy or data.size() != 2 or not data[0] is String or not data[1] is Array:
        return false
    if data[1].is_empty() or data[1].size() > 20:
        return false
    busy = true
    _run.call_deferred(data[0], data[1])
    return true

func _run(id: String, steps: Array) -> void:
    var results := []
    var passed := true
    var start := Time.get_ticks_msec()
    for step in steps:
        var result := {"passed": false, "error": "Invalid step or time limit exceeded"}
        if step is Dictionary and Time.get_ticks_msec() - start < 15000:
            EngineDebugger.send_message(PREFIX + ":progress", [id, results.size()])
            result = await _step(step)
        results.append(result)
        if not result.passed:
            passed = false
            break
    busy = false
    EngineDebugger.send_message(PREFIX + ":report", [id, {"passed": passed, "steps": results, "durationMs": Time.get_ticks_msec() - start}])

func _step(step: Dictionary) -> Dictionary:
    var action := String(step.get("action", ""))
    var path := String(step.get("path", "."))
    var safe := RegEx.new()
    safe.compile("^(?:\\.|[A-Za-z_][A-Za-z0-9_]*(?:/[A-Za-z_][A-Za-z0-9_]*)*)$")
    if path.length() > 256 or safe.search(path) == null:
        return {"passed": false, "error": "Invalid relative path"}
    var timeout := clampi(int(step.get("timeoutMs", 1500)), 0, 5000)
    var until := Time.get_ticks_msec() + timeout
    while true:
        await get_tree().process_frame
        var scene := get_tree().current_scene
        var node: Node = scene.get_node_or_null(NodePath(path)) if scene != null else null
        var ok := false
        match action:
            "layout":
                var w := int(step.get("width", 0))
                var h := int(step.get("height", 0))
                var paths: Variant = step.get("paths")
                if scene == null or w < 240 or h < 240 or w > 3840 or h > 3840 or w*h > 8294400 or not paths is Array or paths.is_empty() or paths.size() > 32:
                    return {"passed":false, "error":"Invalid viewport or controls"}
                for item in paths:
                    if not item is String or safe.search(item) == null:
                        return {"passed":false, "error":"Invalid layout path"}
                get_window().content_scale_mode = Window.CONTENT_SCALE_MODE_VIEWPORT
                get_window().content_scale_aspect = Window.CONTENT_SCALE_ASPECT_KEEP
                get_window().content_scale_factor = 1.0
                get_window().content_scale_size = Vector2i(w, h)
                for frame in 4:
                    await get_tree().process_frame
                if not is_instance_valid(scene) or get_viewport().get_visible_rect().size != Vector2(w, h):
                    return {"passed":false, "error":"Requested logical viewport unavailable."}
                var report := preload("res://addons/godot-safe-change-bridge/visual.gd").layout(scene, paths, get_viewport().get_visible_rect().size)
                report.action = action
                report.window = [get_window().size.x, get_window().size.y]
                return report
            "profile":
                var count := clampi(int(step.get("frames", 30)), 3, 120)
                var times: Array[float] = []
                var start_memory := OS.get_static_memory_usage()
                var start_nodes := get_tree().get_node_count()
                var last := Time.get_ticks_usec()
                for frame in count:
                    await get_tree().process_frame
                    var now := Time.get_ticks_usec()
                    times.append((now - last) / 1000.0)
                    last = now
                times.sort()
                var mean: float = times.reduce(func(a, b): return a + b, 0.0) / count
                var p95 := times[ceili(count * 0.95) - 1]
                var limit := float(step.get("maxP95Ms", 0))
                return {"passed":limit <= 0 or p95 <= limit, "action":action, "frames":count,
                    "meanMs":mean, "p95Ms":p95, "fps":1000.0 / maxf(mean, 0.001),
                    "nodes":get_tree().get_node_count(), "nodeDelta":get_tree().get_node_count()-start_nodes,
                    "orphans":Performance.get_monitor(Performance.OBJECT_ORPHAN_NODE_COUNT),
                    "drawCalls":Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME),
                    "memoryBytes":OS.get_static_memory_usage(), "memoryDelta":OS.get_static_memory_usage()-start_memory}
            "wait_scene":
                ok = scene != null and scene.scene_file_path == step.get("scene")
            "assert_node", "wait_node":
                ok = node != null
            "assert_text":
                ok = (node is Label or node is Button) and node.text == step.get("text")
                if not ok:
                    return {"passed":false, "action":action, "path":path, "actual":node.text.left(500) if node is Label or node is Button else null}
            "input":
                var input_name := String(step.get("name", ""))
                if InputMap.has_action(input_name):
                    var event := InputEventAction.new()
                    event.action = input_name
                    event.pressed = true
                    Input.parse_input_event(event)
                    await get_tree().process_frame
                    var release := InputEventAction.new()
                    release.action = input_name
                    Input.parse_input_event(release)
                    ok = true
            "click":
                if node is Button and not node.disabled and node.is_visible_in_tree():
                    var bounds: Rect2 = node.get_global_transform_with_canvas() * Rect2(Vector2.ZERO, node.size)
                    var visible_area := bounds.intersection(get_viewport().get_visible_rect())
                    if not visible_area.has_area():
                        return {"action": action, "passed":false, "error":"Button outside viewport"}
                    var center := visible_area.get_center()
                    get_viewport().notify_mouse_entered()
                    var motion := InputEventMouseMotion.new()
                    motion.position = center
                    motion.global_position = center
                    get_viewport().push_input(motion, true)
                    if get_viewport().gui_get_hovered_control() != node:
                        return {"action": action, "passed": false, "error":"Button obscured or not receiving pointer events"}
                    var observed := {"pressed": false}
                    var on_press := func(): observed.pressed = true
                    node.pressed.connect(on_press)
                    for pressed in [true, false]:
                        var event := InputEventMouseButton.new()
                        event.position = center
                        event.global_position = center
                        event.button_index = MOUSE_BUTTON_LEFT
                        event.button_mask = MOUSE_BUTTON_MASK_LEFT if pressed else 0
                        event.pressed = pressed
                        get_viewport().push_input(event, true)
                    if is_instance_valid(node):
                        node.pressed.disconnect(on_press)
                    ok = observed.pressed
            "capture":
                if DisplayServer.get_name() != "headless":
                    await RenderingServer.frame_post_draw
                    var image := get_viewport().get_texture().get_image()
                    if image != null and not image.is_empty():
                        if step.has("path"):
                            if not node is Control or not node.is_visible_in_tree():
                                return {"passed": false, "error": "Expected a visible Control"}
                            var rect := Rect2i(node.get_global_transform_with_canvas() * Rect2(Vector2.ZERO, node.size)).intersection(Rect2i(Vector2i.ZERO, image.get_size()))
                            if not rect.has_area():
                                return {"passed": false, "error": "Control outside viewport"}
                            image = image.get_region(rect)
                        return {"action":action, "passed":true, "image":preload("res://addons/godot-safe-change-bridge/visual.gd").encode(image)}
        if ok or action not in ["wait_node", "wait_scene"] or Time.get_ticks_msec() >= until:
            return {"action":action,"passed":ok, "path":path, "scene":scene.scene_file_path if is_instance_valid(scene) else ""}
    return {"passed":false}
