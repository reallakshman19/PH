"""Canvas V2 feasibility fixture. Writes a PDF and independently specified truth.

Not a general PDF encoder, parser, or product extraction path.
Run: python scripts/canvas-v2/fixture.py /tmp/canvas-v2-oracle
"""
import hashlib
import json
import sys
from pathlib import Path

# PDF user space, bottom left. Expected rows below are authored separately.
PAGE = b"""1 w
20 20 m 80 20 l S
30 40 m 45 95 75 95 90 40 c S
110 20 m 125 20 l 125 34 l h S
q 130 50 30 20 re W n 105 60 m 185 60 l S Q
q 2 0 0 2 20 105 cm /Stamp Do Q
q 1 0 0 1 100 110 cm /Stamp Do Q
"""
FORM = b"0 0 m 10 0 l S\n"
TRUTH = [
    {"key": "page-content:0", "kind": "line", "values": [20, 20, 80, 20]},
    {"key": "page-content:1", "kind": "cubic", "values": [30, 40, 45, 95, 75, 95, 90, 40]},
    {"key": "page-content:2", "kind": "closed-path", "values": [110, 20, 125, 20, 125, 34]},
    {"key": "page-content:3", "kind": "clipped-line", "values": [105, 60, 185, 60, 130, 50, 30, 20]},
    {"key": "page-content:4/Stamp:0", "kind": "line", "values": [26, 113, 46, 113]},
    {"key": "page-content:5/Stamp:0", "kind": "line", "values": [103, 114, 113, 114]},
]
# A white point outside the clip proves that preserving the line alone is not enough.
PIXELS = [
    {"name": "line", "pdf": [48, 20], "ink": True},
    {"name": "cubic midpoint", "pdf": [60, 81.25], "ink": True},
    {"name": "cubic chord is not drawn", "pdf": [60, 40], "ink": False},
    {"name": "explicit closure", "pdf": [117.5, 27], "ink": True},
    {"name": "inside clip", "pdf": [145, 60], "ink": True},
    {"name": "outside clip", "pdf": [170, 60], "ink": False},
    {"name": "first Form occurrence", "pdf": [35, 113], "ink": True},
    {"name": "second Form occurrence", "pdf": [108, 114], "ink": True},
]

def stream(content, dictionary=b""):
    return b"<< /Length %d %s >>\nstream\n" % (len(content), dictionary) + content + b"endstream"

def make_pdf(page=PAGE, *, form_resources=True, form=FORM, extra_form=None):
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Contents 4 0 R"
         + (b" /Resources << /XObject << /Stamp 5 0 R >> >>" if form_resources else b" /Resources << >>")
         + b" >>"),
        stream(page),
    ]
    if form_resources:
        resources = b"<< /XObject << /Inner 6 0 R >> >>" if extra_form else b"<< >>"
        objects.append(stream(form, b"/Type /XObject /Subtype /Form /BBox [-1 -1 11 1] /Matrix [1 0 0 1 3 4] /Resources " + resources))
    if extra_form:
        objects.append(stream(*extra_form))
    return encode_objects(objects)


def encode_objects(objects):
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for n, content in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf.extend(b"%d 0 obj\n" % n + content + b"\nendobj\n")
    xref = len(pdf)
    pdf.extend(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1))
    for offset in offsets:
        pdf.extend(b"%010d 00000 n \n" % offset)
    pdf.extend(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref))
    return bytes(pdf)

def main(path):
    path.mkdir(parents=True, exist_ok=True)
    pdf = make_pdf()
    (path / "source.pdf").write_bytes(pdf)
    # 2,505 independent horizontal strokes, not connected and longer than defaults.
    dense = b"".join(b"%d %d m %d %d l S\n" % (x, y, x + 3, y)
                     for i in range(2505)
                     for x, y in [(5 + (i % 30) * 6, 5 + (i // 30))])
    (path / "dense.pdf").write_bytes(make_pdf(dense))
    expected = {
        "sha256": hashlib.sha256(pdf).hexdigest(),
        "scope": "One synthetic B01–B04 slice; not full coverage",
        "units": "PDF physical points at UserUnit 1",
        "pageSize": [200, 150],
        "occurrences": TRUTH,
        "visualProbes": PIXELS,
    }
    (path / "expected.json").write_text(json.dumps(expected, indent=2) + "\n", encoding="utf-8")

if __name__ == "__main__":
    main(Path(sys.argv[1]))
