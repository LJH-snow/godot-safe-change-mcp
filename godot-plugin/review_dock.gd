@tool
extends VBoxContainer

var plan: Dictionary = {}
var decision := "idle"
var summary := Label.new()
var rows := Tree.new()
var picker := OptionButton.new()
var recent: Array[Dictionary] = []
var decisions := {}
var stale := false
var detail := TextEdit.new()
var approve := Button.new()
var reject := Button.new()
var history := Label.new()
var rollback := Button.new()
var rollback_request := ""
var latest_id := ""
var rejected := {}
var require_approval := CheckBox.new()

func _init() -> void:
    add_theme_constant_override("separation", 7)
    summary.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
    add_child(summary)
    picker.fit_to_longest_item = false
    picker.item_selected.connect(_show_plan)
    picker.hide()
    add_child(picker)
    rows.hide_root = true
    rows.custom_minimum_size.y = 112
    rows.size_flags_vertical = Control.SIZE_EXPAND_FILL
    rows.item_selected.connect(_row_selected)
    add_child(rows)
    detail.editable = false
    detail.add_theme_color_override("font_readonly_color", Color("e0e6f0"))
    detail.wrap_mode = TextEdit.LINE_WRAPPING_BOUNDARY
    detail.custom_minimum_size.y = 90
    detail.size_flags_vertical = Control.SIZE_EXPAND_FILL
    add_child(detail)
    require_approval.text = "Require dock approval"
    add_child(require_approval)
    var buttons := HBoxContainer.new()
    add_child(buttons)
    for button in [reject, approve]:
        buttons.add_child(button)
        button.size_flags_horizontal = Control.SIZE_EXPAND_FILL
    approve.add_theme_color_override("font_color", Color("67d4ac"))
    reject.add_theme_color_override("font_color", Color("ff9586"))
    reject.text = "Reject"
    approve.text = "Approve"
    reject.pressed.connect(_decide.bind("rejected"))
    approve.pressed.connect(_decide.bind("approved"))
    history.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
    add_child(history)
    rollback.text = "Request rollback of latest"
    rollback.pressed.connect(_request_rollback)
    add_child(rollback)
    update_stack([])
    _refresh()

func _request_rollback() -> void:
    rollback_request = latest_id
    rollback.text = "Awaiting sync_editor_review"
    rollback.disabled = true

func update_stack(ids: Array) -> void:
    latest_id = "" if ids.is_empty() else String(ids.back())
    rollback_request = ""
    history.text = "Applied · %d\n%s" % [ids.size(), "\n".join(ids.slice(maxi(0, ids.size() - 3)))]
    rollback.disabled = latest_id.is_empty()
    rollback.text = "Request rollback of latest"

func present(next: Dictionary) -> void:
    if plan == next:
        return
    for i in range(recent.size()):
        if recent[i].planId == next.planId:
            if recent[i] != next:
                return
            picker.select(i)
            _show_plan(i)
            return
    if recent.size() >= 20:
        decisions.erase(recent[0].planId)
        recent.pop_front()
        picker.remove_item(0)
    recent.append(next.duplicate(true))
    picker.add_item(String(next.reason).left(48))
    picker.visible = recent.size() > 1
    picker.select(recent.size() - 1)
    _show_plan(recent.size() - 1)

func _show_plan(selected: int) -> void:
    plan = recent[selected]
    stale = false
    decision = "rejected" if rejected.has(plan.planId) else decisions.get(plan.planId, "pending")
    rows.clear()
    var root := rows.create_item()
    var branches := {".": root}
    for index in range(plan.diff.size()):
        var item: Dictionary = plan.diff[index]
        var op: Dictionary = plan.operations[index]
        var kind := String(op.get("kind", item.kind))
        var target := String(op.get("nodePath", op.get("parentPath", ".")))
        if kind == "scene.create_node":
            target = target.path_join(String(op.get("nodeName", "")))
        var branch := root
        var path := ""
        for part in target.left(256).split("/", false):
            if part == ".":
                continue
            path += "/" + part
            if not branches.has(path):
                var child := rows.create_item(branch)
                child.set_text(0, part)
                child.set_selectable(0, false)
                branches[path] = child
            branch = branches[path]
        var row := rows.create_item(branch)
        row.set_metadata(0, index)
        var label := String(item.summary)
        if kind == "scene.set_property":
            label = "Set " + String(op.get("property", "property"))
        elif kind == "scene.create_node":
            label = "Add " + String(op.get("nodeType", "node"))
        row.set_text(0, "%d  %s" % [index + 1, label])
        row.set_tooltip_text(0, String(item.summary))
        var color := Color("e7ba61")
        if kind in ["scene.create_node", "scene.instantiate_scene", "scene.duplicate_node"]:
            color = Color("67d4ac")
        elif kind == "scene.delete_node":
            color = Color("ff807e")
        row.set_custom_color(0, color)
    _select(0, false)
    _refresh()

func _row_selected() -> void:
    var row := rows.get_selected()
    if row != null and row.get_metadata(0) is int:
        _select(row.get_metadata(0))

func _select(index: int, locate := true) -> void:
    var operation: Dictionary = plan.operations[index]
    var diff: Dictionary = plan.diff[index]
    var lines := PackedStringArray([String(diff.summary)])
    if diff.has("after"):
        var before := JSON.stringify(diff.before) if diff.has("before") else "New node default"
        lines.append("\nBefore    " + before)
        lines.append("After       " + JSON.stringify(diff.after))
    lines.append("\nOperation\n" + JSON.stringify(operation, "  "))
    lines.append("\nFull diff\n" + JSON.stringify(diff, "  "))
    detail.text = "\n".join(lines)
    detail.scroll_vertical = 0
    if not locate:
        return
    var root := EditorInterface.get_edited_scene_root()
    if root == null:
        return
    var target := String(operation.get("nodePath", operation.get("parentPath", "")))
    if target.is_empty() or target.contains("..") or target.begins_with("/") or target.contains(":"):
        return
    var node := root.get_node_or_null(NodePath(target))
    if node != null and (node == root or root.is_ancestor_of(node)):
        EditorInterface.get_selection().clear()
        EditorInterface.get_selection().add_node(node)

func _decide(value: String) -> void:
    if decision != "pending":
        return
    decision = value
    decisions[plan.planId] = value
    if decision == "rejected":
        rejected[plan.planId] = true
    _refresh()

func allows(body: Dictionary) -> bool:
    var id := String(body.get("planId", ""))
    if rejected.has(id):
        return false
    if not require_approval.button_pressed and (id != plan.get("planId") or decision != "approved"):
        return true
    if decision != "approved":
        return false
    for field in ["planId", "expectedRevision", "expectedFileRevision", "expectedFileRevisions", "operations"]:
        if plan.get(field) != body.get(field):
            return false
    return true

func mark_applied(id: String) -> void:
    decisions[id] = "applied"
    if id == plan.get("planId"):
        decision = "applied"
        _refresh()

func update_revision(revision: String) -> void:
    if plan.is_empty() or decision not in ["pending", "approved"]:
        return
    var changed: bool = plan.get("expectedRevision") != revision and plan.operations[0].get("kind") != "project.setting.set"
    if changed != stale:
        stale = changed
        _refresh()

func _refresh() -> void:
    approve.disabled = decision != "pending" or stale
    reject.disabled = decision != "pending"
    summary.add_theme_color_override("font_color", Color("f0bd76") if decision == "pending" else Color("e5ebf2"))
    summary.text = "Waiting for preview" if plan.is_empty() else "%s · %s\n%s" % ["STALE" if stale and decision in ["pending", "approved"] else decision.to_upper(), plan.planId, plan.reason]
