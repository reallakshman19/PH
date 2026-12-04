"""Fixture-only source-to-preview occurrence ledger. No inferred identity or fallback."""
from collections import Counter, defaultdict
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import subprocess
import tempfile

from fixture import make_pdf
from form_clip_probe import read_scene, render_projection, xy

CONTENTS = b"""0.25 w
q 2 0 1 3 10 20 cm 5 5 m 15 5 l S Q
20 20 m 20.375 20 l S
20 45 m 45 45 l S
20 45 m 45 45 l S
q 60 50 20 20 re W n 45 60 m 95 60 l S Q
q 1 0 0 1 20 105 cm /Stamp Do Q
q 0 2 -2 0 100 100 cm /Stamp Do Q
"""


def directed_line(x0, y0, x1, y1):
    return (("m", x0, y0), ("l", x1, y1))


# Independently calculated, including the Form's own (+3,+4) translation
# before the invoking CTM. The clip on stroke 22 leaves x=60..80 visible.
TRUTH = [
    ((4, 0), 5, (), False, directed_line(25, 115, 45, 115)),
    ((4, 0), 9, (), False, directed_line(20, 130, 20.375, 130)),
    ((4, 0), 12, (), False, directed_line(20, 105, 45, 105)),
    ((4, 0), 15, (), False, directed_line(20, 105, 45, 105)),
    ((4, 0), 22, (), True, directed_line(45, 90, 95, 90)),
    ((5, 0), 2, (((4, 0), 26, (5, 0)),), True, directed_line(23, 41, 33, 41)),
    ((5, 0), 2, (((4, 0), 30, (5, 0)),), True, directed_line(92, 44, 92, 24)),
]


def source_rows(scene):
    if scene["page"] != (3, 0):
        raise ValueError("Unexpected source page identity")
    actual = []
    for p in scene["paint"]:
        path = []
        for op, coords in p["path"]:
            flat = []
            for x, y in zip(coords[::2], coords[1::2]):
                px, py = xy(p["matrix"], x, y)
                flat.extend((px, 150 - py))
            path.append((op, *flat))
        actual.append((p["stream"], p["ordinal"], p["invocations"], bool(p["clips"]), tuple(path)))
    if actual != TRUTH:
        raise ValueError("Resource-walk observation disagrees with the independent fixture truth")
    return [{"id": (scene["page"], stream, ordinal, calls), "paint": "stroke",
             "requires_clip": clip, "path": path} for stream, ordinal, calls, clip, path in actual]


def signature(row):
    arity = {"m": 2, "l": 2, "c": 6, "h": 0}
    result = []
    for cmd, *coords in row["path"]:
        if arity.get(cmd) != len(coords) or any(
                isinstance(v, bool) or not isinstance(v, (float, int)) or not math.isfinite(v)
                for v in coords):
            raise ValueError("Invalid or unsupported path command")
        result.append((cmd, *coords))
    if not result or result[0][0] != "m":
        raise ValueError("Path has no initial move")
    return row["paint"], tuple(result)


def compare(source, preview):
    """Bucket exact directed geometry only; a bucket is not a source identifier."""
    if len({r["id"] for r in source}) != len(source) or len({r["id"] for r in preview}) != len(preview):
        raise ValueError("Duplicate occurrence identifier")
    sources, observations = defaultdict(list), defaultdict(list)
    for i, row in enumerate(source):
        sources[signature(row)].append(i)
    for i, row in enumerate(preview):
        observations[signature(row)].append(i)
    by_source_index = {}
    ambiguous_groups = []
    addressed = set()
    for key, indexes in sources.items():
        candidates = observations[key]
        addressed.update(candidates)
        ambiguity = None
        if candidates and (len(candidates) != 1 or len(indexes) != 1):
            ambiguity = len(ambiguous_groups) + 1
            ambiguous_groups.append({
                "group": ambiguity,
                "sources": [source[i]["id"] for i in indexes],
                "candidates": [preview[i]["id"] for i in candidates],
            })
        for i in indexes:
            record = {"source": source[i]["id"]}
            if not candidates:
                record["status"] = "unmatched"
            elif ambiguity is not None:
                record.update(status="ambiguous", group=ambiguity)
            else:
                status = "clip_unverified" if source[i]["requires_clip"] else "geometry_only"
                record.update(status=status, candidate=preview[candidates[0]]["id"],
                              observation_index=candidates[0])
            by_source_index[i] = record
    ledger = [by_source_index[i] for i in range(len(source))]
    linked_order = [row.pop("observation_index") for row in ledger if "observation_index" in row]
    unmatched_preview = [row["id"] for i, row in enumerate(preview) if i not in addressed]
    return {
        "source_count": len(source), "preview_count": len(preview),
        "states": dict(Counter(row["status"] for row in ledger)), "rows": ledger,
        "ambiguous_groups": ambiguous_groups,
        "unmatched_preview": unmatched_preview, "unique_geometry_candidates": len(linked_order),
        "unique_candidate_subset_order_matches": linked_order == sorted(linked_order),
        "editable_paint_qualified": False,
    }


def main():
    base = Path(__file__).resolve().parents[2]
    source = make_pdf(CONTENTS)
    digest = hashlib.sha256(source).hexdigest()
    scene = read_scene(source)
    expected = source_rows(scene)
    with tempfile.TemporaryDirectory(prefix="canvas-v2-occurrence-") as scratch:
        source_path = Path(scratch, "fixture.pdf")
        projection_path = Path(scratch, "structural-projection.pdf")
        source_path.write_bytes(source)
        projection_path.write_bytes(render_projection(scene))
        raw = subprocess.run(["node", str(base / "scripts/canvas-v2/run-probe.mjs"),
                              "--occurrence-paths", str(source_path), digest],
                             check=True, stdout=subprocess.PIPE)
        observed = json.loads(raw.stdout)
        if observed["digest"] != digest or hashlib.sha256(source_path.read_bytes()).hexdigest() != digest:
            raise ValueError("Fixture identity mismatch")
        # Validate the bounded structural projection, not the editable CAD preview.
        # Remove only the explicit clip, preserving counts, geometry, and Form bounds.
        no_clip = deepcopy(scene)
        no_clip["paint"][4]["clips"] = ()
        no_clip_path = Path(scratch, "projection-no-explicit-clip.pdf")
        no_clip_path.write_bytes(render_projection(no_clip))
        for dpi in (144, 288):
            ref, structural, altered = [
                subprocess.run(["pdftoppm", "-r", str(dpi), "-gray", "-singlefile", str(p)],
                               check=True, stdout=subprocess.PIPE).stdout
                for p in (source_path, projection_path, no_clip_path)
            ]
            if not ref or ref != structural or ref == altered:
                raise ValueError(f"Structural projection or no-clip control failed at {dpi} DPI")
    result = compare(expected, observed["paths"])
    short = [20, 130, 20.375, 130]
    if (short not in observed["extractedLinePoints"] or short in observed["editableLinePoints"]
            or observed["outside"] != 0
            or result["source_count"] != 7 or result["preview_count"] != 7
            or result["states"] != {"geometry_only": 2, "ambiguous": 2, "clip_unverified": 1, "unmatched": 2}
            or len(result["unmatched_preview"]) != 2 or not result["unique_candidate_subset_order_matches"]):
        raise ValueError(f"Baseline discrepancy differs from its controlled witness: {result}")
    print(json.dumps({
        "fixture_sha256": digest, "pdfjs": observed["pdfjs"], "space": observed["space"],
        "preview": result, "unmatched_preview_paths": [
            r for r in observed["paths"] if r["id"] in result["unmatched_preview"]
        ],
        "structural_projection_reference_dpi": [144, 288], "clip_removal_changed_reference_at_both_dpi": True,
        "short_stroke_pdf_points": 0.375, "short_stroke_extracted_with_0_25_pt_floor": True,
        "short_stroke_in_editable_port": False,
    }, indent=2))


if __name__ == "__main__":
    main()
