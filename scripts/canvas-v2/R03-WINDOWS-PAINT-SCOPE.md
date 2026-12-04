# R03 A02: fixed Windows crop, stroke state and clipping

**Disposition: scoped stroke-state accounting improved; keep the crop
reference-only.** Same drawing, source revision, page, predeclared crop and
annotation exclusion as the [operator comparison](R03-WINDOWS-OPERATOR-RECONCILIATION.md).
No original was written and no drawing or intermediate raster left Windows.

## Stroke state on the five existing geometry matches

The raw reader recorded inherited width, cap, join, rectangular clip and
affine transform per stroke. The Windows Node PDF.js 5.6.205 witness independently
tracked corresponding display operators and saved/restored graphics state.
All five transforms are similarities for this comparison. No dash or miter
override was observed on the page. The one PDF.js ExtGState entry supplied
blend mode, not width, cap, join or a soft mask; this is not a general
ExtGState admission rule.

| Observation | Raw ↔ pinned PDF.js | Independent MuPDF check |
| --- | --- | --- |
| Effective page stroke width | 5/5; zero reported difference | 5/5; max 0.000000012 pt |
| Cap code | 5/5 | 5/5 against the three reported cap entries |
| Join code | 5/5 | Not claimed: MuPDF 1.26.7 emitted a non-enumerated value here |
| Active rectangular clip | 5/5; max coordinate delta 0.0001103 pt | 5/5; scoped scissor max delta 0.0001221 pt |

The one active source rectangle **contains the entire fixed crop**. Four path
centerlines cross the crop boundary, not necessarily the source clip. The
rectangular scope is structurally identified; these tests do not qualify
clipping a new editable path at the crop border.

## In-memory, single-factor raster controls

Each trial changed just one state parameter for the five scoped strokes, or
omitted the source rectangular clip. The untouched original and no-op rewrite
had exactly equal crop pixels. Counts below are changed RGB pixels in an
annotation-disabled MuPDF render against the original, not independent
PDF.js/MuPDF pixel equivalence.

| Control | 144 DPI | 288 DPI |
| --- | ---: | ---: |
| No-op rewrite | 0 | 0 |
| Double only the five stroke widths | 733 | 2,591 |
| Change only caps | 8 | 10 |
| Change only joins | 0 | 2 |
| Remove source clip | 0 | 0 |

A zero on clip removal is expected here and does not validate clipping.
The 288 DPI join control detects an effect that a 144 DPI check misses.
The counts do not prove an exact analytic stroke envelope or identify which
pixels a new CAD export would generate.

The [original raster controls](R03-REAL-SLICE.md) already showed that three
touching text-paint bounds cannot be dropped. Text/glyph fidelity and exact
application reference-only reopen, mutation and export gates on Windows
remain unverified. Next useful diagnostic: compare the real original page
render at the same fixed crop in pinned PDF.js and MuPDF, keeping whole-page
paint and separate exact/no-op controls; record any cross-renderer differences
without claiming editable geometry. G0 remains partial. **G1 is blocked and
A03 remains unfrozen.** No production code, workflow, rollout or fallback
behavior changed.
