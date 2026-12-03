"""Exact ledger comparison and Poppler visual probes for the synthetic fixture."""
from collections import Counter
from pathlib import Path
import argparse
import hashlib
import json
import math
import subprocess

def compare(expected, actual, tolerance=0.01):
    expected_by_key = {r["key"]: r for r in expected}
    if len(expected_by_key) != len(expected):
        raise ValueError("truth contains duplicate occurrence keys")
    counts = Counter(r["key"] for r in actual)
    findings = {
        "missing": sorted(expected_by_key.keys() - counts.keys()),
        "unexpected": sorted(counts.keys() - expected_by_key.keys()),
        "duplicated": sorted(k for k, n in counts.items() if n != 1),
        "substituted": [],
    }
    for row in actual:
        wanted = expected_by_key.get(row["key"])
        if wanted is None:
            continue
        points = row["values"]
        if (row["kind"] != wanted["kind"] or len(points) != len(wanted["values"])
                or any(type(p) not in (int, float) or not math.isfinite(p)
                       or abs(p - q) > tolerance for p, q in zip(points, wanted["values"]))):
            findings["substituted"].append(row["key"])
    findings["substituted"] = sorted(set(findings["substituted"]))
    return findings

def visual_probes(root, spec):
    dpi = 288
    result = subprocess.run(["pdftoppm", "-r", str(dpi), "-gray", "-singlefile",
                             str(root / "source.pdf")], check=True, capture_output=True)
    fmt, dims, limit, data = result.stdout.split(b"\n", 3)
    width, height = map(int, dims.split())
    assert fmt == b"P5" and limit == b"255" and len(data) == width * height
    scale = dpi / 72
    assert [width, height] == [round(x * scale) for x in spec["pageSize"]]
    probes = {}
    for point in spec["visualProbes"]:
        x, y = point["pdf"]
        col, row = round(x * scale), height - 1 - round(y * scale)
        lo = min(data[i * width + j] for i in range(row - 1, row + 2)
                 for j in range(col - 1, col + 2))
        probes[point["name"]] = {"darkest": lo, "passed": (lo < 128) == point["ink"]}
    (root / "source-reference.pgm").write_bytes(result.stdout)
    return probes

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("fixture", type=Path)
    ap.add_argument("--observed", type=Path)
    args = ap.parse_args()
    spec = json.loads((args.fixture / "expected.json").read_text(encoding="utf-8"))
    assert hashlib.sha256((args.fixture / "source.pdf").read_bytes()).hexdigest() == spec["sha256"]
    probes = visual_probes(args.fixture, spec)
    result = {"visual": probes}
    if args.observed:
        result["ledger"] = compare(spec["occurrences"], json.loads(args.observed.read_text(encoding="utf-8")))
    print(json.dumps(result, indent=2))
    return int(not all(p["passed"] for p in probes.values()) or any(result.get("ledger", {}).values()))

if __name__ == "__main__":
    raise SystemExit(main())
