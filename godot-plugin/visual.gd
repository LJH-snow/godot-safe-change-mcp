@tool
extends RefCounted

static func encode(image: Image) -> Dictionary:
    var size := image.get_size()
    var scale := minf(1.0, 640.0 / maxi(size.x, size.y))
    image.convert(Image.FORMAT_RGB8)
    image.resize(maxi(1, roundi(size.x * scale)), maxi(1, roundi(size.y * scale)))
    var png := image.save_png_to_buffer()
    image.resize(32, 32, Image.INTERPOLATE_LANCZOS)
    return {"width": size.x, "height": size.y, "png": Marshalls.raw_to_base64(png), "sample": Marshalls.raw_to_base64(image.get_data())}

static func layout(root: Node, paths: Array, viewport := Vector2.ZERO) -> Dictionary:
    var bounds := Rect2(Vector2.ZERO, Vector2(ProjectSettings.get_setting("display/window/size/viewport_width", 1152), ProjectSettings.get_setting("display/window/size/viewport_height", 648)))
    if viewport != Vector2.ZERO:
        bounds.size = viewport
    var rects := {}
    var issues := []
    for path in paths:
        var node := root.get_node_or_null(NodePath(path))
        if not node is Control or not node.is_visible_in_tree():
            issues.append({"kind":"missing_or_hidden_control", "path":path})
            continue
        var rect: Rect2 = node.get_global_transform() * Rect2(Vector2.ZERO, node.size)
        if not bounds.encloses(rect) or not rect.has_area():
            issues.append({"kind":"outside_or_empty", "path":path})
        if (node is Label or node is Button) and node.get_combined_minimum_size().x > rect.size.x:
            issues.append({"kind":"text_overflow", "path":path})
        for other in rects:
            if node.get_parent() == root.get_node(NodePath(other)).get_parent() and rect.intersects(rects[other]):
                issues.append({"kind":"sibling_overlap", "path":path, "other":other})
        rects[path] = rect
    return {"passed":issues.is_empty(), "issues":issues, "checked":paths.size(), "viewport":[bounds.size.x, bounds.size.y]}
