"""Benchmark-only sufficient condition for one opaque straight stroke and one rectangular clip.

A positive receipt says the tested geometry clears the clip. It is not PDF paint,
export, browser, or real-drawing qualification.
"""
from dataclasses import dataclass
import json
from math import hypot, isfinite, nextafter
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from fixture import make_pdf

IDENTITY = (1, 0, 0, 1, 0, 0)
# Fixed fixture guard, not an antialiasing guarantee or a product threshold.
EDGE_GUARD_PT = 1.0
MAX_ABS = 100_000
CAP = {"butt": 0, "round": 1, "square": 2}
JOIN = {"miter": 0, "round": 1, "bevel": 2}


class Unqualified(ValueError):
    pass


@dataclass(frozen=True)
class OpenStroke:
    points: tuple
    width: float
    matrix: tuple = IDENTITY
    cap: str = "butt"
    join: str = "miter"
    miter_limit: float = 10
    dashed: bool = False


def finite_bounded(values):
    return all(type(v) in (int, float) and abs(v) <= MAX_ABS and isfinite(v) for v in values)


def paint_bounds(stroke):
    """Conservative axis-aligned bounds in page points, after applying the CTM."""
    if (not 2 <= len(stroke.points) <= 128 or len(stroke.matrix) != 6 or
            any(len(p) != 2 for p in stroke.points) or stroke.dashed or
            stroke.cap not in CAP or stroke.join not in JOIN or
            not finite_bounded((*stroke.matrix, stroke.width, stroke.miter_limit,
                                *(v for point in stroke.points for v in point))) or
            stroke.width <= 0 or not 1 <= stroke.miter_limit <= 100):
        raise Unqualified("Stroke outside bounded solid open-polyline profile")
    a, b, c, d, e, f = stroke.matrix
    if abs(a*d - b*c) <= 1e-8:
        raise Unqualified("Degenerate or ill-conditioned transform")

    def page(pt):
        x, y = pt
        return a*x+c*y+e, b*x+d*y+f

    radius = stroke.width / 2
    extreme = [float("inf"), float("inf"), float("-inf"), float("-inf")]

    def add(x0, y0, x1, y1):
        extreme[0] = min(extreme[0], x0)
        extreme[1] = min(extreme[1], y0)
        extreme[2] = max(extreme[2], x1)
        extreme[3] = max(extreme[3], y1)

    def disk(pt, rad):
        # The affine image is an ellipse; the row norms bound its axis extrema.
        x, y = page(pt)
        dx, dy = hypot(a, c)*rad, hypot(b, d)*rad
        add(x-dx, y-dy, x+dx, y+dy)

    steps = []
    for start, end in zip(stroke.points, stroke.points[1:]):
        dx, dy = end[0]-start[0], end[1]-start[1]
        length = hypot(dx, dy)
        if length <= 1e-8:
            raise Unqualified("Degenerate segment")
        ux, uy = dx/length, dy/length
        nx, ny = -uy * radius, ux * radius
        steps.append((ux, uy, nx, ny))
        for x, y in (start, end):
            for side in (-1, 1):
                px, py = page((x+side*nx, y+side*ny))
                add(px, py, px, py)

    for pt, (ux, uy, nx, ny), direction in (
        (stroke.points[0], steps[0], -1), (stroke.points[-1], steps[-1], 1)
    ):
        if stroke.cap == "round":
            disk(pt, radius)
        elif stroke.cap == "square":
            for side in (-1, 1):
                px, py = page((pt[0]+direction*radius*ux+side*nx, pt[1]+direction*radius*uy+side*ny))
                add(px, py, px, py)

    # Bevel and round joins lie within the local half-width disk. For a miter
    # use its configured limit as an enclosing radius, not a guessed tip.
    join_radius = radius * (stroke.miter_limit if stroke.join == "miter" else 1)
    for pt in stroke.points[1:-1]:
        disk(pt, join_radius)

    return tuple(nextafter(v, float("-inf") if i < 2 else float("inf"))
                 for i, v in enumerate(extreme))


def classify(stroke, clip):
    if len(clip) != 4 or not finite_bounded(clip) or clip[2] <= clip[0] or clip[3] <= clip[1]:
        raise Unqualified("Expected a finite positive axis-aligned clip rectangle in page space")
    x0, y0, x1, y1 = paint_bounds(stroke)
    clearance = min(x0-clip[0], y0-clip[1], clip[2]-x1, clip[3]-y1)
    return "contained" if clearance > EDGE_GUARD_PT else "retain_clip"


CLIP = (20, 10, 80, 40)
# Expected outcomes independently set from the literal geometry and reference behavior:
# (name, stroke, rectangle, safe to omit under profile, raster changes when clip omitted).
CASES = (
    ("butt-contained", OpenStroke(((30, 25), (70, 25)), 6), CLIP, True, False),
    ("butt-cap-contrast", OpenStroke(((30, 25), (78.5, 25)), 6), CLIP, True, False),
    ("square-cap-crosses", OpenStroke(((30, 25), (78.5, 25)), 6, cap="square"), CLIP, False, True),
    ("round-cap-crosses", OpenStroke(((30, 25), (78.5, 25)), 6, cap="round"), CLIP, False, True),
    ("thick-body-crosses", OpenStroke(((30, 39), (70, 39)), 6), CLIP, False, True),
    ("round-join-contained", OpenStroke(((40, 15), (45, 36), (50, 15)), 4, join="round"), CLIP, True, False),
    ("miter-join-crosses", OpenStroke(((40, 15), (45, 36), (50, 15)), 4), CLIP, False, True),
    ("affine-contained", OpenStroke(((19, 15), (19, 30)), 2, matrix=(2, 0, .75, 1, 0, 0)),
     (20, 10, 65, 40), True, False),
    ("affine-width-crosses", OpenStroke(((19, 15), (19, 30)), 6, matrix=(2, 0, .75, 1, 0, 0)),
     (20, 10, 64, 40), False, True),
    ("near-edge-withheld", OpenStroke(((30, 38.25), (70, 38.25)), 2), CLIP, False, False),
)


def fixture(stroke, clip):
    def op(values, operator):
        return " ".join((*(format(v, ".12g") for v in values), operator))
    commands = ["q"]
    if clip is not None:
        x0, y0, x1, y1 = clip
        commands.extend((op((x0, y0, x1-x0, y1-y0), "re"), "W n"))
    commands.extend((
        op(stroke.matrix, "cm"), op((stroke.width,), "w"), op((CAP[stroke.cap],), "J"),
        op((JOIN[stroke.join],), "j"), op((stroke.miter_limit,), "M"),
        *(op(pt, "m" if i == 0 else "l") for i, pt in enumerate(stroke.points)), "S Q",
    ))
    return make_pdf(("\n".join(commands)+"\n").encode("ascii"), form_resources=False)


def compare_renders(stroke, clip, resolutions=(144, 288)):
    with TemporaryDirectory(prefix="cv2-stroke-") as tmp:
        paths = [Path(tmp, f"fixture-{i}.pdf") for i in range(2)]
        for path, aperture in zip(paths, (clip, None)):
            path.write_bytes(fixture(stroke, aperture))
        result = {}
        for dpi in resolutions:
            rendered, unclipped = [
                subprocess.run(["pdftoppm", "-r", str(dpi), "-gray", "-singlefile", str(path)],
                               capture_output=True, check=True, timeout=20).stdout for path in paths
            ]
            if not (rendered.startswith(b"P5\n") and len(rendered) == len(unclipped)):
                raise ValueError("Unusable independent raster")
            result[dpi] = rendered != unclipped
    return result


def run_witness():
    receipts = []
    for name, stroke, clip, can_omit, expected_delta in CASES:
        outcome = classify(stroke, clip)
        rasters = compare_renders(stroke, clip)
        if (outcome == "contained") != can_omit or any(delta != expected_delta for delta in rasters.values()):
            raise ValueError(f"Unexpected stroke-boundary result: {name}: {outcome}, {rasters}")
        receipts.append({"case": name, "outcome": outcome, "clip_removal_changed_raster": rasters})
    return {"guard_pt": EDGE_GUARD_PT, "cases": receipts, "production_qualified": False}


if __name__ == "__main__":
    print(json.dumps(run_witness(), indent=2))
