"""Parametric 3D-Printed Enclosure & Slide-In Sleeve for Hanshow XM3NA E-Paper Display.

Modeled after endor0420-case in native build123d.
Coordinate System (Assembled Mode, viewing FRONT of e-paper display):
  X: Right (+X) / Left (-X), centered on 80.5 mm white display module
  Y: Up (+Y) / Down (-Y), centered on 37.8 mm white display module
  Z: Front (+Z) / Back (-Z), Z = 0 is the front face of the white display module
"""

from __future__ import annotations

from dataclasses import dataclass

from build123d import (
    Axis,
    Box,
    BuildPart,
    BuildSketch,
    Cylinder,
    Plane,
    Polygon,
    Rectangle,
    Shape,
    chamfer,
    extrude,
    fillet,
    loft,
)
try:
    from cad_studio.sdk import PartResult, param
except ImportError:
    from dataclasses import dataclass, field as _dc_field
    from typing import Any

    @dataclass
    class PartResult:
        name: str
        shape: Any
        color: str = "#808080"

    def param(default, **_kwargs):
        return _dc_field(default=default)


@dataclass
class Params:
    # --- Display & PCB Parameters ---
    disp_w: float = param(80.5, min=50.0, max=150.0, step=0.1, unit="mm", group="Display & PCB", description="Module width (X)")
    disp_h: float = param(37.8, min=25.0, max=100.0, step=0.1, unit="mm", group="Display & PCB", description="Module height (Y)")
    mod_depth: float = param(4.4, min=2.0, max=10.0, step=0.1, unit="mm", group="Display & PCB", description="Display + frame + main board depth")
    vis_w: float = param(60.0, min=30.0, max=120.0, step=0.1, unit="mm", group="Display & PCB", description="Visible display width (X)")
    vis_h: float = param(30.6, min=15.0, max=80.0, step=0.1, unit="mm", group="Display & PCB", description="Visible display height (Y)")

    # --- Battery (3x CR2450) Parameters ---
    bat_w: float = param(73.9, min=40.0, max=120.0, step=0.1, unit="mm", group="Battery", description="Battery pack width (X)")
    bat_h: float = param(24.6, min=15.0, max=40.0, step=0.1, unit="mm", group="Battery", description="Battery pack height / cell diameter (Y)")
    bat_t: float = param(6.1, min=3.0, max=12.0, step=0.1, unit="mm", group="Battery", description="Battery pack thickness (Z)")
    bat_pcb_gap: float = param(1.5, min=0.5, max=4.0, step=0.1, unit="mm", group="Battery", description="Air gap between main board and battery")

    # --- Enclosure Tuning Parameters ---
    wall: float = param(2.0, min=1.4, max=4.0, step=0.1, unit="mm", group="Enclosure", description="Outer wall thickness")
    front_t: float = param(1.0, min=0.6, max=3.0, step=0.1, unit="mm", group="Enclosure", description="Front bezel thickness")
    back_t: float = param(1.4, min=0.8, max=4.0, step=0.1, unit="mm", group="Enclosure", description="Back cover thickness")
    corner_r: float = param(3.0, min=1.0, max=8.0, step=0.5, unit="mm", group="Enclosure", description="Outer corner radius")
    mod_clear: float = param(0.25, min=0.1, max=0.6, step=0.05, unit="mm", group="Enclosure", description="Module XY cavity clearance")
    snap_clear: float = param(0.15, min=0.05, max=0.4, step=0.05, unit="mm", group="Enclosure", description="Snap-fit clearance")
    case_clear: float = param(0.25, min=0.1, max=0.8, step=0.05, unit="mm", group="Enclosure", description="Slide sleeve clearance")
    case_h: float = param(25.0, min=16.0, max=42.0, step=1.0, unit="mm", group="Enclosure", description="Slide sleeve height")

    # --- Assembly ---
    show_case: bool = param(True, group="Assembly", description="Show slide-in case sleeve")
    show_hardware: bool = param(False, group="Assembly", description="Show reference module, PCB & 3x CR2450 pack")
    print_layout: bool = param(False, group="Assembly", description="Lay parts flat on Z=0 for support-free printing")


def _box_corners(x1: float, y1: float, z1: float, x2: float, y2: float, z2: float) -> Shape:
    return Box(x2 - x1, y2 - y1, z2 - z1).translate(((x1 + x2) / 2.0, (y1 + y2) / 2.0, (z1 + z2) / 2.0))


def _rounded_box(x1: float, y1: float, x2: float, y2: float, z1: float, z2: float, r: float) -> Shape:
    b = _box_corners(x1, y1, z1, x2, y2, z2)
    max_r = min(abs(x2 - x1), abs(y2 - y1)) * 0.45
    rad = min(r, max_r)
    if rad > 0.05:
        v_edges = [e for e in b.edges() if abs(e.bounding_box().size.X) < 0.01 and abs(e.bounding_box().size.Y) < 0.01]
        b = fillet(v_edges, radius=rad)
    return b


def _cyl_z(x: float, y: float, z1: float, z2: float, r: float) -> Shape:
    return Cylinder(r, abs(z2 - z1)).translate((x, y, (z1 + z2) / 2.0))


def _safe_top_chamfer(shape: Shape, width: float) -> Shape:
    try:
        top_face = max(
            [f for f in shape.faces() if abs(f.normal_at().Z - 1.0) < 0.01],
            key=lambda f: f.center().Z,
        )
        return chamfer(top_face.edges(), length=width)
    except Exception:
        return shape


def _chamfered_window_cut(x1: float, y1: float, x2: float, y2: float, z_front: float, chamf_size: float) -> list[Shape]:
    cx, cy = (x1 + x2) / 2.0, (y1 + y2) / 2.0
    w, h = x2 - x1, y2 - y1
    straight = _box_corners(x1, y1, -0.3, x2, y2, z_front + 0.2)

    z_mid = z_front - chamf_size - 0.1
    z_out = z_front + 0.2
    with BuildPart() as loft_bp:
        with BuildSketch(Plane.XY.offset(z_mid)):
            Rectangle(w - 0.2, h - 0.2)
        with BuildSketch(Plane.XY.offset(z_out)):
            Rectangle(w + 2.0 * (chamf_size + 0.2), h + 2.0 * (chamf_size + 0.2))
        loft()
    return [straight, loft_bp.part.translate((cx, cy, 0.0))]


def build(p: Params) -> list[PartResult]:
    # 1. Derived dimensions & coordinate constants
    half_w = p.disp_w / 2.0
    half_h = p.disp_h / 2.0

    # Visible display window (border: L=11.2, R=9.3, T=3.6, B=3.6 on nominal 80.5x37.8)
    win_x1 = -half_w + 11.2
    win_x2 = win_x1 + p.vis_w
    win_y2 = half_h - 3.6
    win_y1 = win_y2 - p.vis_h

    # Front LED (3.0 x 3.0 mm, center 4.9 from top, 4.2 from right)
    led_x = half_w - 4.2
    led_y = half_h - 4.9

    # Main board (79.0 x 29.3 mm, from front outer border: T=0.2, B=8.3, L=0.2, R=1.3)
    pcb_x1 = -half_w + 0.2
    pcb_x2 = half_w - 1.3
    pcb_y2 = half_h - 0.2
    pcb_y1 = -half_h + 8.3

    # Battery pack (73.9 x 24.6 x 6.1 mm, from front outer border: T=11.5, L=3.0)
    bat_x1 = -half_w + 3.0
    bat_x2 = bat_x1 + p.bat_w
    bat_y2 = half_h - 11.5
    bat_y1 = bat_y2 - p.bat_h
    bat_cx = (bat_x1 + bat_x2) / 2.0
    bat_cy = (bat_y1 + bat_y2) / 2.0

    cell_r = p.bat_h / 2.0
    cell_pitch = (p.bat_w - p.bat_h) / 2.0
    cell_centers = [
        (bat_cx - cell_pitch, bat_cy),
        (bat_cx, bat_cy),
        (bat_cx + cell_pitch, bat_cy),
    ]

    # Cavity & outer shell
    cav_x1 = -half_w - p.mod_clear
    cav_x2 = half_w + p.mod_clear
    cav_y1 = -half_h - p.mod_clear
    cav_y2 = half_h + p.mod_clear

    wall = p.wall
    out_x1 = cav_x1 - wall
    out_x2 = cav_x2 + wall
    out_y1 = cav_y1 - wall
    out_y2 = cav_y2 + wall
    # Keep inner corner fillet <= 1.0 mm so the top-left PCB corner clears cleanly
    inner_r = min(1.0, max(0.5, p.corner_r - wall))

    # Z stackup
    z_front = p.front_t
    z_mod_back = -p.mod_depth
    z_bat_top = z_mod_back - p.bat_pcb_gap
    bat_z_clear = 0.2
    z_seam = z_bat_top - p.bat_t - bat_z_clear
    z_back = z_seam - p.back_t

    # Snap-fit geometry (tucked inside the Z-zone behind the 4.4 mm module)
    tab_t = 1.2
    tab_top_z = z_mod_back - 0.6
    detent_out = 0.50
    detent_engage = max(0.15, detent_out - p.snap_clear)
    groove_depth = detent_engage + 0.15
    detent_preload = -0.05
    detent_z_high = tab_top_z - detent_out
    detent_z_low = detent_z_high - 0.85

    tab_specs = [
        ("L", -6.0, 6.0),
        ("R", -6.0, 6.0),
        ("T", -33.0, -23.0),
        ("T", -5.0, 5.0),
        ("T", 23.0, 33.0),
        ("B", -36.5, -30.5),
        ("B", -17.1, -8.1),
        ("B", 7.5, 16.5),
        ("B", 30.5, 36.5),
    ]
    groove_specs = [(side, c1 - 0.4, c2 + 0.4) for side, c1, c2 in tab_specs]

    # =========================================================================
    # 2. TOP PLATE
    # =========================================================================
    top_body = _rounded_box(out_x1, out_y1, out_x2, out_y2, z_seam, z_front, p.corner_r)
    top_cuts: list[Shape] = [
        _rounded_box(cav_x1, cav_y1, cav_x2, cav_y2, z_seam - 1.0, 0.0, inner_r),
        *_chamfered_window_cut(win_x1, win_y1, win_x2, win_y2, z_front, min(0.7, p.front_t * 0.7)),
        *_chamfered_window_cut(led_x - 1.5, led_y - 1.5, led_x + 1.5, led_y + 1.5, z_front, min(0.4, p.front_t * 0.4)),
        # Bottom seam pry notch centered at X = 0
        _box_corners(-3.0, out_y1 - 0.5, z_seam - 0.2, 3.0, out_y1 + 1.0, z_seam + 0.9),
    ]

    def _make_snap_groove_tool(side: str, c1: float, c2: float) -> Shape:
        cut_lead_in = 0.2
        z_mid1 = detent_z_low + detent_preload + (groove_depth - detent_engage)
        z_mid2 = detent_z_high + 0.25
        z_bot = z_mid1 - (groove_depth + cut_lead_in)
        z_top = z_mid2 + (groove_depth + cut_lead_in)

        if side in ("L", "R"):
            dir_sign = 1.0 if side == "R" else -1.0
            x_wall = cav_x2 if side == "R" else cav_x1
            x_in = x_wall - dir_sign * cut_lead_in
            x_out = x_wall + dir_sign * groove_depth
            with BuildPart() as bp:
                with BuildSketch(Plane.XZ.offset(-c2)):
                    Polygon((x_in, z_bot), (x_out, z_mid1), (x_out, z_mid2), (x_in, z_top), align=None)
                extrude(amount=c2 - c1)
            return bp.part
        else:
            dir_sign = 1.0 if side == "T" else -1.0
            y_wall = cav_y2 if side == "T" else cav_y1
            y_in = y_wall - dir_sign * cut_lead_in
            y_out = y_wall + dir_sign * groove_depth
            with BuildPart() as bp:
                with BuildSketch(Plane.YZ.offset(c1)):
                    Polygon((y_in, z_bot), (y_out, z_mid1), (y_out, z_mid2), (y_in, z_top), align=None)
                extrude(amount=c2 - c1)
            return bp.part

    for side, c1, c2 in groove_specs:
        top_cuts.append(_make_snap_groove_tool(side, c1, c2))

    top_body = top_body - top_cuts
    # Subtle 0.4 mm outer front chamfer
    try:
        top_front_face = max(
            [f for f in top_body.faces() if abs(f.normal_at().Z - 1.0) < 0.01],
            key=lambda f: f.center().Z,
        )
        outer_loop_edges = [
            e for e in top_front_face.edges()
            if abs(e.bounding_box().min.X - out_x1) < 0.1
            or abs(e.bounding_box().max.X - out_x2) < 0.1
            or abs(e.bounding_box().min.Y - out_y1) < 0.1
            or abs(e.bounding_box().max.Y - out_y2) < 0.1
        ]
        if outer_loop_edges:
            top_body = chamfer(outer_loop_edges, length=0.4)
    except Exception:
        pass

    # =========================================================================
    # 3. BASE PLATE
    # =========================================================================
    base_body = _rounded_box(out_x1, out_y1, out_x2, out_y2, z_back, z_seam, p.corner_r)
    base_adds: list[Shape] = []

    guide_t = 1.2
    g_x1 = cav_x1 + p.snap_clear
    g_x2 = cav_x2 - p.snap_clear
    g_y1 = cav_y1 + p.snap_clear
    g_y2 = cav_y2 - p.snap_clear
    z_guide_top = z_mod_back - 0.8
    z_pcb_support = z_mod_back - 0.15

    # Perimeter alignment guides (clear of snap tabs, battery, and PCB posts)
    for x1, y1, x2, y2 in [
        (g_x1, 8.5, g_x1 + guide_t, 15.5),
        (g_x1, -16.0, g_x1 + guide_t, -11.0),
        (g_x2 - guide_t, 8.5, g_x2, 15.5),
        (g_x2 - guide_t, -16.0, g_x2, -11.0),
        (g_x1 + 2.5, g_y2 - guide_t, -34.5, g_y2),
        (34.5, g_y2 - guide_t, g_x2 - 2.5, g_y2),
    ]:
        base_adds.append(_box_corners(x1, y1, z_seam - 0.1, x2, y2, z_guide_top))

    def _make_snap_tab(side: str, c1: float, c2: float) -> Shape:
        z0 = z_seam - 0.1
        z1 = detent_z_low - detent_out
        z2 = detent_z_low
        z3 = detent_z_high
        z4 = tab_top_z
        if side in ("L", "R"):
            dir_sign = 1.0 if side == "R" else -1.0
            x_outer = (cav_x2 - p.snap_clear) if side == "R" else (cav_x1 + p.snap_clear)
            x_inner = x_outer - dir_sign * tab_t
            x_tip = x_outer + dir_sign * detent_out
            with BuildPart() as bp:
                with BuildSketch(Plane.XZ.offset(-c2)):
                    Polygon(
                        (x_inner, z0), (x_outer, z0), (x_outer, z1),
                        (x_tip, z2), (x_tip, z3), (x_outer, z4), (x_inner, z4),
                        align=None,
                    )
                extrude(amount=c2 - c1)
            return bp.part
        else:
            dir_sign = 1.0 if side == "T" else -1.0
            y_outer = (cav_y2 - p.snap_clear) if side == "T" else (cav_y1 + p.snap_clear)
            y_inner = y_outer - dir_sign * tab_t
            y_tip = y_outer + dir_sign * detent_out
            with BuildPart() as bp:
                with BuildSketch(Plane.YZ.offset(c1)):
                    Polygon(
                        (y_inner, z0), (y_outer, z0), (y_outer, z1),
                        (y_tip, z2), (y_tip, z3), (y_outer, z4), (y_inner, z4),
                        align=None,
                    )
                extrude(amount=c2 - c1)
            return bp.part

    for side, c1, c2 in tab_specs:
        base_adds.append(_make_snap_tab(side, c1, c2))

    # Contoured 3x CR2450 battery retaining cradle
    bat_xy_clear = 0.25
    cradle_t = 1.2
    cradle_h = min(4.6, max(2.0, p.bat_t - 1.0))
    cradle_z1 = z_seam - 0.1
    cradle_z2 = z_seam + cradle_h

    outer_cyls = [_cyl_z(cx, cy, cradle_z1, cradle_z2, cell_r + bat_xy_clear + cradle_t) for cx, cy in cell_centers]
    cradle_solid = outer_cyls[0] + outer_cyls[1] + outer_cyls[2]
    cradle_keepin = _box_corners(g_x1 + guide_t + 0.5, g_y1 + 0.35, cradle_z1 - 0.5, g_x2 - guide_t - 0.5, g_y2 - guide_t - 0.5, cradle_z2 + 0.5)
    cradle_solid = cradle_solid & cradle_keepin

    inner_cyls = [_cyl_z(cx, cy, cradle_z1 - 0.5, cradle_z2 + 0.5, cell_r + bat_xy_clear) for cx, cy in cell_centers]
    cradle_cuts: list[Shape] = [
        *inner_cyls,
        # Bridge between adjacent circular pockets to avoid thin sharp cusps
        _box_corners(cell_centers[0][0], bat_cy - 5.0, cradle_z1 - 0.5, cell_centers[2][0], bat_cy + 5.0, cradle_z2 + 0.5),
        # Top wire exit notch into the 1.5 mm PCB gap / + and - pads
        _box_corners(-18.0, bat_cy + 4.0, z_seam + 1.2, 14.0, bat_y2 + cradle_t + 2.0, cradle_z2 + 1.0),
        # Full-depth power cord clearance cutout (completely removes lower-left V-cusp & wire exit ridge)
        _box_corners(-19.5, g_y1 - 1.0, cradle_z1 - 0.5, -2.0, bat_cy - 3.5, cradle_z2 + 1.0),
    ]
    # Keep bottom snap-fit tabs isolated with inward flex clearance
    for side, c1, c2 in tab_specs:
        if side == "B":
            cradle_cuts.append(_box_corners(c1 - 0.8, g_y1 - 1.0, cradle_z1 - 0.5, c2 + 0.8, g_y1 + tab_t + 0.8, cradle_z2 + 1.0))

    cradle_solid = cradle_solid - cradle_cuts
    for s in cradle_solid.solids():
        base_adds.append(_safe_top_chamfer(s, 0.3))

    # PCB back-support plateaus (prevent display flex while keeping 1.5 mm gap over battery)
    for x1, y1, x2, y2, r in [
        (-36.5, 10.2, -23.0, 15.8, 1.0),
        (-16.5, 10.2, -6.5, 15.8, 1.0),
        (20.5, 10.2, 35.0, 15.8, 1.0),
        (-39.6, -10.0, -38.0, -7.6, 0.3),
        (37.5, -10.0, 38.8, -7.6, 0.3),
    ]:
        base_adds.append(_safe_top_chamfer(_rounded_box(x1, y1, x2, y2, z_seam - 0.1, z_pcb_support, r), 0.3))

    base_body = base_body + base_adds

    # =========================================================================
    # 4. SLIDE-IN CASE SLEEVE
    # =========================================================================
    case_body: Shape | None = None
    c_out_y1_ref = out_y1 - p.case_clear - 1.6
    if p.show_case:
        c_wall = 1.6
        c_front_lip_t = 1.2
        c_front_lip_overlap = max(2.2, min(3.8, (win_y1 - out_y1) - 1.8))
        c_cl = p.case_clear

        c_in_x1 = out_x1 - c_cl
        c_in_x2 = out_x2 + c_cl
        c_in_y1 = out_y1 - c_cl
        c_in_z1 = z_back - c_cl / 2.0
        c_in_z2 = z_front + c_cl / 2.0

        c_out_x1 = c_in_x1 - c_wall
        c_out_x2 = c_in_x2 + c_wall
        c_out_y1 = c_in_y1 - c_wall
        c_out_y2 = c_out_y1 + p.case_h
        c_out_z1 = c_in_z1 - c_wall
        c_out_z2 = c_in_z2 + c_front_lip_t
        c_out_r = p.corner_r + c_wall
        c_out_y1_ref = c_out_y1

        case_outer = _box_corners(c_out_x1, c_out_y1, c_out_z1, c_out_x2, c_out_y2, c_out_z2)
        z_edges = [e for e in case_outer.edges() if abs(e.bounding_box().size.X) < 0.01 and abs(e.bounding_box().size.Y) < 0.01]
        bot_edges = [e for e in z_edges if abs(e.center().Y - c_out_y1) < 0.1]
        if bot_edges:
            case_outer = fillet(bot_edges, radius=c_out_r)

        case_cuts = [
            _rounded_box(c_in_x1, c_in_y1, c_in_x2, c_out_y2 + 5.0, c_in_z1, c_in_z2, p.corner_r + c_cl),
            _box_corners(out_x1 + c_front_lip_overlap, out_y1 + c_front_lip_overlap, c_in_z2 - 0.5, out_x2 - c_front_lip_overlap, c_out_y2 + 5.0, c_out_z2 + 1.0),
        ]
        case_body = _safe_top_chamfer(case_outer - case_cuts, 0.4)

    # =========================================================================
    # 5. PRINT LAYOUT OR REFERENCE HARDWARE
    # =========================================================================
    if p.print_layout:
        top_body = top_body.rotate(Axis.X, 180).translate((0.0, 52.0, z_front))
        base_body = base_body.translate((0.0, 0.0, -z_back))
        if case_body is not None:
            case_body = case_body.rotate(Axis.X, 90).translate((0.0, -46.0, -c_out_y1_ref))

    results = [
        PartResult(name="Top Plate", shape=top_body, color="#73a6cc"),
        PartResult(name="Base Plate", shape=base_body, color="#bfc4cc"),
    ]
    if case_body is not None:
        results.append(PartResult(name="Case", shape=case_body, color="#5985ad"))

    if p.show_hardware and not p.print_layout:
        hw_screen = _box_corners(win_x1, win_y1, -0.05, win_x2, win_y2, -0.01)
        hw_led = _box_corners(led_x - 1.5, led_y - 1.5, -1.5, led_x + 1.5, led_y + 1.5, -0.05)
        hw_frame = _rounded_box(-half_w, -half_h, half_w, half_h, -2.2, 0.0, 1.0) - [hw_screen, hw_led]
        hw_pcb = _box_corners(pcb_x1, pcb_y1, z_mod_back, pcb_x2, pcb_y2, -2.2)
        bat_cyls = [_cyl_z(cx, cy, z_bat_top - p.bat_t, z_bat_top, cell_r) for cx, cy in cell_centers]
        hw_bat = bat_cyls[0] + bat_cyls[1] + bat_cyls[2]

        results.extend([
            PartResult(name="REF: Display Module", shape=hw_frame, color="#f0f0ec"),
            PartResult(name="REF: Visible Screen", shape=hw_screen, color="#1f2429"),
            PartResult(name="REF: LED", shape=hw_led, color="#ff9500"),
            PartResult(name="REF: Main Board", shape=hw_pcb, color="#1f8c38"),
            PartResult(name="REF: Battery (3x CR2450)", shape=hw_bat, color="#e5c130"),
        ])

    return results
