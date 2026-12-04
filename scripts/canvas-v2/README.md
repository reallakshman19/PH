# Canvas V2 R03 — initial A00–A02 checkpoint

This bundle changes no product modules. A00–A02 is in progress; G0/G1 are not accepted.
Baseline: `8c2447fc25f0c9837a1e952a084f4004cb5ba49a`, tree `dbe4c378cc2f47097e13c72f7adce90a83be7dce`. Lock digest `a736b7f60734f168ae87b76e6e0a4cc4e53d794c8e4d916ba0c407e06d73ca6a`.
Protocol basis: V3.1, Common@1b31aeb9c63bd075465ad696bb8c19cba471cfb6, TPG-2P-2026-09-28-R3.

## Replay
Copy the two source directories at their indicated repository-relative paths. With the repository dependencies installed, use Node 22 (run on Linux here) and Poppler:
```text
python -m unittest discover -s scripts/canvas-v2 -v
python scripts/canvas-v2/fixture.py ./canvas-v2-evidence
python scripts/canvas-v2/oracle.py ./canvas-v2-evidence
node scripts/canvas-v2/run-probe.mjs ./canvas-v2-evidence/source.pdf 1 synthetic
node scripts/canvas-v2/run-probe.mjs ./canvas-v2-evidence/dense.pdf 1 local-real
node scripts/canvas-v2/run-probe.mjs --annotation-audit --fixture
node scripts/canvas-v2/run-probe.mjs --legacy-geometry-audit
node scripts/canvas-v2/run-probe.mjs --viewport-audit
python scripts/canvas-v2/occurrence_ledger.py
python scripts/canvas-v2/stroke_clip_probe.py
```
For approved real drawings, use `local-real` mode on the computer holding the drawing. It prints aggregate geometry and operator data, not sheet content. This diagnostic probe is for trusted fixtures only; its input size guard does not bound PDF decompression.

## Results
- Current-main baseline production build and 52 CAD unit tests passed with Node 22.23.5 and pnpm 10.23.0. Dependency materialization used the same frozen lock under pnpm 11.25.0, which reported ignored dependency lifecycle builds; no configuration changes are included.
- The six fixture-oracle tests and all eight Poppler 26.05.0 reference probes passed. These are harness checks, not evidence that the converter passed.
- Simple line and cubic coordinates and drawn closure survived both extraction paths in this fixture. Raw page-stream parsing omitted both Form calls and surfaced the clip's four edges as ordinary primitive lines. It's not an authoritative resource-aware parser.
- The existing PDF.js pipeline detected two Form invocations but emitted their lines at (20,105)→(40,105) and (100,110)→(110,110), rather than (26,113)→(46,113) and (103,114)→(113,114). The paint count was still six; count matching cannot establish fidelity. The extractor also retained the whole (105,60)→(185,60) segment without its clip; the reference is white beyond x=160.
- Both extractors produced 2,505 independent strokes on the dense fixture. Legacy annotation conversion kept only 2,500 with stitching off and reported truncation. With default stitching it produced 1,260 annotations, including 1,245 polylines, on independently painted strokes.
- Initial feasibility direction: retain PDF.js for reference rendering and keep investigating a structural/raw mapping for source identities, Form transforms, and clip chains. Do not call either current extractor exact or freeze A03.
- A real two-sheet engineering extract was evaluated on Windows (Node 22.23.2, pnpm 10.23.0 frozen install, PDF.js 5.6.205). The existing default legacy annotation converter produced exactly 2,500 annotations and reported truncation on each sheet. Output counts remained 2,500 with stitching disabled. On the denser sheet the operator-list extraction emitted 49,552 paths before annotation conversion; MuPDF 1.26.12 independently observed 49,552 stroke/fill/fill-and-stroke drawing records excluding clip/group entries. These happen to have equal totals and are not proven to be the same observations. The other sheet contained more than 3,000 clip events.
- The source PDF, filename, raw page content, render hashes and screenshots are intentionally not published here. Only aggregate diagnostic counts are reported. This was a Windows extraction/annotation-conversion probe, not browser UI acceptance. The separate source-linked preview is not claimed to be capped.
- For later Windows, annotation and legacy-port findings, see [the current feasibility checkpoint](FEASIBILITY.md). A00–A02 remains a draft checkpoint, not a G0/G1 pass.

## A02 interim ruling

| Construct | Observed now | Candidate authority and unmet gate |
| --- | --- | --- |
| Page-local lines, cubic and closure | Both paths matched controlled values | Raw structural location and geometry, reconciled to PDF.js render. Need micro-strokes, coordinate transforms and broader controls. |
| Form instance | Raw page-stream pass missed both; PDF.js path misplaced both | Resource-aware raw walk with invocation ordinal and transform once. Verify nested/form-matrix cases before exact admission. |
| Clipped paint | Raw output included clip edges; PDF.js detection did not preserve the painted subset | Carry scoped clip state and reference render. Keep unresolved cases non-editable; no claim of a qualified fallback yet. |
| Glyphs, transparency, masks | No qualifying results | PDF.js reference and independent visual oracle; deny exact/editable classification until tested. |

Do not freeze A03. Next feasibility slice: a read-only Form/clip reconciliation prototype with independently specified occurrence IDs, then B05/B06 and the Windows browser replay.

## Existing ownership to reuse
Source selection: `core/engineering-workspace/sourceRegions.ts`. Existing extraction and geometry: `core/cad-geometry` and `core/pdf-content-stream`. History: `core/commands/bus.ts`, `adapters/history-journal/IndexedDbHistoryJournalStore.ts`. Persistence: `adapters/revision-store/OpfsRevisionStore.ts`, `core/writer-v2/export/projectZip.ts`. These are source-tree findings, not frozen V2 interfaces.

## A02 Form/clip spike

A separate, test-only Python probe uses pypdf 6.21.4 for tokenization on the controlled fixture. It records original document digest, page/stream object numbers and generations, paint operator ordinals, and the full sequence of Form invocation sites. It reuses a single definition without conflating its instances, applies each matrix once, captures clip geometry in page space at the point it is set, and keeps the original cubic and stroke path editable in its probe output.

With pypdf and Poppler available, run the same unittest command above. To examine the separated scene and its standalone projection:

```text
python scripts/canvas-v2/form_clip_probe.py ./canvas-v2-evidence/source.pdf ./canvas-v2-evidence/projection.pdf
```

The destination must not exist. The projection does not read/replay the original Form stream. In the controlled case it matched every reference raster pixel at 144 and 288 DPI. The clip-removal negative control did not match. An intentional edit to the first stroke matched an independently changed source fixture without replaying the original line. Separate assertions cover a nested Form chain, matrix order, Form BBox and explicit clip scope, exact source locators, and unsupported input rejection. This code is not imported by the app; no production dependency was added.

This remains a small, uncompressed, one-page fixture profile with opaque strokes and bounded Forms. Text, fill/stroke combinations, graphics-state changes within a path, transparency, masks, and other unknown constructs remain unsupported. The real BUD sheet did not go through this prototype. The proof supports investigating resource-aware raw extraction for this narrow slice; G0/G1 remain open and A03 stays unfrozen.


### Compound clips (B04 controlled checkpoint)

Each graphics-state clip preserves its own fill rule and full compound path in page space. Successive clips intersect in order; subpaths within a single clip are not intersected individually. Signed rectangles preserve winding as ordered edges, cubic controls move with their clip, and each Form invocation inherits and extends the clip chain independently. A per-chain and per-scene segment budget prevents unbounded expansion in this prototype.

Poppler raster comparisons at 144 and 288 DPI cover same-winding nonzero versus even-odd containment, reverse winding, a separate curved intersection with graphics-state restore, and repeated Form instances. Substituting the wrong fill rule or dropping either clip changes the pixels. These are controlled fixtures, not BUD-sheet fidelity or Canvas/browser acceptance. G0/G1 are still open; next: B05 glyph mapping, B06 compositing, and real Windows browser replay.

### B05 glyph provenance (controlled Type 3 witness)

The separate benchmark-only `glyph_probe.py` reads the original byte code and explicit font encoding for each painted occurrence. The receipt records the source stream/show/array item/byte ordinal, font and glyph-program references, glyph name, position and advance. It applies explicit font width, character spacing, horizontal scaling, text matrix, and signed `TJ` adjustments. It does not guess Unicode from the original byte or substitute a system font. Fixture glyphs are single filled rectangles, reconstructed as geometry in a standalone PDF with no font objects or replayed text streams.

Six independently specified positions and advances, including a rotated and horizontally scaled run, reconcile to the source. The standalone projection is pixel-identical at 144 and 288 DPI; dropping an inter-glyph adjustment changes the reference pixels. Unmapped codes, conflicting widths, unsupported glyph drawing and text paint modes are refused without a partial scene.

This does not qualify real drawing fonts, CMaps/ToUnicode, composite/subset fonts, general glyph programs, font hinting, text search, clipping text, or editing. B05 coverage is partial; B06 transparency and the Windows replay remain open. No production changes.

### B06 transparency (controlled isolated-group witness)

The separate benchmark-only `transparency_probe.py` records paint order, source locations, the Group Form's bounds, blending space and outer opacity separately from the children. The fixture has two overlapping opaque child rectangles in an isolated, non-knockout DeviceRGB group at 50% opacity over an opaque background. The standalone scene projection reproduces the group without replaying source streams.

Full RGB rasters match Poppler at 144 and 288 DPI. At the overlap, the reference equals the blue-only region. Applying 50% opacity to each child instead changes the overlap, even with the same clipping bounds. Independent checks also verify the Form boundary, state restore and paint order.

Soft masks, non-isolated groups that depend on the backdrop, knockout groups, non-Normal blends and nested Forms are explicitly refused by this bounded probe. This is not a qualified reference fallback or proof of production/browser compositing. G0/G1 remain open pending real-drawing/Windows evidence and the R03 acceptance checklist.
