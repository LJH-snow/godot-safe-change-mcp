extends Control

# Draw the whole game procedurally so a clean checkout needs no imported assets.
var playing := false
var elapsed := 0.0
var pilot := 0.0
var progress := 0
const MINT := Color("70ffda")
const GOLD := Color("ffd878")
const ROUTE := [1.9, 4.6, 0.6]

func _ready() -> void:
    var style := StyleBoxFlat.new()
    style.bg_color = MINT
    style.set_corner_radius_all(9)
    for state in ["normal", "hover", "pressed"]:
        $Launch.add_theme_stylebox_override(state, style)
    $Launch.add_theme_color_override("font_color", Color("081633"))
    $Launch.add_theme_color_override("font_hover_color", Color("081633"))
    $Launch.add_theme_color_override("font_pressed_color", Color("081633"))

func _launch() -> void:
    playing = true
    pilot = 0.0
    progress = 0
    $Launch.hide()
    $Mission.text = "IN ORBIT"
    queue_redraw()

func _process(delta: float) -> void:
    elapsed += delta
    if playing:
        pilot += delta * 2.1
    queue_redraw()

func _unhandled_input(event: InputEvent) -> void:
    if not playing or not (event.is_action_pressed("ui_accept") or (event is InputEventMouseButton and event.pressed)):
        return
    if absf(angle_difference(pilot, ROUTE[progress])) < 0.32:
        progress += 1
        if progress == ROUTE.size():
            playing = false
            $Mission.text = "DELIVERY COMPLETE"
            $Launch.text = "Fly again"
            $Launch.show()
    else:
        progress = 0

func _type(text: String, at: Vector2, px: int, color: Color) -> void:
    draw_string(ThemeDB.fallback_font, at, text, HORIZONTAL_ALIGNMENT_LEFT, -1, px, color)

func _draw() -> void:
    draw_rect(Rect2(Vector2.ZERO, size), Color("080f29"))
    var rng := RandomNumberGenerator.new()
    rng.seed = 392
    for i in 175:
        var star := Vector2(rng.randf() * size.x, rng.randf() * size.y)
        draw_circle(star, rng.randf_range(0.4, 1.45), Color(0.7, 0.81, 1, 0.5 + 0.35 * sin(i + elapsed)))
    var c := Vector2(size.x * 0.72, size.y * 0.51)
    var radius := minf(size.x * 0.205, size.y * 0.36)
    for i in range(60, 0, -1):
        draw_circle(c, radius * (0.7 + i * 0.016), Color(0.25, 0.32, 1, 0.013))
    for r in [0.85, 1.0, 1.14]:
        draw_arc(c, radius * r, 0, TAU, 144, Color(0.54, 0.73, 1, 0.55 if r == 1.0 else 0.15), 1.4, true)
    var planet := radius * 0.68
    draw_circle(c, planet + 2, Color("adf6ff"), true, -1, true)
    for i in range(96, 0, -1):
        var t := i / 96.0
        draw_circle(c + Vector2(-0.48, -0.57) * planet * (1.0 - t), planet * t, Color("7ff6ff").lerp(Color("4953ed"), t).lerp(Color("221557"), pow(t, 5)), true, -1, true)
    draw_set_transform(c, -0.37)
    for i in range(7):
        var ring := PackedVector2Array()
        for j in range(81):
            var a := lerpf(-0.84, PI + 0.84, j / 80.0)
            ring.append(Vector2(cos(a) * radius * (1.04 + i * 0.026), sin(a) * radius * (0.19 + i * 0.011)))
        draw_polyline(ring, Color("ffb774").lerp(Color("fff1c8"), i / 6.0), 2.0 if i != 4 else 0.6, true)
    draw_set_transform(Vector2.ZERO)
    var target: float = ROUTE[progress] if playing else 4.45
    var beacon := c + Vector2.from_angle(target) * radius
    draw_circle(beacon, 13, Color(GOLD, 0.22))
    draw_circle(beacon, 7, GOLD, true, -1, true)
    var angle := pilot if playing else 2.52 + sin(elapsed) * 0.12
    draw_arc(c, radius, angle - 0.78, angle, 48, MINT, 3.0, true)
    draw_set_transform(c + Vector2.from_angle(angle) * radius, angle + PI / 2.0)
    draw_colored_polygon(PackedVector2Array([Vector2(16,0),Vector2(-12,10),Vector2(-6,0),Vector2(-12,-10)]), Color.WHITE)
    draw_set_transform(Vector2.ZERO)
    _type("Orbit" if not playing else "Relay", Vector2(33, 129), 62, Color.WHITE)
    _type("Courier" if not playing else str(progress) + " / 3", Vector2(33, 190), 62, MINT)
    _type("Deliver three signals" if not playing else "Tap on the gold beacon", Vector2(37, 223), 16, Color("bed2f4"))
    if playing:
        _type("SPACE   /   CLICK", Vector2(37, 275), 15, GOLD)
