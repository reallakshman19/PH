# R03 A02: fixed Windows crop, operator reconciliation

**Disposition: geometry-only match on this crop; retain reference-only.** This
read-only implementation-team check supersedes the real PDF.js "not run" line
in [the first crop pass](R03-REAL-SLICE.md). Same pinned Windows source, page,
predeclared crop, annotation exclusion and 0.01 pt admission threshold. No
source bytes, identifiers, coordinates, text, or images were transferred.

## Why the first comparison missed one paint

The previously unmatched source paint is a four-segment stroke whose last
point returns explicitly to its first. It has no close-path operator. MuPDF
represented it as one quadrilateral, not four line records. After expanding
those four edges for diagnostics, the bounding boxes and one-to-one edge
geometry agree within 0.00006104 pt. The quadrilateral's order is reversed:
cyclic alignment in the same direction misses by 27.71 pt, while reversed
cyclic alignment agrees within 0.00006104 pt. This explains the first
comparator's representation mismatch. It does **not** establish directed
paint equivalence or replace the raw open-versus-close semantics.

The stroke crosses the fixed crop. A MuPDF no-op rewrite changed no RGB
pixels; suppressing only this stroke changed 501 pixels at 144 DPI and
1,262 at 288 DPI. It is visible content, not safe to omit.

## Pinned PDF.js on Windows

Used the owner's existing local installation of PDF.js **5.6.205** with Node
**22.23.2**, read-only, and the same raw structural reference from pypdf
**6.21.4**. The PDF.js legacy module ran through its Node host, **not** the
in-app browser. The two local processes compared only in memory; no new
scratch or dependencies were written to either drive. MuPDF **1.26.7**
provided the independent geometric encoding diagnosis and raster controls.

Compared the annotation-disabled display operator list with original source
operands. Saved/restored affine state, applied the page viewport, separated
the clip-only path, and counted all vector paints before filtering by
inclusive path bounds. For the scoped paths, required matching paint code,
operation sequence and directed endpoints. A row had to have exactly one
candidate and the candidate exactly one row. No order-only ties, relaxed
distance tolerance, or reversed equivalence were used for PDF.js matching.

| Measure | Result |
| --- | ---: |
| PDF.js path constructs / clip-only | 49,535 / 1 |
| PDF.js vector paints on sheet / outside crop | 49,534 / 49,529 |
| Scoped vector paints / wholly inside / crossing | 5 / 1 / 4 |
| Unique directed source ↔ PDF.js matches | 5 of 5 |
| Unmatched source / PDF.js paints | 0 / 0 |
| Maximum directed point error | 0.0001238 pt |
| Whole-sheet PDF.js text-show operations | 326, not a crop text count |

Three fresh document tasks in one Windows Node process, in milliseconds:

| Pass | Document and page open | Operator list | Walk and crop | Join |
| --- | ---: | ---: | ---: | ---: |
| 1 | 166.677 | 692.062 | 55.508 | 0.612 |
| 2 | 9.763 | 624.125 | 71.287 | 0.214 |
| 3 | 3.657 | 716.737 | 79.941 | 0.107 |

The paired raw walk in Windows Python took 7,413 ms in one pass, separate
from the three PDF.js tasks. These are diagnostic process timings, not
browser performance or a peak-memory result. The input matched its local
digest after both the geometric and visual checks.

## What remains open

The path join does not prove painted stroke envelopes, exact clip interaction,
font/text capture, occurrence identity across edits, or the application’s
reference-only save/reopen behavior. Four crossing vectors and three touching
text paint bounds still require those explicit dispositions. The
[synthetic browser witness](R03-BROWSER-REFERENCE.md) is separate. G0 remains
partial, **G1 remains blocked and A03 is not frozen**. Next compare painted
width/cap/join and the rectangular clip in the fixed scoped records, then
verify an actual reference-only app path on Windows if feasible. No production
code, rollout, workflow, or legacy behavior was changed.
