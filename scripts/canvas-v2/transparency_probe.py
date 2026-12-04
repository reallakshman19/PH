"""Controlled B06 probe: opacity belongs to the group, not each child."""
from dataclasses import dataclass, replace
from decimal import Decimal
import hashlib
from io import BytesIO

from pypdf import PdfReader
from pypdf.generic import BooleanObject, DictionaryObject

from fixture import encode_objects, stream
from form_clip_probe import IDENTITY, Unqualified, ref_key, values
from glyph_probe import LIMIT, read_operations


@dataclass(frozen=True)
class State:
    color: tuple | None = None
    alpha: float = 1.


def flag(dictionary, key):
    val = dictionary.get(key)
    if val is None:
        return False
    if not isinstance(val, BooleanObject):
        raise Unqualified("malformed transparency flag")
    return val.value


def alpha_value(resources, name):
    gs = resources["/ExtGState"][name]
    if not isinstance(gs, DictionaryObject):
        raise Unqualified("invalid graphics state resource")
    if gs.get("/SMask", "/None") != "/None":
        raise Unqualified("soft mask requires reference-only handling")
    if gs.get("/BM", "/Normal") != "/Normal":
        raise Unqualified("unsupported blend mode")
    if set(gs) - {"/Type", "/ca", "/SMask", "/BM"}:
        raise Unqualified("unsupported graphics state property")
    alpha, = values((gs["/ca"],), 1)
    if not 0 <= alpha <= 1:
        raise Unqualified("invalid opacity")
    return alpha


def _read_scene(data):
    if len(data) > LIMIT:
        raise Unqualified("fixture byte limit")
    reader = PdfReader(BytesIO(data), strict=True)
    if reader.is_encrypted or len(reader.pages) != 1:
        raise Unqualified("only one unencrypted fixture page")
    page = reader.pages[0]
    if (list(page.mediabox) != [0,0,200,150] or page.cropbox != page.mediabox or page.rotation != 0
            or page.user_unit != 1 or any(tag in page for tag in ("/Group", "/Annots"))):
        raise Unqualified("unsupported page state")
    remaining = 512

    def walk(ref, resources, in_group=False):
        nonlocal remaining
        if not isinstance(resources, DictionaryObject) or set(resources) - {"/ExtGState", "/XObject"}:
            raise Unqualified("only explicit fixture resources and device colors")
        key, ops = read_operations(ref, reader)
        remaining -= len(ops)
        if remaining < 0:
            raise Unqualified("operator budget")
        state, stack, paints, rect = State(), [], [], None
        for ordinal, (args, op) in enumerate(ops):
            if rect is not None and op != b"f":
                raise Unqualified("only direct rectangle fills")
            if op == b"q":
                values(args, 0)
                if len(stack) >= 12:
                    raise Unqualified("graphics state budget")
                stack.append(state)
            elif op == b"Q":
                values(args, 0)
                if not stack:
                    raise Unqualified("unbalanced graphics state")
                state = stack.pop()
            elif op == b"rg":
                color = values(args, 3)
                if not all(0 <= c <= 1 for c in color):
                    raise Unqualified("out-of-range color")
                state = replace(state, color=color)
            elif op == b"gs" and len(args) == 1 and not in_group:
                state = replace(state, alpha=alpha_value(resources, args[0]))
            elif op == b"re":
                rect = values(args, 4)
                if rect[2] <= 0 or rect[3] <= 0:
                    raise Unqualified("unsupported rectangle size")
            elif op == b"f" and rect is not None and state.color is not None:
                values(args, 0)
                paints.append({"kind":"rect", "stream":key, "ordinal":ordinal, "rect":rect,
                               "alpha":state.alpha, "color":state.color})
                rect = None
            elif op == b"Do" and len(args) == 1 and not in_group:
                child_ref = resources["/XObject"].raw_get(args[0])
                child = child_ref.get_object()
                if (child.get("/Subtype") != "/Form" or child.get("/FormType", 1) != 1
                        or any(tag in child for tag in ("/OC", "/Ref"))
                        or values(child.get("/Matrix", IDENTITY), 6) != IDENTITY):
                    raise Unqualified("unsupported Form placement")
                group = child["/Group"]
                if (not isinstance(group, DictionaryObject) or set(group) - {"/Type", "/S", "/CS", "/I", "/K"}
                        or group.get("/S") != "/Transparency" or group.get("/CS") != "/DeviceRGB"):
                    raise Unqualified("unsupported transparency group color space")
                if not flag(group, "/I"):
                    raise Unqualified("non-isolated group needs backdrop; reference only")
                if flag(group, "/K"):
                    raise Unqualified("knockout group requires reference-only handling")
                x0, y0, x1, y1 = bbox = values(child["/BBox"], 4)
                if x1 <= x0 or y1 <= y0:
                    raise Unqualified("unsupported group BBox")
                children = walk(child_ref, child["/Resources"], True)
                if not children:
                    raise Unqualified("empty group")
                paints.append({"kind":"group", "stream":key, "ordinal":ordinal,
                               "form":ref_key(child_ref), "alpha":state.alpha,
                               "isolated":True, "knockout":False, "space":"DeviceRGB",
                               "bbox":bbox, "children":children})
            else:
                raise Unqualified(f"unsupported paint operator {op.decode(errors='replace')}")
        if rect is not None or stack:
            raise Unqualified("unfinished graphics state or rectangle")
        return paints

    paints = walk(page.raw_get("/Contents"), page["/Resources"])
    if not paints:
        raise Unqualified("empty scene")
    return {"source":hashlib.sha256(data).hexdigest(), "page":ref_key(page.indirect_reference), "paints":paints}


def read_scene(data):
    try:
        return _read_scene(data)
    except (AttributeError, KeyError, TypeError, IndexError) as err:
        raise Unqualified("malformed transparency resource") from err


def render_projection(scene):
    """Rebuild a PDF from scene primitives; no input stream is replayed."""
    def number(v):
        return format(Decimal(str(v)), "f").encode("ascii")

    def numbers(vals):
        return b" ".join(number(v) for v in vals)

    def draw(paint, gs=b""):
        return b"q " + gs + numbers(paint["color"]) + b" rg " + numbers(paint["rect"]) + b" re f Q\n"

    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        None, None,
    ]
    commands, states, forms = [], [], []
    for i, paint in enumerate(scene["paints"]):
        name = b"/A%d" % i
        states.append(b"%s %d 0 R" % (name, len(objects)+1))
        objects.append(b"<< /Type /ExtGState /ca " + number(paint["alpha"]) + b" >>")
        gs = name + b" gs "
        if paint["kind"] == "rect":
            commands.append(draw(paint, gs))
        else:
            form = b"/P%d" % i
            forms.append(b"%s %d 0 R" % (form, len(objects)+1))
            objects.append(stream(b"".join(draw(child) for child in paint["children"]),
                                  b"/Type /XObject /Subtype /Form /Resources << >> /BBox ["
                                  + numbers(paint["bbox"]) + b"] "
                                  b"/Group << /S /Transparency /CS /DeviceRGB /I true /K false >>"))
            commands.append(b"q " + gs + form + b" Do Q\n")
    objects[2] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Contents 4 0 R "
                  b"/Resources << /ExtGState << " + b" ".join(states) + b" >> /XObject << "
                  + b" ".join(forms) + b" >> >> >>")
    objects[3] = stream(b"".join(commands))
    return encode_objects(objects)
