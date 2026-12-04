# Canvas V2 R03: interim feasibility and Windows replay

Status: **A00–A02 incomplete; do not freeze A03**. This is implementation-team evidence, not independent acceptance.

## Exact evidence basis

- Product main for the comparison: `8c2447fc25f0c9837a1e952a084f4004cb5ba49a`, tree `dbe4c378cc2f47097e13c72f7adce90a83be7dce`.
- Exact Windows build: draft PR #184, commit `b60bac813602c608bf61b782bf48db22159d276b`, tree `66f9023e7bffbf43b9721673ac9121e419990b0e`. No production code changed from main. Node 22.23.2, pnpm 10.23.0 with frozen lock, PDF.js 5.6.205; Chrome 158.0.8127.88, headless at 1536×1000, device scale 1, temporary browser profile. Windows production build exited successfully.
- Controlled tests: 22 benchmark checks, separately authored numerical fixtures and reference raster comparisons using Poppler 26.05.0. These are not real-drawing qualification. See the replay instructions and construct limitations in [README](README.md).

## B20-D Windows browser baseline: two-sheet engineering extract

Opened the same local two-sheet PDF from a fresh app context for each run, selected the intended page and used **Takeoff → CAD Shapes → Port page** in source-linked preview mode, not the legacy editable-annotation mode.

| Sheet in local extract | First file selection → visible PDF canvas | Port click → source path count visible | Source paths reported |
| --- | ---: | ---: | ---: |
| 1 | 708 ms | 2,172 ms | 5,721 |
| 2 | 1,104 ms | 3,124 ms | 49,534 |

Single runs, not performance budgets or percentile estimates. The file picker was automated and the browser was local, not the deployed app. Time-to-visible canvas is not full drawing idle time. Both sheets opened on the first file selection. On each, **Paths only** differed from **PDF reference**, and toggling back restored the exact reference pixels in the same canvas. The app reported no annotations added; the original disk PDF remained byte-identical. No page errors or non-local request attempts occurred during the successful run. Source and screenshot bytes are kept only on Windows.

The source-linked UI did not hit a 2,500-path limit in this replay. Prior Windows diagnostic of the **legacy annotation converter** hit its 2,500 cap and reported truncation on both sheets. Neither result proves exact coverage. The mode comparison below reconciles this particular count difference. The view-toggle raster check is not an independent comparison of reconstructed geometry to the reference.

## Authority and remaining proof

| Construct | Candidate authority | Evidence now | Missing proof / disposition |
| --- | --- | --- | --- |
| Paths, curves and explicit closure | Original stream and CTM, reconciled to PDF.js paint | Controlled path/curve/closure and negative controls | Short strokes below the import threshold; stable real occurrence identities |
| Repeated Forms and clipping | Original resource walk and invocation chain; effective scoped clip path | Controlled nested/repeated Forms, transformed clips, alternate fill rules | Real object-to-paint correspondence, additional coordinate/page variations |
| Text | Original byte code, font resource, verified glyph matrix and advance; PDF.js for independent assistance | Controlled Type 3 witness | Real subset/composite fonts, CMaps, Unicode reliability and editable coverage |
| Transparency | Ordered groups, state and paint; resolved PDF rendering as comparator | Controlled isolated DeviceRGB group | Masks, dependent backdrop and blend handling not qualified; no validated reference fallback |
| Real sheet vs existing conversion | Windows Chrome and independent source receipts | Real file opened, ported, reference restored; legacy cap reproduced separately | Whole occurrence ledger, paired geometry reference, broader drawing mix |

**G0 is partial:** the baseline, local source, real legacy cap and Windows UI replay are verified; the listed baseline failure modes are not all reproduced here. **G1 stays open:** independent controlled witnesses prove bounded mechanisms, not a single browser extraction path or sufficient real-drawing coverage. The controlled legacy baseline falsifiers below are now in place. Next: reconcile broader source-to-preview occurrences beyond the annotation exclusion. Keep private drawing material on Windows. No A03 freeze, merge, or deployment is supported by this checkpoint.

## Follow-up: baseline path-count difference reconciled

The original CLI used PDF.js's annotation-enabled operator list. The source-linked CAD preview explicitly uses **AnnotationMode.DISABLE** and keeps annotations out of CAD geometry. On the same pinned local Windows input, alternating only the annotation mode produced:

| Sheet | Page paths with appearances | Page paths without appearances | Preview paths | Additional paths | Appearance spans | Entire-page bounds exclusions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 5,737 | 5,721 | 5,721 | 16 | 13 | 0 |
| 2 | 49,552 | 49,534 | 49,534 | 18 | 5 | 0 |

On both sheets the retained ordered path records were exactly the prefix of the annotation-enabled output, and every retained path matched the source-scene record. The added operators were entirely inside balanced annotation spans. On sheet 2, the page opcode prefix and its arguments matched too; on sheet 1 the opcode prefix and retained path records matched, but the full prefix arguments did not compare equal. This explains the additional paths from the two measured runs, not completeness of all PDF paint operators or glyphs. Annotation spans count PDF.js appearance wrappers, not a one-to-one count of native annotations. Nothing in this audit modifies the original PDF or makes its annotations CAD-editable.

Replay the synthetic control (one page path and two annotation appearance paths) under the pinned frontend dependencies:

```
node scripts/canvas-v2/run-probe.mjs --annotation-audit --fixture
```

For an approved private sample, substitute the local file and its pinned SHA-256 for `--fixture`. Run only on the computer holding that sample. The script returns aggregate counts and comparison flags, not source geometry or identities.

## A00 baseline: legacy editable port loses geometry and guesses semantics

Replay the built-in three-page fixture with pinned frontend dependencies:

```sh
node scripts/canvas-v2/run-probe.mjs --legacy-geometry-audit
```

The audit invokes the production `portPdfPageVectorsToAnnotations` adapter in
Node, using the pinned PDF.js package’s Node-compatible entry. It makes no
document or persistent app changes. Its
curve and endpoint expectations are specified independently of the converter.
It separately checks the existing, non-annotation `buildSourceScene` path.
Verified on Linux with Node 22.23.2 and PDF.js 5.6.205; the synthetic PDF SHA-256
was `d2ccdd390548bf584d1d7658e2dcb350886dece696cbbae167c0e5084a128d0d`.

| Controlled case | Legacy editable port | Control |
| --- | --- | --- |
| One native cubic | Four straight chords, with a 3.75 pt vertical deviation at each chord midpoint for this fixture | Source-linked scene retains one cubic and both original control points |
| Four disconnected drafting strokes | Default stitching bridges the 1.25 pt gap and drops one endpoint; the 1.75 pt gap stays open | Turning off stitching preserves both endpoints; source-linked scene retains all four distinct paths |
| Two unrelated drafting underlines and nearby “NOTES” text | Pipe mode classifies both strokes as pipe runs; with auto branch labels enabled, one receives “NOTES” as its branch name | CAD mode marks neither as a pipe; disabling auto branch labels alone still leaves both strokes marked as pipes |

These are bounded baseline failures, not tests of the newer NTS review-only Auto
Join or a claim that all source-linked drawing paint is faithful. Do not derive
source path identity from the four editable chords, snap authoring geometry
during extraction, or accept a pipe solely because a stroke and text are nearby.
No UI, CAD/pipe conversion, or publishing behavior changed.
