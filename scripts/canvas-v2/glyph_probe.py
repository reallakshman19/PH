"""Controlled B05 Type 3 witness. Painted glyphs are not inferred Unicode text."""
from decimal import Decimal
import hashlib
from io import BytesIO

from pypdf import PdfReader
from pypdf.generic import ArrayObject, ByteStringObject, ContentStream, NameObject, StreamObject, TextStringObject

from fixture import make_pdf
from form_clip_probe import IDENTITY, Unqualified, compose, ref_key, values, xy

LIMIT = 64_000
FONT_MATRIX = (.001, 0, 0, .001, 0, 0)


def translate(x, y=0):
    return (1, 0, 0, 1, x, y)


def read_operations(ref, reader):
    key = ref_key(ref)
    obj = ref.get_object()
    if not isinstance(obj, StreamObject) or "/Filter" in obj or len(obj.get_data()) > LIMIT:
        raise Unqualified("only bounded uncompressed streams")
    return key, ContentStream(obj, reader).operations


def read_font(ref, reader):
    key = ref_key(ref)
    font = ref.get_object()
    if (font.get("/Subtype") != "/Type3" or values(font.get("/FontMatrix", ()), 6) != FONT_MATRIX
            or "/ToUnicode" in font or "/BaseEncoding" in font["/Encoding"]
            or font.get("/Resources") != {}):
        raise Unqualified("only explicit fixture Type 3 encoding and default font matrix")
    first, last = int(font["/FirstChar"]), int(font["/LastChar"])
    widths = values(font["/Widths"], last-first+1)
    names, code = {}, -1
    for item in font["/Encoding"]["/Differences"]:
        if isinstance(item, int):
            code = int(item)
        elif isinstance(item, NameObject) and first <= code <= last and code not in names:
            names[code] = item
            code += 1
        else:
            raise Unqualified("unsupported encoding difference")
    glyphs = {}
    for code, name in names.items():
        stream, ops = read_operations(font["/CharProcs"].raw_get(name), reader)
        # Deliberately no general Type 3 interpreter: the fixture uses one ink
        # rectangle per glyph, with an explicit horizontal width and no cache.
        if [op for _, op in ops] != [b"d0", b"re", b"f"]:
            raise Unqualified("unsupported glyph drawing")
        wx, wy = values(ops[0][0], 2)
        x, y, w, h = values(ops[1][0], 4)
        values(ops[2][0], 0)
        if wx != widths[code-first] or wx <= 0 or wy != 0 or w <= 0 or h <= 0:
            raise Unqualified("inconsistent width or glyph geometry")
        glyphs[code] = (name, stream, wx, ((x,y), (x+w,y), (x+w,y+h), (x,y+h)))
    return key, glyphs


def text_codes(token):
    if isinstance(token, TextStringObject):
        return token.original_bytes
    if isinstance(token, ByteStringObject):
        return bytes(token)
    raise Unqualified("text show operand is not a PDF byte string")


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
    stream, ops = read_operations(page.raw_get("/Contents"), reader)
    if len(ops) > 256:
        raise Unqualified("text operator budget")
    result, fonts = [], {}
    matrix, size, tc, tz = IDENTITY, 0, 0, 1
    in_text, font_key, glyphs = False, None, None
    for ordinal, (args, op) in enumerate(ops):
        if op == b"BT" and not in_text:
            values(args, 0)
            matrix, in_text = IDENTITY, True
        elif op == b"ET" and in_text:
            values(args, 0)
            in_text = False
        elif not in_text:
            raise Unqualified("paint outside controlled text object")
        elif op == b"Tf" and len(args) == 2 and isinstance(args[0], NameObject):
            size, = values(args[1:], 1)
            if size <= 0:
                raise Unqualified("unsupported font size")
            ref = page["/Resources"]["/Font"].raw_get(args[0])
            if ref_key(ref) not in fonts:
                fonts[ref_key(ref)] = read_font(ref, reader)
            font_key, glyphs = fonts[ref_key(ref)]
        elif op == b"Tm":
            matrix = compose(IDENTITY, values(args, 6))
        elif op == b"Tc":
            tc, = values(args, 1)
        elif op == b"Tz":
            percent, = values(args, 1)
            if percent <= 0:
                raise Unqualified("unsupported horizontal text scale")
            tz = percent/100
        elif op in (b"Tj", b"TJ") and len(args) == 1 and glyphs is not None:
            if op == b"TJ" and not isinstance(args[0], ArrayObject):
                raise Unqualified("TJ requires an array")
            for item, entry in enumerate(args[0] if op == b"TJ" else args):
                if op == b"TJ" and isinstance(entry, (int, float)):
                    adjustment, = values((entry,), 1)
                    matrix = compose(matrix, translate(-adjustment * size * tz / 1000))
                    continue
                for index, code in enumerate(text_codes(entry)):
                    if code not in glyphs or len(result) >= 512:
                        raise Unqualified("unmapped glyph code or glyph budget")
                    name, proc, wx, rect = glyphs[code]
                    transform = compose(matrix, compose((size*tz,0,0,size,0,0), FONT_MATRIX))
                    advance = (wx * size / 1000 + tc) * tz
                    result.append({"stream":stream, "show":ordinal, "item":item, "index":index,
                                   "code":code, "glyph":name, "font":font_key, "charproc":proc,
                                   "unicode":None, "advance":advance, "origin":xy(matrix,0,0),
                                   "corners":tuple(xy(transform,*point) for point in rect)})
                    matrix = compose(matrix, translate(advance))
        else:
            raise Unqualified(f"unsupported text operator {op.decode(errors='replace')}")
    if in_text or not result:
        raise Unqualified("incomplete or empty text scene")
    return {"source":hashlib.sha256(data).hexdigest(), "page":ref_key(page.indirect_reference), "glyphs":result}


def read_scene(data):
    try:
        return _read_scene(data)
    except (AttributeError, KeyError, TypeError, IndexError) as err:
        raise Unqualified("malformed fixture resource") from err


def render_projection(scene):
    """Draw recovered geometry without PDF font objects or the source page stream."""
    def point(corner):
        return " ".join(format(Decimal(str(coord)), "f") for coord in corner)
    out = []
    for glyph in scene["glyphs"]:
        first, *others = glyph["corners"]
        out.extend([point(first) + " m", *(point(c) + " l" for c in others), "h f"])
    return make_pdf(("\n".join(out) + "\n").encode("ascii"), form_resources=False)
