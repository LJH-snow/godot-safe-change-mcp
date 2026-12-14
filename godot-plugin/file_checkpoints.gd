@tool
extends RefCounted

# Each digest names one immutable set of saved project files. No restore route accepts file content.
const DIRECTORY := "res://.godot/safe-change-checkpoints"
const LIMIT := 524288

static func valid_id(id: String) -> bool:
    if id.length() != 64:
        return false
    for character in id:
        if not "0123456789abcdef".contains(character):
            return false
    return true

static func valid_path(path: String) -> bool:
    if path.length() > 256 or not path.begins_with("res://") or path.get_extension() not in ["gd", "tscn", "tres"]:
        return false
    var base := "res://"
    for segment in path.substr(6).split("/"):
        if not segment.is_valid_filename() or segment.begins_with("."):
            return false
        var dir := DirAccess.open(base)
        if dir == null or dir.is_link(segment):
            return false
        base = base.path_join(segment)
    return true

static func read_text(path: String, limit: int = LIMIT) -> Variant:
    var file := FileAccess.open(path, FileAccess.READ)
    if file == null or file.get_length() > limit:
        return null
    var length := file.get_length()
    var bytes := file.get_buffer(length)
    if bytes.size() != length:
        return null
    var text := bytes.get_string_from_utf8()
    if text.to_utf8_buffer() != bytes:
        return null
    return text

static func read_set(paths: Array) -> Dictionary:
    if paths.is_empty() or paths.size() > 10:
        return {}
    var names := {}
    var snapshot := {}
    var total := 0
    for path in paths:
        if not path is String or not valid_path(path) or names.has(path.to_lower()):
            return {}
        var text: Variant = read_text(path)
        if not text is String:
            return {}
        total += text.to_utf8_buffer().size()
        if total > LIMIT:
            return {}
        names[path.to_lower()] = true
        snapshot[path] = text
    return snapshot

static func digest(files: Dictionary) -> String:
    return JSON.stringify(files).sha256_text()

static func save(files: Dictionary) -> String:
    if files.is_empty() or DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(DIRECTORY)) != OK:
        return ""
    var id := digest(files)
    var dest := DIRECTORY.path_join(id + ".json")
    if not FileAccess.file_exists(dest):
        var temporary := dest + Crypto.new().generate_random_bytes(10).hex_encode() + ".tmp"
        var file := FileAccess.open(temporary, FileAccess.WRITE)
        if file == null:
            return ""
        file.store_string(JSON.stringify(files))
        file.close()
        if FileAccess.get_sha256(temporary) != id or DirAccess.rename_absolute(temporary, dest) != OK:
            DirAccess.remove_absolute(temporary)
            return ""
    return id if FileAccess.get_sha256(dest) == id else ""

static func load_set(id: String) -> Dictionary:
    if not valid_id(id):
        return {}
    var raw: Variant = read_text(DIRECTORY.path_join(id + ".json"), LIMIT * 7)
    if not raw is String or raw.sha256_text() != id:
        return {}
    var files: Variant = JSON.parse_string(raw)
    if not files is Dictionary or files.size() > 10 or digest(files) != id:
        return {}
    var total := 0
    for path in files:
        if not valid_path(path) or not files[path] is String:
            return {}
        total += files[path].to_utf8_buffer().size()
        if total > LIMIT:
            return {}
    return files

static func compare(id: String) -> Dictionary:
    var saved := load_set(id)
    var current := read_set(saved.keys())
    if current.is_empty():
        return {}
    var changes := []
    for path in saved:
        if saved[path] != current[path]:
            changes.append({"path":path, "before":current[path], "after":saved[path]})
    return {"id": id, "revision":digest(current), "changes":changes, "paths":saved.keys()}

static func replace(path: String, before: String, after: String) -> bool:
    var temporary := path + ".safe-change-" + Crypto.new().generate_random_bytes(10).hex_encode() + ".tmp"
    var file := FileAccess.open(temporary, FileAccess.WRITE)
    if file == null:
        return false
    file.store_string(after)
    file.close()
    if read_text(temporary) != after or not valid_path(path) or read_text(path) != before or DirAccess.rename_absolute(temporary, path) != OK:
        DirAccess.remove_absolute(temporary)
        return false
    return true

static func restore(id: String, expected: String) -> Dictionary:
    var target := load_set(id)
    var current := read_set(target.keys())
    if current.is_empty() or digest(current) != expected:
        return {"error":"REVISION_CONFLICT"}
    if save(current) != expected:
        return {"error":"OPERATION_REJECTED"}
    var written := []
    var complete := true
    var failed_path := ""
    for path in target:
        if target[path] == current[path]:
            continue
        if not replace(path, current[path], target[path]):
            failed_path = path
            complete = false
            break
        written.push_back(path)
    if complete and digest(read_set(target.keys())) == id:
        return {"revision":id}
    var remaining := []
    written.reverse()
    for path in written:
        if not replace(path, target[path], current[path]) or read_text(path) != current[path]:
            remaining.append(path)
    var code := "REVISION_CONFLICT"
    if not remaining.is_empty():
        code = "ROLLBACK_FAILED"
    elif not failed_path.is_empty() and read_text(failed_path) == current[failed_path]:
        code = "OPERATION_REJECTED"
    return {"error":code, "failedPath":failed_path, "remaining":remaining, "backupId":expected}
