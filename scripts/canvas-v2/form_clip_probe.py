"""Read-only feasibility spike for trusted, small synthetic PDF fixtures.

Not a production parser or a fallback for unknown drawing operators.
"""
import argparse
from dataclasses import dataclass, replace
from decimal import Decimal
import hashlib
from io import BytesIO
import json
import math
from pathlib import Path

from pypdf import PdfReader
from pypdf.generic import ContentStream, DictionaryObject, IndirectObject, StreamObject

from fixture import make_pdf

IDENTITY = (1., 0., 0., 1., 0., 0.)
MAX_BYTES = 256_000
MAX_OPERATIONS = 16_000
MAX_DEPTH = 12
MAX_CLIP_SEGMENTS_PER_PAINT = 4096
MAX_SCENE_CLIP_SEGMENTS = 64_000


class Unqualified(ValueError):
    """No complete editable result is available for this input."""


def values(args, count):
    if len(args) != count:
        raise Unqualified("wrong operand count")
    if any(isinstance(x, bool) or not isinstance(x, (int, float)) for x in args):
        raise Unqualified("non-numeric operand")
    out = tuple(float(x) for x in args)
    if any(not math.isfinite(x) or abs(x) > 1e8 for x in out):
        raise Unqualified("numeric limit")
    return out


def compose(parent, local):
    a, b, c, d, e, f = parent
    g, h, i, j, k, l = local
    result = values((a*g+c*h, b*g+d*h, a*i+c*j, b*i+d*j, a*k+c*l+e, b*k+d*l+f), 6)
    a, b, c, d, _, _ = result
    if abs(a*d - b*c) <= 1e-12:
        raise Unqualified("singular or ill-conditioned CTM")
    return result


def xy(matrix, x, y):
    a, b, c, d, e, f = matrix
    return values((a*x+c*y+e, b*x+d*y+f), 2)


def rectangle_path(matrix, x, y, width, height):
    if width == 0 or height == 0:
        raise Unqualified("degenerate clip rectangle")
    corners = tuple(xy(matrix, px, py) for px, py in (
        (x, y), (x + width, y), (x + width, y + height), (x, y + height)
    ))
    return (("m", corners[0]), *(("l", point) for point in corners[1:]), ("h", ()))


def freeze_clip(matrix, path, rule):
    # The entire compound path participates in one fill-rule test. A new
    # intersecting clip is a separate entry, never merged with this one.
    frozen = []
    has_area_candidate = False
    lines = 0
    for kind, args in path:
        if kind == "re":
            frozen.extend(rectangle_path(matrix, *args))
            has_area_candidate = True
            lines = 0
        else:
            frozen.append((kind, tuple(
                coord for x, y in zip(args[::2], args[1::2]) for coord in xy(matrix, x, y)
            )))
            if kind == "m":
                lines = 0
            elif kind == "l":
                lines += 1
                has_area_candidate |= lines >= 2
            elif kind == "c":
                has_area_candidate = True
    if not has_area_candidate:
        raise Unqualified("unsupported empty or single-segment clip")
    return {"rule": rule, "path": tuple(frozen)}


def append_clip(clips, clip):
    result = (*clips, clip)
    if sum(len(part["path"]) for part in result) > MAX_CLIP_SEGMENTS_PER_PAINT:
        raise Unqualified("clip chain segment budget")
    return result


@dataclass(frozen=True)
class State:
    matrix: tuple = IDENTITY
    width: float = 1.
    clips: tuple = ()


def ref_key(ref):
    if not isinstance(ref, IndirectObject):
        raise Unqualified("no stable indirect-object identity")
    return (ref.idnum, ref.generation)


def read_scene(data):
    if len(data) > MAX_BYTES:
        raise Unqualified("fixture exceeds byte limit")
    reader = PdfReader(BytesIO(data), strict=True)
    if reader.is_encrypted or len(reader.pages) != 1:
        raise Unqualified("only one unencrypted synthetic page")
    page = reader.pages[0]
    if (list(page.mediabox) != [0, 0, 200, 150] or page.cropbox != page.mediabox
            or page.rotation != 0 or page.user_unit != 1
            or any(tag in page for tag in ("/Group", "/Annots"))):
        raise Unqualified("page boxes, rotation, group, annotations or unit outside this fixture profile")
    paints = []
    remaining = MAX_OPERATIONS
    scene_clip_segments = 0

    def walk(ref, resources, state, chain, active):
        nonlocal remaining, scene_clip_segments
        key = ref_key(ref)
        if key in active or len(active) >= MAX_DEPTH:
            raise Unqualified("recursive or overly deep Form")
        stream = ref.get_object()
        if not isinstance(stream, StreamObject) or "/Filter" in stream or len(stream.get_data()) > MAX_BYTES:
            raise Unqualified("only bounded, uncompressed fixture streams")
        stack, path = [], []
        cursor_open, pending_clip = False, None
        for ordinal, (args, op) in enumerate(ContentStream(stream, reader).operations):
            remaining -= 1
            if remaining < 0:
                raise Unqualified("operation budget")
            if pending_clip is not None and op != b"n":
                raise Unqualified("only W/W* followed by n is qualified")
            if op in (b"q", b"Q", b"cm", b"w", b"Do") and path:
                raise Unqualified("graphics-state change within a path")
            if op in (b"q", b"Q", b"S", b"n", b"W", b"W*", b"h"):
                values(args, 0)
            if op == b"q":
                if len(stack) >= MAX_DEPTH:
                    raise Unqualified("graphics-state stack budget")
                stack.append(state)
            elif op == b"Q":
                if not stack:
                    raise Unqualified("unbalanced graphics-state restore")
                state = stack.pop()
            elif op == b"cm":
                state = replace(state, matrix=compose(state.matrix, values(args, 6)))
            elif op == b"w":
                width, = values(args, 1)
                if width <= 0:
                    raise Unqualified("hairline or invalid stroke width")
                state = replace(state, width=width)
            elif op in (b"m", b"l", b"c", b"h", b"re"):
                if op in (b"l", b"c", b"h") and not cursor_open:
                    raise Unqualified("path segment before move")
                path.append((op.decode(), values(args, {b"m":2,b"l":2,b"c":6,b"h":0,b"re":4}[op])))
                cursor_open = True
            elif op in (b"W", b"W*"):
                pending_clip = freeze_clip(state.matrix, path, op.decode())
            elif op == b"n":
                if pending_clip is not None:
                    state = replace(state, clips=append_clip(state.clips, pending_clip))
                path, cursor_open, pending_clip = [], False, None
            elif op == b"S":
                if not path:
                    raise Unqualified("stroke without path")
                scene_clip_segments += sum(len(clip["path"]) for clip in state.clips)
                if scene_clip_segments > MAX_SCENE_CLIP_SEGMENTS:
                    raise Unqualified("scene clip expansion budget")
                paints.append({"stream": key, "ordinal": ordinal, "invocations": chain,
                               "matrix": state.matrix, "width": state.width, "clips": state.clips,
                               "path": tuple(path)})
                path, cursor_open = [], False
            elif op == b"Do":
                if len(args) != 1 or not isinstance(resources, DictionaryObject):
                    raise Unqualified("unresolved Form resource")
                try:
                    child_ref = resources["/XObject"].raw_get(args[0])
                    child = child_ref.get_object()
                except (AttributeError, KeyError, TypeError) as err:
                    raise Unqualified("unresolved Form resource") from err
                if (not isinstance(child, StreamObject) or child.get("/Subtype") != "/Form"
                        or "/Group" in child or "/OC" in child or "/Ref" in child
                        or "/Resources" not in child or child.get("/FormType", 1) != 1):
                    raise Unqualified("nonlocal or unsupported Form semantics")
                child_matrix = compose(state.matrix, values(child.get("/Matrix", IDENTITY), 6))
                x0, y0, x1, y1 = values(child.get("/BBox", ()), 4)
                if x1 <= x0 or y1 <= y0:
                    raise Unqualified("invalid Form BBox")
                bbox_clip = freeze_clip(child_matrix, [("re", (x0, y0, x1-x0, y1-y0))], "W")
                child_state = replace(state, matrix=child_matrix,
                                      clips=append_clip(state.clips, bbox_clip))
                walk(child_ref, child["/Resources"], child_state,
                     chain + ((key, ordinal, ref_key(child_ref)),), active + (key,))
            else:
                raise Unqualified(f"unsupported operator {op.decode(errors='replace')}")
        if stack or path or pending_clip is not None:
            raise Unqualified("unclosed graphics state or unterminated path")

    walk(page.raw_get("/Contents"), page.get("/Resources"), State(), (), ())
    return {"source": hashlib.sha256(data).hexdigest(), "page": ref_key(page.indirect_reference),
            "paint": paints}


def render_projection(scene):
    """Emit standalone synthetic geometry projection; no source stream is copied."""
    def op(nums, name):
        return (" ".join(format(Decimal(str(x)), "f") for x in nums) + " " + name).strip()
    commands = []
    for paint in scene["paint"]:
        commands.append("q")
        for clip in paint["clips"]:
            commands.extend(op(nums, kind) for kind, nums in clip["path"])
            commands.append(clip["rule"] + " n")
        commands.extend((op(paint["matrix"], "cm"), op((paint["width"],), "w")))
        commands.extend(op(nums, kind) for kind, nums in paint["path"])
        commands.append("S Q")
    return make_pdf(("\n".join(commands) + "\n").encode("ascii"), form_resources=False)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("source", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    with args.source.open("rb") as file:
        scene = read_scene(file.read(MAX_BYTES + 1))
    projection = render_projection(scene)
    if args.output.resolve() == args.source.resolve() or args.output.exists():
        raise Unqualified("projection requires a fresh destination")
    with args.output.open("xb") as file:
        file.write(projection)
    print(json.dumps(scene, indent=2))


if __name__ == "__main__":
    main()
