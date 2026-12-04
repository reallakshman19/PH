"""Read-only, aggregate-only inventory for small, approved PDF drawing extracts.

This is not a renderer, occurrence reconciler, or promise of editable coverage.
Results inventory syntax and context; optional-content visibility is not resolved.
"""
import argparse
from collections import Counter
from hashlib import sha256
from io import BytesIO
import json
import logging
import re
import warnings

import pypdf
from pypdf.generic import ArrayObject, ContentStream, DictionaryObject, IndirectObject

FILE_LIMIT = 8 * 2**20
EXPANDED_LIMIT = 48 * 2**20
OP_LIMIT = 1_200_000
PAINT = {b"S", b"s", b"f", b"F", b"f*", b"B", b"B*", b"b", b"b*"}
SHOW = {b"Tj", b"TJ", b"'", b'"'}
FONTS = {"/Type0", "/Type1", "/MMType1", "/TrueType", "/Type3"}


def inventory(data):
    if len(data) > FILE_LIMIT:
        raise ValueError("Input exceeds inventory size limit")
    doc = pypdf.PdfReader(BytesIO(data), strict=True)
    if doc.is_encrypted or not 1 <= len(doc.pages) <= 5:
        raise ValueError("Requires an unencrypted extract of at most five pages")
    summaries = []
    for page in doc.pages:
        c = Counter()
        content = page.get("/Contents")
        obj = content.get_object() if content is not None else None
        c["content_streams"] = len(obj) if isinstance(obj, ArrayObject) else int(obj is not None)
        c["distinct_cropbox"] = int(page.cropbox != page.mediabox)
        c["rotated_page"] = int(page.rotation % 360 != 0)
        c["page_transparency_group"] = int(isinstance(page.get("/Group"), DictionaryObject)
                                           and page["/Group"].get("/S") == "/Transparency")
        expanded_bytes = 0

        def walk(stream, resources, initial, active=()):
            nonlocal expanded_bytes
            if len(active) > 12:
                raise ValueError("Form recursion budget exceeded")
            parsed = ContentStream(stream, doc)
            expanded_bytes += len(parsed.get_data())
            if expanded_bytes > EXPANDED_LIMIT:
                raise ValueError("Expanded content budget exceeded")
            clip_depth, font = initial
            stack = []
            pending_clip = False
            for args, op in parsed.operations:
                c["operators"] += 1
                if c["operators"] > OP_LIMIT:
                    raise ValueError("Operator budget exceeded")
                if op == b"q":
                    stack.append((clip_depth, font))
                elif op == b"Q":
                    if not stack:
                        raise ValueError("Unbalanced graphics-state restore")
                    clip_depth, font = stack.pop()
                elif op in {b"W", b"W*"}:
                    c["even_odd_clip_ops" if op == b"W*" else "nonzero_clip_ops"] += 1
                    pending_clip = True
                elif op in PAINT or op == b"n":
                    if op in PAINT:
                        c["vector_paints"] += 1
                        c["vector_paints_in_form"] += int(bool(active))
                        c["vector_paints_with_explicit_clip"] += int(bool(clip_depth))
                        c["even_odd_vector_paints"] += int(op.endswith(b"*"))
                    if pending_clip:
                        clip_depth += 1
                        pending_clip = False
                elif op == b"cm":
                    c["matrix_ops"] += 1
                elif op == b"c" or op == b"v" or op == b"y":
                    c["cubic_ops"] += 1
                elif op == b"Tf":
                    resource = resources.get("/Font", {}).get(args[0])
                    definition = resource.get_object() if resource is not None else {}
                    subtype = str(definition.get("/Subtype", ""))
                    font = (subtype.lstrip("/") if subtype in FONTS else "other",
                            "/ToUnicode" in definition)
                elif op in SHOW:
                    c["text_show_ops"] += 1
                    subtype, has_map = font if font else ("unresolved", False)
                    c[f"text_show_font_{subtype}"] += 1
                    c["text_show_without_ToUnicode"] += int(not has_map)
                    c["text_show_with_explicit_clip"] += int(bool(clip_depth))
                elif op == b"gs":
                    c["graphics_state_resource_ops"] += 1
                    resource = resources.get("/ExtGState", {}).get(args[0])
                    settings = resource.get_object() if resource is not None else {}
                    if resource is None:
                        c["unresolved_graphics_state_ops"] += 1
                    c["soft_mask_activations"] += int(settings.get("/SMask", "/None") != "/None")
                    c["non_normal_blend_activations"] += int(settings.get("/BM", "/Normal") not in ("/Normal", "/Compatible"))
                    c["nonopaque_alpha_activations"] += int(any(
                        k in settings and float(settings[k]) < 1 for k in ("/CA", "/ca")))
                elif op in {b"BDC", b"BMC"} and args and args[0] == "/OC":
                    c["optional_content_scope_starts"] += 1
                elif op == b"sh":
                    c["shading_paint_ops"] += 1
                elif op == b"INLINE IMAGE":
                    c["inline_image_ops"] += 1
                elif op == b"Do":
                    resource = resources.get("/XObject", {}).get(args[0])
                    if resource is None:
                        c["unresolved_xobject_ops"] += 1
                        continue
                    child = resource.get_object()
                    subtype = child.get("/Subtype")
                    if subtype == "/Image":
                        c["image_xobject_invocations"] += 1
                    elif subtype == "/Form":
                        c["form_invocations"] += 1
                        c["nonidentity_form_invocations"] += int(tuple(child.get("/Matrix", [1, 0, 0, 1, 0, 0]))
                                                              != (1, 0, 0, 1, 0, 0))
                        group = child.get("/Group")
                        c["transparency_form_invocations"] += int(
                            isinstance(group, DictionaryObject) and group.get("/S") == "/Transparency")
                        key = (resource.idnum, resource.generation) if isinstance(resource, IndirectObject) else id(child)
                        if key in active:
                            raise ValueError("Recursive Form invocation")
                        walk(child, child.get("/Resources", resources), (clip_depth, font), active + (key,))
                    else:
                        c["other_xobject_ops"] += 1
            if stack or pending_clip:
                raise ValueError("Unclosed graphics state or clip")

        if obj is not None:
            walk(obj, page.get("/Resources", {}), (0, None))
        summaries.append(dict(sorted(c.items())))
    return {"parser": pypdf.__version__, "sheets": summaries,
            "reference_only_fallback_qualified": False, "identity_reconciliation_performed": False}


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("file")
    cli.add_argument("expected_sha256")
    args = cli.parse_args()
    if not re.fullmatch("[a-f0-9]{64}", args.expected_sha256):
        cli.error("Provide the approved input's pinned SHA-256")
    try:
        with open(args.file, "rb") as handle:
            data = handle.read(FILE_LIMIT + 1)
        if len(data) > FILE_LIMIT or sha256(data).hexdigest() != args.expected_sha256:
            raise ValueError("Source size or identity mismatch")
        # Keep parser diagnostics private too: warnings can contain resource names.
        parser_log = logging.getLogger("pypdf")
        parser_log.addHandler(logging.NullHandler())
        parser_log.propagate = False
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            result = inventory(data)
        with open(args.file, "rb") as handle:
            current = handle.read(FILE_LIMIT + 1)
        if data != current:
            raise ValueError("Source changed during inventory")
    except Exception:
        cli.exit(1, "Inventory refused: source, parse state, or configured budget could not be verified.\n")
    result["source_unchanged"] = True
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
