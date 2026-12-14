extends SceneTree

func _initialize() -> void:
    var dock := preload("res://addons/godot-safe-change-bridge/review_dock.gd").new()
    var preview := {
        "planId": "first", "reason": "Review a label", "expectedRevision": "r1",
        "operations": [{"kind":"scene.set_property", "nodePath":"Canvas/Title", "property":"text", "value":"Ready"}],
        "diff": [{"kind":"scene.set_property","summary":"Change text"}]
    }
    dock.require_approval.button_pressed = true
    dock.present(preview)
    assert(not dock.allows(preview))
    dock.update_revision("r2")
    assert(dock.approve.disabled)
    dock.update_revision("r1")
    dock.approve.pressed.emit()
    assert(dock.allows(preview))
    var altered := preview.duplicate(true)
    altered.operations[0].value = "Different"
    assert(not dock.allows(altered))
    altered.planId = "second"
    dock.present(altered)
    dock.reject.pressed.emit()
    dock.require_approval.button_pressed = false
    assert(not dock.allows(altered))
    dock.picker.item_selected.emit(0)
    assert(dock.decision == "approved" and not dock.allows(altered))
    dock.update_stack(["first"])
    dock.rollback.pressed.emit()
    assert(dock.rollback_request == "first")
    dock.free()
    print("Review dock checks passed")
    quit()
