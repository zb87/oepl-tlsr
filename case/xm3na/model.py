"""Parametric Ultra-Compact Bare-Glass 3D-Printed Enclosure for Hanshow XM3N@ 2.66".

Designed for the bare SSD1680 2.66" e-paper display (without silicone rubber
gasket) and main board, paired with the stock 3x CR2450 battery pack.

Assembly order (front-to-back into Front Shell):
  1. Display Glass (72.0 x 36.4 x 1.1 mm) seats into the front stepped pocket.
  2. Main Board (79.0 x 29.4 x 0.8 mm) drops into the rear stepped slot with a
     1.8 mm air gap matching the LED height (D_with_LED - D_pcb = 2.6 - 0.8 mm).
  3. PCB Retainer (0.6 mm flat-front spacer with a wide 5.15 mm top bridge,
     open central wire bay, and narrow bottom U-slot throat) slides straight
     down between the pre-soldered battery and main board, locating the 3x
     CR2450 pack in its smooth rear contoured cradle. Use a thin foam pad
     between the display glass and main board to hold the glass gently forward.
  4. 3x CR2450 battery pack rests in the contoured cradle with wires routed
     freely through the central bay and bottom throat, and the ribbed 0.8 mm
     Back Cover snaps onto Front Shell (10 support-free cantilever snap-fits).
  5. Optional flush-mounted Wall Clip slides into the recessed T-slot socket
     on Back Cover (zero added enclosure thickness; independent flange thickness).

Coordinate System (Assembled Mode, viewing FRONT of e-paper display):
  X: Right (+X) / Left (-X), centered on 79.0 mm main board & outer shell
  Y: Up (+Y) / Down (-Y), centered on 36.4 mm display glass & outer shell
  Z: Front (+Z) / Back (-Z), Z = 0 is the front face of the bare display glass
"""

from __future__ import annotations

from dataclasses import dataclass

from build123d import (
    Axis,
    Box,
    BuildPart,
    BuildSketch,
    Circle,
    Cone,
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
    from dataclasses import field as _dc_field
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
    # --- Display & PCB Parameters (bare glass, no silicone rubber) ---
    glass_w: float = param(72.0, min=50.0, max=120.0, step=0.1, unit="mm", group="Display & PCB", description="Bare display glass width (X)")
    glass_h: float = param(36.4, min=25.0, max=80.0, step=0.1, unit="mm", group="Display & PCB", description="Bare display glass height (Y)")
    glass_d: float = param(1.1, min=0.6, max=2.5, step=0.1, unit="mm", group="Display & PCB", description="Bare display glass thickness (Z)")
    vis_w: float = param(60.0, min=30.0, max=100.0, step=0.1, unit="mm", group="Display & PCB", description="Active display area width (X)")
    vis_h: float = param(30.6, min=15.0, max=70.0, step=0.1, unit="mm", group="Display & PCB", description="Active display area height (Y)")
    border_tbr: float = param(2.9, min=1.0, max=6.0, step=0.1, unit="mm", group="Display & PCB", description="Glass border on Top, Bottom, and Right edges")
    fpc_h: float = param(14.0, min=8.0, max=24.0, step=0.5, unit="mm", group="Display & PCB", description="Left display FPC height (Y)")
    fpc_w: float = param(1.6, min=0.5, max=3.5, step=0.1, unit="mm", group="Display & PCB", description="Left display FPC protrusion past glass edge (X)")
    pcb_w: float = param(79.0, min=50.0, max=120.0, step=0.1, unit="mm", group="Display & PCB", description="Main board width (X)")
    pcb_h: float = param(29.4, min=20.0, max=60.0, step=0.1, unit="mm", group="Display & PCB", description="Main board height (Y)")
    pcb_d: float = param(0.8, min=0.4, max=2.0, step=0.1, unit="mm", group="Display & PCB", description="Main board substrate thickness (Z)")
    pcb_left_standout: float = param(2.0, min=0.5, max=6.0, step=0.1, unit="mm", group="Display & PCB", description="PCB overhang past left glass edge (right = pcb_w - glass_w - left)")
    pcb_top_offset: float = param(0.0, min=0.0, max=4.0, step=0.1, unit="mm", group="Display & PCB", description="PCB top edge offset below glass top edge")
    pcb_glass_gap: float = param(1.8, min=1.4, max=3.0, step=0.1, unit="mm", group="Display & PCB", description="Air gap between glass back and PCB front (LED height = 1.6 mm)")

    # --- LED Parameters ---
    led_w: float = param(2.8, min=1.5, max=5.0, step=0.1, unit="mm", group="LED", description="LED width (X)")
    led_h: float = param(3.2, min=1.5, max=5.0, step=0.1, unit="mm", group="LED", description="LED height (Y)")
    led_d: float = param(1.6, min=0.8, max=2.5, step=0.1, unit="mm", group="LED", description="LED thickness (Z)")
    led_from_top: float = param(3.2, min=0.5, max=10.0, step=0.1, unit="mm", group="LED", description="Distance from PCB top edge to LED top edge")
    led_from_right: float = param(1.0, min=0.2, max=6.0, step=0.1, unit="mm", group="LED", description="Distance from PCB right edge to LED right edge")
    led_hole_d: float = param(1.9, min=1.5, max=3.5, step=0.05, unit="mm", group="LED", description="Status LED light-pipe filament bore diameter")

    # --- Battery (3x CR2450) Parameters ---
    bat_w: float = param(73.9, min=40.0, max=100.0, step=0.1, unit="mm", group="Battery", description="3x CR2450 battery pack width (X)")
    bat_h: float = param(24.6, min=15.0, max=35.0, step=0.1, unit="mm", group="Battery", description="3x CR2450 battery pack height / cell diameter (Y)")
    bat_t: float = param(6.1, min=3.0, max=10.0, step=0.1, unit="mm", group="Battery", description="3x CR2450 battery pack thickness (Z)")

    # --- Enclosure Tuning Parameters ---
    wall: float = param(1.6, min=1.4, max=3.0, step=0.1, unit="mm", group="Enclosure", description="Outer wall thickness (T/B and lower L/R)")
    wall_pcb: float = param(1.0, min=0.8, max=2.0, step=0.1, unit="mm", group="Enclosure", description="Thinned L/R outer wall thickness at PCB slot")
    front_t: float = param(0.8, min=0.6, max=2.4, step=0.1, unit="mm", group="Enclosure", description="Front bezel thickness")
    retainer_t: float = param(0.6, min=0.4, max=2.0, step=0.1, unit="mm", group="Enclosure", description="Drop-in PCB retainer thickness")
    back_t: float = param(1.0, min=0.6, max=2.5, step=0.1, unit="mm", group="Enclosure", description="Back cover wall thickness")
    socket_flange_t: float = param(1.2, min=0.8, max=2.4, step=0.1, unit="mm", group="Enclosure", description="Retaining flange thickness at recessed wall-mount clip socket (independent of back_t)")
    corner_r: float = param(2.0, min=1.0, max=4.0, step=0.2, unit="mm", group="Enclosure", description="Outer corner radius")
    glass_clear: float = param(0.50, min=0.10, max=0.80, step=0.05, unit="mm", group="Enclosure", description="Display glass XY clearance per side")
    vis_margin: float = param(0.6, min=0.0, max=1.5, step=0.1, unit="mm", group="Enclosure", description="Display window expansion per side beyond active area")
    pcb_clear: float = param(0.20, min=0.10, max=0.50, step=0.05, unit="mm", group="Enclosure", description="Main board XY clearance per side")
    snap_clear: float = param(0.15, min=0.05, max=0.35, step=0.05, unit="mm", group="Enclosure", description="Snap-fit clearance")
    mount_clear: float = param(0.25, min=0.10, max=0.50, step=0.05, unit="mm", group="Enclosure", description="Recessed wall-mount socket to clip clearance")

    # --- Wall Mount & Assembly ---
    show_wall_clip: bool = param(True, group="Assembly", description="Show protruding Wall Clip part")
    wall_clip_screw_holes: bool = param(False, group="Assembly", description="Add 2x M3 countersunk screw holes on Wall Clip")
    show_hardware: bool = param(False, group="Assembly", description="Show reference glass, FPC, PCB, LED & 3x CR2450 pack")
    print_layout: bool = param(False, group="Assembly", description="Lay all parts flat on Z=0 for support-free printing")


def _box_corners(x1: float, y1: float, z1: float, x2: float, y2: float, z2: float) -> Shape:
    return Box(x2 - x1, y2 - y1, z2 - z1).translate(((x1 + x2) / 2.0, (y1 + y2) / 2.0, (z1 + z2) / 2.0))


def _rounded_box(x1: float, y1: float, x2: float, y2: float, z1: float, z2: float, r: float) -> Shape:
    b = _box_corners(x1, y1, z1, x2, y2, z2)
    max_r = min(abs(x2 - x1), abs(y2 - y1)) * 0.45
    rad = min(r, max_r)
    if rad > 0.05:
        v_edges = [
            e for e in b.edges()
            if abs(e.bounding_box().size.X) < 0.01 and abs(e.bounding_box().size.Y) < 0.01
        ]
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


def _safe_bottom_chamfer(shape: Shape, width: float) -> Shape:
    try:
        bot_face = min(
            [f for f in shape.faces() if abs(f.normal_at().Z + 1.0) < 0.01],
            key=lambda f: f.center().Z,
        )
        return chamfer(bot_face.edges(), length=width)
    except Exception:
        return shape


def _safe_outer_z_chamfer(shape: Shape, z_target: float, normal_z: float, x1: float, y1: float, x2: float, y2: float, length: float) -> Shape:
    try:
        target_face = max(
            [f for f in shape.faces() if abs(f.normal_at().Z - normal_z) < 0.01 and abs(f.center().Z - z_target) < 0.05],
            key=lambda f: f.area,
        )
        outer_edges = [
            e for e in target_face.edges()
            if abs(e.bounding_box().min.X - x1) < 0.1
            or abs(e.bounding_box().max.X - x2) < 0.1
            or abs(e.bounding_box().min.Y - y1) < 0.1
            or abs(e.bounding_box().max.Y - y2) < 0.1
        ]
        if outer_edges:
            return chamfer(outer_edges, length=length)
    except Exception:
        pass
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
    # =========================================================================
    # 1. DERIVED COORDINATES & Z STACKUP
    # =========================================================================
    # X coordinates (centered on Main Board)
    pcb_x1 = -p.pcb_w / 2.0
    pcb_x2 = p.pcb_w / 2.0
    glass_x1 = pcb_x1 + p.pcb_left_standout
    glass_x2 = glass_x1 + p.glass_w
    vis_x2 = glass_x2 - p.border_tbr
    vis_x1 = vis_x2 - p.vis_w
    led_x2 = pcb_x2 - p.led_from_right
    led_x1 = led_x2 - p.led_w

    cav_pcb_x1 = pcb_x1 - p.pcb_clear
    cav_pcb_x2 = pcb_x2 + p.pcb_clear
    out_x1 = cav_pcb_x1 - p.wall_pcb
    out_x2 = cav_pcb_x2 + p.wall_pcb

    # Lower L/R cavity keeps full wall thickness below PCB (clamped so slider edge cases never invert)
    cav_low_x1 = min(max(out_x1 + p.wall, cav_pcb_x1), glass_x1 - p.glass_clear - 0.1)
    cav_low_x2 = max(min(out_x2 - p.wall, cav_pcb_x2), glass_x2 + p.glass_clear + 0.1)

    # Y coordinates (centered on Display Glass)
    glass_y1 = -p.glass_h / 2.0
    glass_y2 = p.glass_h / 2.0
    vis_y2 = glass_y2 - p.border_tbr
    vis_y1 = glass_y1 + p.border_tbr
    pcb_y2 = glass_y2 - p.pcb_top_offset
    pcb_y1 = pcb_y2 - p.pcb_h
    led_y2 = pcb_y2 - p.led_from_top
    led_y1 = led_y2 - p.led_h

    cav_y1 = glass_y1 - p.glass_clear
    cav_y2 = max(glass_y2 + p.glass_clear, pcb_y2 + p.pcb_clear)
    cav_pcb_y1 = pcb_y1 - p.pcb_clear
    out_y1 = cav_y1 - p.wall
    out_y2 = cav_y2 + p.wall

    outer_r = min(p.corner_r, 3.5)

    # Z stackup (Z = 0 at bare display glass front face)
    z_front = p.front_t
    z_glass_back = -p.glass_d
    z_pcb_front = z_glass_back - p.pcb_glass_gap
    z_pcb_back = z_pcb_front - p.pcb_d
    z_ret_front = z_pcb_back - 0.05
    z_ret_back = z_ret_front - p.retainer_t
    z_bat_top = z_ret_back - 0.05
    z_seam = z_bat_top - p.bat_t - 0.15
    z_back = z_seam - p.back_t

    # Shared 3x CR2450 battery coordinates (centered X, tucked near bottom edge)
    bat_cx = 0.0
    bat_cy = cav_y1 + 0.30 + p.bat_h / 2.0
    cell_r = p.bat_h / 2.0
    cell_pitch = (p.bat_w - p.bat_h) / 2.0
    cell_centers = [
        (bat_cx - cell_pitch, bat_cy),
        (bat_cx, bat_cy),
        (bat_cx + cell_pitch, bat_cy),
    ]

    # Snap-fit geometry (10 tabs: 4 T, 4 B, 1 lower-L, 1 lower-R; all in full-thickness walls)
    tab_t = 1.10
    tab_top_z = z_ret_back - 0.55
    detent_out = 0.45
    detent_engage = max(0.15, detent_out - p.snap_clear)
    groove_depth = detent_engage + 0.15
    detent_z_high = tab_top_z - detent_out
    detent_z_low = detent_z_high - 0.80

    tab_specs = [
        ("T", -34.1, -26.4),
        ("T", -19.1, -13.4),
        ("T", 13.4, 19.1),
        ("T", 26.4, 34.1),
        ("B", -36.4, -32.6),
        ("B", -15.4, -9.6),
        ("B", 9.6, 15.4),
        ("B", 32.6, 36.4),
        ("L", -16.1, -12.8),
        ("R", -16.1, -12.8),
    ]
    groove_specs = [(side, c1 - 0.4, c2 + 0.4) for side, c1, c2 in tab_specs]

    # Wall-mount socket Z coordinates (independent retaining flange thickness)
    z_flange_in = z_back + p.socket_flange_t
    socket_head_depth = 2.4
    socket_ceil_t = 1.2
    z_socket_ceil_top = min(z_ret_back - 0.6, z_flange_in + socket_head_depth + socket_ceil_t)
    z_socket_cav_top = min(z_flange_in + socket_head_depth, z_socket_ceil_top - 0.8)

    # =========================================================================
    # 2. FRONT SHELL
    # =========================================================================
    front_body = _rounded_box(out_x1, out_y1, out_x2, out_y2, z_seam, z_front, outer_r)

    front_cuts: list[Shape] = [
        # Display active-area window (expanded by vis_margin per side, chamfered front edge)
        *_chamfered_window_cut(
            vis_x1 - p.vis_margin, vis_y1 - p.vis_margin,
            vis_x2 + p.vis_margin, vis_y2 + p.vis_margin,
            z_front, min(0.5, p.front_t * 0.625),
        ),
        # Step 1: Bare display glass pocket (sharp 90° corners, zero corner radius)
        _box_corners(glass_x1 - p.glass_clear, cav_y1, z_seam - 1.0, glass_x2 + p.glass_clear, cav_y2, 0.0),
        # Left FPC relief slot (Z = z_seam-1 .. 0.0)
        _box_corners(cav_pcb_x1, -p.fpc_h / 2.0 - 1.5, z_seam - 1.0, glass_x1 + 0.5, p.fpc_h / 2.0 + 1.5, 0.0),
        # Step 2: Right-side 0402 SMD relief beside LED (keeps glass-locating rib at Z=0..-2.0)
        _box_corners(glass_x2 + p.glass_clear - 0.2, cav_pcb_y1, z_seam - 1.0, glass_x2 + 1.5, cav_y2, z_pcb_front + 0.9),
        # Step 3: Main board drop-in slot (thinned wall_pcb on L/R)
        _rounded_box(cav_pcb_x1, cav_pcb_y1, cav_pcb_x2, cav_y2, z_seam - 1.0, z_pcb_front, 0.4),
        # Step 4: Lower battery bay cavity (full wall thickness on lower L/R, creates PCB stop at Y=cav_pcb_y1)
        _rounded_box(cav_low_x1, cav_y1, cav_low_x2, cav_pcb_y1 + 1.0, z_seam - 1.0, z_pcb_front, 0.4),
        # Bottom seam pry notch centered at X = 0
        _box_corners(-3.0, out_y1 - 0.5, z_seam - 0.2, 3.0, out_y1 + 0.9, z_seam + 0.8),
    ]

    # LED housing pocket + circular transparent-filament light-pipe bore (doorman v2 style)
    led_cx = (led_x1 + led_x2) / 2.0
    led_cy = (led_y1 + led_y2) / 2.0
    z_led_top = min(-0.15, z_pcb_front + p.led_d + 0.15)
    led_r = p.led_hole_d / 2.0
    led_chamf = min(
        0.50,
        max(0.0, (p.led_w / 2.0 + 0.15) - led_r),
        max(0.0, (z_front - 0.15) - z_led_top - 0.05),
    )
    front_cuts.append(_box_corners(led_x1 - 0.20, led_y1 - 0.20, z_seam - 1.0, led_x2 + 0.20, led_y2 + 0.20, z_led_top))
    front_cuts.append(_cyl_z(led_cx, led_cy, z_led_top - 0.5, z_front + 0.3, led_r))
    if led_chamf > 0.10:
        with BuildPart() as led_chamf_bp:
            with BuildSketch(Plane.XY.offset(z_led_top - 0.15)):
                Circle(led_r + led_chamf + 0.15)
            with BuildSketch(Plane.XY.offset(z_led_top + led_chamf + 0.05)):
                Circle(max(0.2, led_r - 0.05))
            loft()
        front_cuts.append(led_chamf_bp.part.translate((led_cx, led_cy, 0.0)))

    def _make_snap_groove_tool(side: str, c1: float, c2: float) -> Shape:
        cut_lead_in = 0.2
        z_mid1 = detent_z_low - 0.10
        z_mid2 = detent_z_high + 0.10
        z_bot = z_mid1 - (groove_depth + cut_lead_in)
        z_top = z_mid2 + (groove_depth + cut_lead_in)

        if side in ("L", "R"):
            dir_sign = 1.0 if side == "R" else -1.0
            x_wall = cav_low_x2 if side == "R" else cav_low_x1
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
        front_cuts.append(_make_snap_groove_tool(side, c1, c2))

    front_body = front_body - front_cuts
    front_body = _safe_outer_z_chamfer(front_body, z_front, 1.0, out_x1, out_y1, out_x2, out_y2, 0.35)

    # =========================================================================
    # 3. PCB RETAINER (flat front, wide top bridge, bottom U-slot, rear cradle)
    # =========================================================================
    ret_cl = 0.25
    ret_y1 = cav_y1 + ret_cl
    ret_y2 = cav_y2 - ret_cl
    ret_lx_low = cav_low_x1 + ret_cl
    ret_rx_low = cav_low_x2 - ret_cl
    ret_lx_up = cav_pcb_x1 + ret_cl
    ret_rx_up = cav_pcb_x2 - ret_cl
    y_step1 = cav_pcb_y1 + 0.10
    dx_step = max(0.0, ret_lx_low - ret_lx_up)
    y_step2 = y_step1 + dx_step

    # 100% flat front face (+Z) for effortless bed adhesion & zero-overhang printing
    with BuildPart() as ret_bp:
        with BuildSketch(Plane.XY.offset(z_ret_back)):
            Polygon(
                (ret_lx_low, ret_y1),
                (ret_rx_low, ret_y1),
                (ret_rx_low, y_step1),
                (ret_rx_up, y_step2),
                (ret_rx_up, ret_y2),
                (ret_lx_up, ret_y2),
                (ret_lx_up, y_step2),
                (ret_lx_low, y_step1),
                align=None,
            )
        extrude(amount=p.retainer_t)
    ret_body = ret_bp.part

    # Open central & lower-battery wire bay (leaves wide 5.15 mm solid top bridge at Y=+13.0..+18.15)
    ret_bay_cut = _rounded_box(-24.5, -13.5, 16.5, 13.0, z_ret_back - 0.2, z_ret_front + 0.2, 2.0)
    # Narrow 12.0 mm bottom U-slot wire throat (-Y) to slide over pre-soldered battery leads
    ret_throat_cut = _box_corners(-16.0, ret_y1 - 1.0, z_ret_back - 0.2, -4.0, -11.5, z_ret_front + 0.2)
    ret_body = ret_body - [ret_bay_cut, ret_throat_cut]

    # Smooth rear-facing (-Z) contoured 3x CR2450 battery locating cradle (prints flat-front down)
    bat_xy_clear = 0.25
    cradle_t = 1.1
    r_in = cell_r + bat_xy_clear
    r_out = r_in + cradle_t
    cradle_h = min(3.8, max(2.0, p.bat_t - 2.0))
    cradle_z2 = z_ret_back + 0.1
    cradle_z1 = z_ret_back - cradle_h

    outer_cyls = [_cyl_z(cx, cy, cradle_z1, cradle_z2, r_out) for cx, cy in cell_centers]
    cradle_solid = outer_cyls[0] + outer_cyls[1] + outer_cyls[2]
    cradle_keepin = _box_corners(
        cav_low_x1 + 0.45, cav_y1 + 0.40, cradle_z1 - 0.5,
        cav_low_x2 - 0.45, 7.60, cradle_z2 + 0.5,
    )
    cradle_solid = cradle_solid & cradle_keepin

    inner_cyls = [_cyl_z(cx, cy, cradle_z1 - 0.5, cradle_z2 + 0.5, r_in) for cx, cy in cell_centers]
    cradle_cuts: list[Shape] = [
        *inner_cyls,
        # Remove thin cusps between adjacent CR2450 cells
        _box_corners(cell_centers[0][0], bat_cy - 4.5, cradle_z1 - 0.5, cell_centers[2][0], bat_cy + 4.5, cradle_z2 + 0.5),
        # Central wire/pad window clearance (prevents any floating cradle wall over open bay)
        _box_corners(-24.5, -13.5, cradle_z1 - 0.5, 16.5, 13.5, cradle_z2 + 0.5),
        # Bottom U-slot throat & lower-left power-lead exit clearance
        _box_corners(-22.5, cav_y1 - 1.0, cradle_z1 - 0.5, -2.5, bat_cy - 3.5, cradle_z2 + 0.5),
    ]
    # Keep bottom & lower L/R snap-fit tabs free to flex inward (zero collision with Back Cover tabs)
    for side, c1, c2 in tab_specs:
        if side == "B":
            cradle_cuts.append(_box_corners(c1 - 0.8, cav_y1 - 1.0, cradle_z1 - 0.5, c2 + 0.8, cav_y1 + tab_t + 0.8, cradle_z2 + 0.5))
        elif side == "L":
            cradle_cuts.append(_box_corners(cav_low_x1 - 1.0, c1 - 0.8, cradle_z1 - 0.5, cav_low_x1 + tab_t + 0.8, c2 + 0.8, cradle_z2 + 0.5))
        elif side == "R":
            cradle_cuts.append(_box_corners(cav_low_x2 - tab_t - 0.8, c1 - 0.8, cradle_z1 - 0.5, cav_low_x2 + 1.0, c2 + 0.8, cradle_z2 + 0.5))

    cradle_solid = cradle_solid - cradle_cuts
    for s in cradle_solid.solids():
        ret_body = ret_body + _safe_bottom_chamfer(s, 0.25)

    # =========================================================================
    # 4. BACK COVER (thin wall, stiffening ribs, pillars, independent wall socket)
    # =========================================================================
    back_body = _rounded_box(out_x1, out_y1, out_x2, out_y2, z_back, z_seam, outer_r)
    back_adds: list[Shape] = []
    back_cuts: list[Shape] = []

    def _make_snap_tab(side: str, c1: float, c2: float) -> Shape:
        z0 = z_seam - 0.1
        z1 = detent_z_low - detent_out
        z2 = detent_z_low
        z3 = detent_z_high
        z4 = tab_top_z
        if side in ("L", "R"):
            dir_sign = 1.0 if side == "R" else -1.0
            x_outer = (cav_low_x2 - p.snap_clear) if side == "R" else (cav_low_x1 + p.snap_clear)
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
        back_adds.append(_make_snap_tab(side, c1, c2))

    # Stiffening ribs for thin Back Cover (strictly clear of battery cells & PCB Retainer cradle)
    rib_w = 1.1
    rib_perim_tab_h = 1.2
    rib_perim_side_h = 1.6
    rib_struct_h = 1.8
    rib_z0 = z_seam - 0.1

    rib_parts: list[Shape] = [
        # Top perimeter stiffening rib (Y_min clear of recessed socket cavity)
        _box_corners(-38.8, cav_y2 - p.snap_clear - rib_w, rib_z0, 38.8, cav_y2 - p.snap_clear, z_seam + rib_perim_tab_h),
        # Upper L/R perimeter ribs (above Front Shell step at Y = cav_pcb_y1)
        _box_corners(cav_pcb_x1 + 0.20, -10.8, rib_z0, cav_pcb_x1 + 0.20 + rib_w, cav_y2 - p.snap_clear, z_seam + rib_perim_side_h),
        _box_corners(cav_pcb_x2 - 0.20 - rib_w, -10.8, rib_z0, cav_pcb_x2 - 0.20, cav_y2 - p.snap_clear, z_seam + rib_perim_side_h),
        # Lower L/R perimeter ribs (tying lower corners & lower L/R snap tabs)
        _box_corners(cav_low_x1 + p.snap_clear, cav_y1 + p.snap_clear, rib_z0, cav_low_x1 + p.snap_clear + rib_w, -10.4, z_seam + rib_perim_tab_h),
        _box_corners(cav_low_x2 - p.snap_clear - rib_w, cav_y1 + p.snap_clear, rib_z0, cav_low_x2 - p.snap_clear, -10.4, z_seam + rib_perim_tab_h),
        # Bottom perimeter rib (battery cylinders subtracted below so it fills corners & cell valleys)
        _box_corners(cav_low_x1 + p.snap_clear, cav_y1 + p.snap_clear, rib_z0, cav_low_x2 - p.snap_clear, cav_y1 + p.snap_clear + rib_w, z_seam + rib_perim_tab_h),
        # Full-width upper longitudinal spine above battery (ties side ribs & wall-mount boss)
        _box_corners(-38.6, 7.2, rib_z0, 38.6, 8.4, z_seam + rib_struct_h),
        # Upper truss bridges connecting wall-mount boss to clamping plateaus
        _box_corners(-25.2, 11.5, rib_z0, -10.0, 12.7, z_seam + rib_struct_h),
        _box_corners(-25.2, 14.5, rib_z0, -10.0, 15.7, z_seam + rib_struct_h),
        _box_corners(10.0, 11.5, rib_z0, 17.2, 12.7, z_seam + rib_struct_h),
        _box_corners(10.0, 14.5, rib_z0, 17.2, 15.7, z_seam + rib_struct_h),
        # Vertical plateau-to-top-rib stiffeners
        _box_corners(-30.6, 15.5, rib_z0, -29.4, cav_y2 - p.snap_clear, z_seam + rib_struct_h),
        _box_corners(25.4, 15.5, rib_z0, 26.6, cav_y2 - p.snap_clear, z_seam + rib_struct_h),
        # Contoured V-valley gussets (strictly outside battery pack, skipping lower-left wire exit)
        _box_corners(-16.0, 2.0, rib_z0, -8.5, 7.6, z_seam + rib_struct_h),
        _box_corners(8.5, 2.0, rib_z0, 16.0, 7.6, z_seam + rib_struct_h),
        _box_corners(8.5, -17.4, rib_z0, 16.0, -13.0, z_seam + rib_struct_h),
    ]
    ribs_solid = rib_parts[0]
    for rp in rib_parts[1:]:
        ribs_solid = ribs_solid + rp

    rib_cuts: list[Shape] = [
        *[_cyl_z(cx, cy, z_seam, z_seam + 2.5, cell_r + 0.45) for cx, cy in cell_centers],
        # Lower-left power-lead exit clearance
        _box_corners(-20.0, cav_y1 - 1.0, z_seam, -4.0, -9.0, z_seam + 2.5),
    ]
    # Keep all snap-fit tabs isolated with inward flex clearance
    for side, c1, c2 in tab_specs:
        if side == "T":
            rib_cuts.append(_box_corners(c1 - 0.8, cav_y2 - tab_t - 0.8, z_seam, c2 + 0.8, cav_y2 + 1.0, z_seam + 2.5))
        elif side == "B":
            rib_cuts.append(_box_corners(c1 - 0.8, cav_y1 - 1.0, z_seam, c2 + 0.8, cav_y1 + tab_t + 0.8, z_seam + 2.5))
        elif side == "L":
            rib_cuts.append(_box_corners(cav_low_x1 - 1.0, c1 - 0.8, z_seam, cav_low_x1 + tab_t + 0.8, c2 + 0.8, z_seam + 2.5))
        elif side == "R":
            rib_cuts.append(_box_corners(cav_low_x2 - tab_t - 0.8, c1 - 0.8, z_seam, cav_low_x2 + 1.0, c2 + 0.8, z_seam + 2.5))

    ribs_solid = ribs_solid - rib_cuts
    back_adds.append(ribs_solid)

    # PCB Retainer clamping pillars (transfer Back Cover snap load cleanly onto retainer perimeter)
    pillar_top_z = z_ret_back - 0.10
    for x1, y1, x2, y2, r in [
        (-35.0, 9.5, -24.8, 15.8, 1.0),
        (16.8, 9.5, 35.0, 15.8, 1.0),
        (-38.8, 3.0, -36.5, 8.0, 0.5),
        (36.5, 3.0, 38.8, 8.0, 0.5),
    ]:
        back_adds.append(_safe_top_chamfer(_rounded_box(x1, y1, x2, y2, z_seam - 0.1, pillar_top_z, r), 0.25))

    # Zero-thickness-penalty recessed T-slot wall-mount socket (independent flange thickness socket_flange_t)
    back_adds.append(_rounded_box(-10.4, 7.8, 10.4, 17.8, z_back, z_socket_ceil_top, 0.8))

    # 1. Lower entry window (T-head inserts here)
    back_cuts.append(_box_corners(-8.5, 8.8, z_back - 0.2, 8.5, 13.0, z_socket_cav_top))
    # 2. Upper locking neck slot (narrower opening through independent-thickness flange)
    back_cuts.append(_box_corners(-5.0, 12.9, z_back - 0.2, 5.0, 16.8, z_flange_in + 0.1))
    # 3. Upper inner T-head cavity (slides behind the retaining flanges)
    back_cuts.append(_box_corners(-9.0, 12.8, z_flange_in, 9.0, 16.8, z_socket_cav_top))

    # Subtle click-detent nubs inside the locking neck slot (below parked Wall Clip neck at Y=13.55)
    detent_nub_l = _box_corners(-5.05, 13.05, z_back + 0.15, -4.80, 13.45, z_flange_in - 0.15)
    detent_nub_r = _box_corners(4.80, 13.05, z_back + 0.15, 5.05, 13.45, z_flange_in - 0.15)

    back_body = (back_body + back_adds) - back_cuts
    back_body = back_body + detent_nub_l + detent_nub_r
    back_body = _safe_outer_z_chamfer(back_body, z_back, -1.0, out_x1, out_y1, out_x2, out_y2, min(0.35, p.back_t * 0.40))

    # =========================================================================
    # 5. WALL CLIP (flush-mounted T-slot anchor, tracks socket_flange_t)
    # =========================================================================
    clip_body: Shape | None = None
    clip_y_top = 16.60
    if p.show_wall_clip:
        mc = p.mount_clear
        clip_base_z1 = z_back - 1.9
        clip_base_z2 = z_back - 0.1
        # Keep top edge flush with T-head (Y = 16.60) so rotating -90° around X puts the entire T-profile flat on Z=0
        clip_base = _rounded_box(-14.0, 5.8, 14.0, clip_y_top, clip_base_z1, clip_base_z2, 2.0)
        clip_neck = _box_corners(-5.0 + mc, 13.55, z_back - 0.2, 5.0 - mc, clip_y_top, z_flange_in + 0.25)
        clip_head = _box_corners(-8.5 + mc + 0.05, 13.55, z_flange_in + 0.20, 8.5 - mc - 0.05, clip_y_top, z_flange_in + 2.00)
        clip_body = clip_base + clip_neck + clip_head

        if p.wall_clip_screw_holes:
            screw_cuts: list[Shape] = []
            for sx in (-10.8, 10.8):
                sy = 11.2
                # M3 through hole (Ø3.2 mm)
                screw_cuts.append(_cyl_z(sx, sy, clip_base_z1 - 0.3, clip_base_z2 + 0.3, 1.6))
                # M3 countersink opening on enclosure-facing side (so screw head sits flush)
                csk = Cone(bottom_radius=1.6, top_radius=3.0, height=1.2).translate((sx, sy, clip_base_z2 - 0.5))
                screw_cuts.append(csk)
            clip_body = clip_body - screw_cuts

    # =========================================================================
    # 6. PRINT LAYOUT OR REFERENCE HARDWARE
    # =========================================================================
    if p.print_layout:
        # Front Shell: front-face down on Z = 0
        front_body = front_body.rotate(Axis.X, 180).translate((0.0, 48.0, z_front))
        # Back Cover: outer back-face down on Z = 0
        back_body = back_body.translate((0.0, 0.0, -z_back))
        # PCB Retainer: flat front-face down on Z = 0, smooth battery cradle facing +Z
        ret_body = ret_body.rotate(Axis.X, 180).translate((0.0, -46.0, z_ret_front))
        # Wall Clip: rotated -90° around X so flush top edge (Y=16.60) rests on Z = 0 (100% support-free T-extrusion)
        if clip_body is not None:
            clip_body = clip_body.rotate(Axis.X, -90).translate((58.0, 0.0, clip_y_top))

    results = [
        PartResult(name="Front Shell", shape=front_body, color="#73a6cc"),
        PartResult(name="PCB Retainer", shape=ret_body, color="#e0a458"),
        PartResult(name="Back Cover", shape=back_body, color="#bfc4cc"),
    ]
    if clip_body is not None:
        results.append(PartResult(name="Wall Clip", shape=clip_body, color="#5985ad"))

    if p.show_hardware and not p.print_layout:
        hw_screen = _box_corners(vis_x1, vis_y1, -0.02, vis_x2, vis_y2, -0.005)
        hw_glass = _box_corners(glass_x1, glass_y1, z_glass_back, glass_x2, glass_y2, -0.02)
        hw_fpc = _box_corners(glass_x1 - p.fpc_w, -p.fpc_h / 2.0, z_pcb_front + 0.05, glass_x1 - 0.01, p.fpc_h / 2.0, -0.3)
        hw_led = _box_corners(led_x1, led_y1, z_pcb_front + 0.01, led_x2, led_y2, z_pcb_front + p.led_d - 0.01)
        # Tallest SMD except LED: 2.0 mm total including 0.8 mm PCB => 1.2 mm component height
        hw_smd = _box_corners(pcb_x1 + 3.0, pcb_y1 + 2.0, z_pcb_front + 0.01, led_x1 - 2.0, pcb_y2 - 2.0, z_pcb_front + 1.2)
        hw_pcb = _box_corners(pcb_x1, pcb_y1, z_pcb_back, pcb_x2, pcb_y2, z_pcb_front)
        bat_cyls = [_cyl_z(cx, cy, z_bat_top - p.bat_t, z_bat_top, cell_r) for cx, cy in cell_centers]
        hw_bat = bat_cyls[0] + bat_cyls[1] + bat_cyls[2]

        results.extend([
            PartResult(name="REF: Display Glass", shape=hw_glass, color="#e8e8e3"),
            PartResult(name="REF: Active Screen", shape=hw_screen, color="#1f2429"),
            PartResult(name="REF: Left FPC", shape=hw_fpc, color="#d97706"),
            PartResult(name="REF: Main Board", shape=hw_pcb, color="#1f8c38"),
            PartResult(name="REF: SMD Keepout", shape=hw_smd, color="#4b5563"),
            PartResult(name="REF: LED", shape=hw_led, color="#ff9500"),
            PartResult(name="REF: Battery (3x CR2450)", shape=hw_bat, color="#e5c130"),
        ])

    return results
