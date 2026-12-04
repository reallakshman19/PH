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

## A02 occurrence ledger: equal path counts do not establish coverage

Run the fixture-only comparison with Python/pypdf 6.21.4, Poppler, and the pinned
frontend dependencies on Node 22:

```sh
python scripts/canvas-v2/occurrence_ledger.py
```

The fixture has a non-uniform transformed stroke, a 0.375 pt stroke, two
identical overlapping strokes, an explicitly clipped stroke, and two
invocations of the same Form definition under different transforms. Authored
expected coordinates and source locators are separate from the PDF operators.
The pypdf structural walk must agree with both. Each source locator records
the page object, paint stream and operator ordinal, and Form invocation trail
within the fixture identified by its SHA-256.

The existing source-linked preview is observed separately with PDF.js annotation
appearances disabled. The ledger groups exact directed path commands in one
coordinate space. A unique geometry candidate **does not establish production
source identity**. Coincident geometry remains ambiguous, even if paint order
looks plausible. A path with matching coordinates under an unverified clip
does not qualify as editable paint. Missing and additional paths are recorded
separately, and the order check applies only to unique candidates.

**Observed on Linux (Node 22.23.2, PDF.js 5.6.205): seven source paint
occurrences and seven preview paths.** Two paths had unique geometry candidates,
two coincident strokes were ambiguous, one path matched in geometry only under
an unverified clip, and two source occurrences had no geometry match. Two
additional preview paths were the misplaced Form strokes. The first should be
(23,41)→(33,41) rather than (20,45)→(30,45); the rotated second should be
(92,44)→(92,24) rather than (100,50)→(100,30), in top-left viewport points.
Both observations are consistent with omission of the Form's own matrix.
The 0.375 pt stroke survived the source preview and a 0.25 pt-floor extractor
control, but the legacy editable import omitted it. An additional dense
negative control groups 2,505 coincident strokes once without assigning IDs.

For this fixture only, the separate structural projection is compared with
Poppler at 144 and 288 DPI. Removing the explicit clip without changing
path counts or coordinates must change the raster. This does not validate
the current editable preview raster or establish a fallback for unsupported
effects. The comparison uses exactly representable fixture coordinates; it does
not set real-drawing matching tolerances or promote runtime path IDs to stable
identities. G0/G1 remain open.

Next: exercise crop/rotation and source-to-viewport round trips on fixtures,
then test whether individual occurrences can be reconciled on an approved real
source without promoting ambiguous or renderer-only paint to exact geometry.

## A02 viewport anchors: shifted CropBox and four page rotations

```sh
node scripts/canvas-v2/run-probe.mjs --viewport-audit
```

A deterministic four-page fixture uses a nonzero MediaBox origin, a distinct
CropBox inset on all sides, and an extra affine transform on a fully contained
stroke. Hand-authored endpoints and viewport sizes matched the current
source-linked CAD extraction at 0°, 90°, 180°, and 270°, at scales 1 and 1.75.
Inverse conversion returned both known source points to within 1e-9 pt.
Substituting MediaBox-only placement or ignoring a nonzero rotation failed
the anchor comparison. Independent Poppler renders of the original PDF at
144 DPI agreed with the expected crop dimensions and 12 sampled pixels.

At all eight rotation/scale combinations, the full preview discarded the
wholly off-page stroke but retained the crop-crossing stroke's full original
coordinates. The existing contained-region policy withheld that stroke and
reported one crossing. This demonstrates coordinate alignment and the
difference between omission, containment, and actual clipping. It does not
establish that the extracted path is safe to edit, reconstruct, or export as
a clipped painting.

Verified on Linux, Node 22.23.2, PDF.js 5.6.205 and Poppler 26.05.0; fixture SHA-256
`4216390e19cf3a1fdd9c4e4d6f1bfce146cfa9088ce778d455255c0b53a5a8e7`.
No production behavior changed. Next: inventory source paint and coverage
blockers on the approved real Windows sample, keeping details local and
reporting only aggregate categories. G0/G1 remain open.

## A02 Windows source inventory: which clips matter first?

The approved two-sheet engineering sample was read on Windows with its source
identity pinned. Source bytes were verified unchanged. This is a distinct
read-only structural audit, not a new browser smoke run. No identifiers, source
bytes, geometry, or render artifacts are published here.

| Aggregate page-content observation | Sheet 1 | Sheet 2 |
| --- | ---: | ---: |
| Content streams | 8 | 8 |
| Original vector paint events | 5,721 | 49,534 |
| Vector paints under an explicit clip | 810 | 49,534 |
| Explicit even-odd / nonzero clip operators | 3,013 / 0 | 0 / 1 |
| Original cubic operators | 10,877 | 0 |
| Text-show operators | 2,202 | 326 |
| Text-show operators using a font without an explicit ToUnicode entry | 2,200 | 0 |
| Page-level transparency group | 1 | 0 |
| Form / image XObject invocations | 3 / 2 | 0 / 0 |

The independent structural pass used pypdf 6.21.4 and followed invoked Forms
and scoped clips across the original stream arrays. It excludes annotation
appearances. It does not resolve optional-content visibility or measure the
painted stroke envelope, and it does not traverse glyph or pattern programs.
Counts of text-show operators are not counts of glyphs or fonts. Absence of an
explicit ToUnicode map is a reason to verify encoding, not proof of unreadable
text. No activated non-opaque alpha, soft mask, or non-Normal blend was seen in
the traversed page/Form `gs` operations; this is not proof that arbitrary
compositing is safe.

A separate MuPDF 1.26.7 renderer draw-record inventory disabled annotations in
memory only and did not save a PDF. It also reported 5,721 and 49,534 vector
paint records, respectively, matching the structural totals and the existing
source-linked preview totals. This is **not** an occurrence-by-occurrence match.

- **Sheet 1:** MuPDF reported 810 vector paint records under a clip. Of those,
  805 were under at least one clip not represented as a single rectangle.
  The other five exceeded at least one rectangular clip's reported scissor
  bounds. This is strong evidence that dropping clips is not a general option.
- **Sheet 2:** All 49,534 vector paint records were under one rectangular clip.
  All reported path bounds were contained. That is a candidate for the
  rectangular containment path, **not** proof that the stroked envelopes and
  antialiasing are unaffected or that native paint identities are known.

Next: qualify containment against the **painted** envelope, including thick
caps and joins at the edge. Keep non-rectangular, unverified, or
boundary-crossing regions on the original PDF reference unless a separate
rendering/clip witness qualifies them. Do not reject a whole sheet solely for
having a clip operator. Add resume/reload and no-export/no-edit checks for the
reference-only route before claiming it as a qualified fallback. G0/G1 remain
open; this inventory changes no app behavior, and A03 remains unfrozen.

The structural inventory can be replayed locally with:
```sh
python scripts/canvas-v2/paint_inventory.py "<approved local extract>" "<pinned SHA-256>"
```
Use trusted files only. The runner records fixed aggregate categories and
does not print the input path or digest.

## A02 painted-envelope containment: bounded rectangular witness

```sh
python scripts/canvas-v2/stroke_clip_probe.py
```

This benchmark treats the full painted stroke, not just its centerline or
control-point bounds, as the containment candidate. It builds stroke-body
bounds in local space, includes cap and join extensions, applies the affine
transform to the complete envelope, and requires positive clearance inside a
single axis-aligned rectangular clip. Miter joins use a conservative upper
bound. The 1 pt edge guard is a fixture rule, not a universal antialiasing
threshold or a proposal to drop clips in production.

Independent Poppler 26.05.0 comparisons, with and without the original clip
at 144 and 288 DPI:

| Result | Synthetic cases | Observation |
| --- | ---: | --- |
| Containment admitted | 4 | Identical raster with and without clip at both resolutions |
| Clip demonstrably affects paint | 5 | Dropping clip changes both rasters: square cap, round cap, thick body, miter join, and affine-transformed width |
| Near edge, deliberately withheld | 1 | Matched observed raster but did not clear the guard |

In all five raster-changing controls the centerline itself is inside the clip.
The contrast case uses the same endpoints with a butt cap and clears it.
The witness is limited to a single opaque open polyline with a constant solid
width and known cap/join/transform. Dashes, hairlines, degeneracies, curves,
compound clips, and unknown paint/compositing do not qualify. It has not been
applied to the real Windows sheets and does not certify editable save/export.
The reference-only fallback still needs a separate reload/no-edit/no-export
witness. G0/G1 remain open.

## A02 reference-only reopen: controlled refusal and replay

The bounded transparency extractor refuses a non-isolated group whose backdrop
matters and a knockout group. A separate benchmark issues a reference-only
receipt for these two known refusal classes. The receipt stores no edited
geometry, rendered pixels, file path, or export data. Reopen checks the
separately held receipt digest and current revision, then verifies that the
original PDF bytes and the extractor's refusal still match the receipt.
Changing the source bytes, revision, receipt mode, or receipt shape is rejected.

Two fresh processes reopened each of the two fixture PDFs. They rendered the
**whole original page**, including backdrop and group ordering, at 144 and 288
DPI. The outputs matched direct Poppler rendering of the same original PDFs
byte for byte at both resolutions. All six CAD import/edit/export attempts
(three per fixture) were refused, produced no editable output, and left the
original PDF and receipt files byte-identical. Additional controls rejected
duplicate receipt fields, injected geometry, and unsupported cases not
admitted by this narrow profile.

Replay with:
```sh
python -m unittest discover -s scripts/canvas-v2 -p test_reference_replay.py -v
```

This is an isolated whole-page reference-reopen witness, not the release
fallback. There is no app or browser wiring, persistent browser ownership,
partial-ROI or mixed editable/reference rendering, or production Save/Flatten
verification. The benchmark's digest binding is not authorization by itself
or a proposed A03 contract. Production PDF Save is unchanged.

Next: audit the exact R03 G0/G1 acceptance rows against the accumulated
evidence, keeping real-drawing correspondence, general font/paint coverage,
fallback qualification, and cost limits distinct from these controlled
mechanisms. Do not freeze A03 or infer release approval.
