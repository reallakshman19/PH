# PH — D01/D02 common document evidence
## 0. PR Mission Control
| Field | Current value |
|---|---|
| Mission | Replace fragmented native extraction with common evidence ownership; reuse Table Pro, Writer and existing revision/lease infrastructure |
| Source task | Owner-approved document-centric architecture; cs2.pdf page 7 |
| PR | #248 (draft) |
| Branch | feat/shared-document-evidence-d01-d02 |
| Base commit | 1d85926d03baa124a48b5089774335f51ca4b338 |
| Current HEAD | Checkpoint following bc9a46ff934a601afdccf9cabe5024a55f25118e; exact head in PR |
| PR status | Open draft; unmerged |
| Current stage | D04B / D05 partial — multi-table native ownership, Select Box/OCR shared consumption, independent geometry verified |
| Last completed stage | D03B source-scene execution and indexed crop queries; D04A direct native table routing committed |
| Engineering status | Shared bounded evidence, priority scheduling, subscriber cancellation, indexed scene queries, native-first existing table review |
| Validation status | Previous ruling/cache component receipts retained; exact index 3800/3800 against linear oracle; new scheduler and browser tests pending CI |
| Current blocker | None; no new export admission requirements |
| Exact next action | Verify exact-head CI; D04C exact source text and rich runs / integrated export validation, then D06 common layout |
### Handover in 60 seconds
Shared native text, paint and full-page scenes are in place. D03B uses one priority executor for equivalent scene requests with independent subscriber cancellation, configurable concurrency and geometry timeout; the geometry worker builds a packed BVH, and crops query shared paths. Index memory is included in cache estimate. D04A reuses existing Table Pro and Region OCR review; eligible native ruled tables bypass raster recognition (preview still renders). Explicit OCR/image cleanup/comparison and mixed or uncertain sources keep the existing fallback. The exact BVH blob independently matched 3800/3800 linear queries on 16 original PDF pages plus 3 dense generated PDFs (1000, 10000, 40000 paths). Do not assume browser, cell-value or DOCX/CSV accuracy is established. Multi-table selection, cross-revision reuse, image asset ownership, independent leases, all-worker migration and browser heap/latency remain unfinished. PDF.js operator streams may complete after the last subscriber aborts, but associated scene work is cancelled and abandoned results cannot populate scene retention. Next: exact CI, D04B and D05.
## 1. Mission and Engineering Intent
Source PDF engineering data must retain signs, units, blanks, cell ownership and provenance across the Editor, OCR, Writer, engineering workspace and export. Reuse immutable revision and lease boundaries; page-position is not evidence identity. Preserve existing PDF editing and OCR semantics. No whole-document preprocessing, mocks, new qualification gates, separate converter engine, source mutations or public owner PDF.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| D01 ownership audit | critical | DONE | 1 | Exact Main source references below |
| D02A text evidence owner | critical | IMPLEMENTED | 2 | Shared cache and production consumer migration in 617bafa |
| D02B vector/image evidence ownership | critical | IMPLEMENTED | 3 | 51d5a1a, 1fff565, 950ffdf; shared paint and scene; image paint classification, not extracted image assets |
| D03A bounded whole-page native reuse | critical | IMPLEMENTED | 3 | 23be9c8; unified LRU, whole-page scene reuse and Settings |
| D03B source-scene priority scheduler and spatial index | high | IMPLEMENTED | 4 | 918eef2; 3800/3800 independent index equality; real PDF worker tests pending |
| D03C cross-revision / cross-worker lifecycle | high | NOT_STARTED | 4 | Persistent identity, other workers, independent leases and image assets |
| D04A native-first single-region recognition | critical | IMPLEMENTED | 4 | 865d7c5; existing review and Table Pro, direct route browser test pending |
| D04B multi-table ownership and exact native text | critical | IN_PROGRESS | 5 | Four grids independently correct, 147 positions; 12/12 signed placement independently; exact production text/merges pending |
| D05 common consumer migration | critical | IN_PROGRESS | 5 | Select Box and guided OCR migrated; existing Writer/CSV/DOCX projections; integrated tests pending |
| D06–D08 layout / exports / cleanup | high | NOT_STARTED | 5 | Common document structure, full-document export, legacy path retirement |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | high | IMPLEMENTED | Renderer text LRU vs OCR in-flight text acquisition; equivalent normalized reads have different owners | Yes |
| ISS-002 | Defect | high | IMPLEMENTED | CAD preview independently acquires annotation-free operator list already requested by guided OCR | Yes |
| ISS-003 | Defect | critical | IMPLEMENTED | Table-specific thin-fill projection including disjoint compound contours; independent axes verified, live export unproven | D02B/D04 |
| ISS-004 | Defect | high | IMPLEMENTED | Native-first for unambiguous single-region digital tables; mixed/forced review unchanged; exact browser verification pending | D04A |
| ISS-005 | Defect | high | DEFERRED | Select Box text-row table detection lacks ruling evidence | D04/D05 |
| IMP-001 | Improvement | high | IMPLEMENTED | Preserve raw text and styles, normalize only when requested | Yes |
| RISK-001 | Risk | high | ACCEPTED | Same physical page number in different revisions is not equivalent; raw/normalized and annotation policies must remain separate | Yes |
| RISK-002 | Risk | high | IMPLEMENTED | No additional operator/image payload retention; derived scene/text LRU with configurable estimated budget; browser heap validation pending | D03 |
| RISK-003 | Risk | high | DEFERRED | OCR converts native data into lossy OCR-shaped blocks; synthetic Writer ids use time; JSON projection loses table spans | D04–D07 |
| DEC-001 | Decision | high | ACCEPTED | Extend existing read/lease infrastructure, replace old text cache implementation with delegation; no second long-lived cache | Yes |
| DEC-002 | Decision | high | ACCEPTED | Retain separate authored Writer state and native-edit provenance; shared evidence is read-only | Yes |
| QST-001 | Question | medium | INVESTIGATING | Which page-resource dependencies permit safe reuse after reorder/edit? | D03 |
| DEBT-001 | Debt | medium | IMPLEMENTED | 24 entries / 24k items / 1M chars / 32 MiB estimated payload configurable in existing Settings; no-retention mode | D03A |
| ISS-006 | Defect | high | IMPLEMENTED | CAD and OCR classified different image paint operations; common 8-op classification | D02B |
| ISS-007 | Defect | critical | IMPLEMENTED | 19 compound disjoint fills on owner p7 require contour-level projection, not one path per rule | D02B |
| RISK-004 | Risk | high | IMPLEMENTED | Packed BVH and bounded scene scheduler; full-page transfer and real heap remain D03C | D03B/D03C |
| RISK-005 | Risk | high | IMPLEMENTED | Last scene subscriber cancels queued/active scene work; PDF.js operator read may continue, scene cache publication checks abort | D03B |
| RISK-006 | Risk | high | DEFERRED | Scene executor not yet shared by OCR recognition/export workers; page proxy identity only | D03C |
| RISK-007 | Risk | high | INVESTIGATING | Native-first visible paint predicate conservative; clipped/complex or ambiguous native text still uses fallback; raw rich-run fidelity pending | D04B |
| QST-002 | Question | high | INVESTIGATING | Native-first admission must not lose hidden/clipped/unreadable text or blank cells; use source coverage and mixed routing | D04 |
### Source ownership inventory (Main 1d85926d03baa124a48b5089774335f51ca4b338)
1. Source/revision: frontend/src/core/document-source/types.ts, revision-store/types.ts, session/activePdfRendererInput.ts, pages/pageGraph.ts.
2. Renderer/search/native editor: adapters/pdf-renderer/PdfDocumentLeaseCache.ts, pageTextContentCache.ts, PdfRendererAdapter.ts, IncrementalSearchIndexer.ts.
3. Select Box: core/select-box-copy/selectBoxCopyEngine.ts and tableReconstruction.ts (renderer text cache, text alignment).
4. OCR: core/document-source/nativePageRead.ts, core/ocr/pdfPageRasterizer.ts (normalized), guidedRegionOcr.ts (raw + no-annotation operators), verified-table/verifiedTableNativeSource.ts (independent lease/read).
5. CAD/Engg: adapters/pdf-renderer/openSourceCadPreview.ts (normalized cache; direct no-annotation operator calls), core/cad-geometry/sourceScene.ts, sourceScene.worker.ts, engineering-v3/acquisition.ts.
6. Table Pro: packages/table-pro/src/reconstruction.ts, core/ocr/nativeTableFromGeometry.ts, ocrTableImport.ts.
7. Writer: core/ocr/ocrDocumentToWriterV2.ts, writer-v2/table-pro, writer-v2/export/docx.
8. Export: core/ocr/export/ocrStructuredDocumentExporter.ts, core/export/exportWorkerTypes.ts, writer-v2/export/writerDocxExporter.ts.
Search-index inventory is not a guarantee of exhaustive direct call sites. Tests/independent verification reads should not be migrated into production caches.
### D02A implementation intent
Move the existing bounded text cache into shared document-source ownership, retain complete PDF.js text content and option identity, delegate renderer wrapper and migrate OCR/Chart/formula consumers. Route CAD preview through shared existing operator acquisition for matching no-annotation policy. Keep existing lease/source lifecycle; no persistent cache yet. Do not claim raw and normalized requests can share a single extraction.
### Falsifiers
Critical: (1) actual real-PDF text equality/reuse for equivalent requests, (2) separate raw/normalized policy and same-page-number distinct document isolation, (3) cancellation of a consumer not a shared worker read. General: (4) existing LRU regression/oversize retention, (5) source untouched and CAD/OCR/Writer regressions. Actual execution pending.

## Stage 2 — PR assignment and implementation receipt
PR #248, draft, base main. Stage 1 report commit e25c8ee; production migration 92f6fdf; structural page interface correction 617bafa. Renamed pending report to this single living report. Existing text cache replaced by delegating adapter (not another retained cache). Raw and normalized keyed separately; complete styles retained. Existing 24-entry, 24,000 item and 1M-character budget preserved, now accounting for style entries. No production settings UI changed yet. Shared operator reads remain in-flight only; no image cache or persistent/cross-revision reuse claimed. Existing separate chart/formula byte document leases still need migration; renderer/OCR sharing depends on equivalent proxy and options. Three real-PDF tests verify identity, signed text and style retention, raw/normalized isolation, same page number across distinct documents and independent cancellation. Existing cache tests retained. Exact-head CI pending; no pass claimed. Original owner PDF stays private in Drive. No new workflow or UI; no merge.

## Stage 3 — D02B and D03A implementation / independent falsification
Production commits 51d5a1af689fe218069129d19764b706c5dc4078 (typed operator/image evidence; existing scene worker moved), 1fff56505825f0cb30f92951edd804cf12126f65 (table projection), 950ffdf8fc99bd9a9803d3e088f6d64a945ebe4c (compound rectangles; reuse already acquired paint evidence), 23be9c881583102778288c7af1944842dead3f4b (shared bounded LRU and full page scene). This report commit also rejects a destroyed PDF.js page before scene cache lookup. No additional worker or exporter; nativeTableFromGeometry compatibility function uses same ruling projection. Image count is paint operations, not decoded instances; retain conservative mixed masking. The existing settings expose all four retention limits (0 entries disables retention, not analysis). Source revision scope is proxy identity; no content hashing across revisions. No new gates.

Independent real-source component benchmark (local Linux Node v22.16.0, PyMuPDF extraction; not PDF.js browser). Exact source blob hashes verified via git hash-object: ruling dc24fd53287f1e629bebc66d37e08f2f58d79475; cache fffc78c4ac3a4944ffc135e49daff7b45206387b. Owner PDF SHA256 d736da905b521cf2a26184bff68c0deedc054666629b99e3c64b0e91aef163bc. Real p7: 70 paint paths, 149 rectangular contours (19 compound), no positive interior overlap within a compound. Existing single-contour approach would lose rules. Geometry produced 78 and 48 centerlines within independent table crops with 1 pt margin; 6×12 and 4×10 boundaries = 11×5 and 9×3 cells (82 positions), matching independent PyMuPDF table axes. No cell-value accuracy claim. Generated actual PDF negative controls: broad fill 0 expected/0 returned; overlapping compound 0/0; 1000 disjoint filled contours 1000/1000 (9.35ms module-only, single observation). Five component falsifiers pass. Input source was not modified.

| PDF pages | Peak retained entries | Peak logical items | Peak estimated payload bytes | Immediate warm hits | Evictions |
|---:|---:|---:|---:|---:|---:|
|16|24|7100|661520|16|8|
|158|24|7118|664022|158|292|
|1000|24|7118|664022|1000|1976|
Scale controls generated actual repeated-page PDFs from the 16-page owner file and independently parsed each page. Exact cache module consumed the actual extracted text/drawing payloads with approximate weights from independent adapter. Cache loop only; not full browser/worker time, heap measurements, or production PDF.js parsing. All limits held, zero retention cleared all entries, no oversize for these particular inputs. Browser tests use real generated PDF via pdf-lib and PDF.js, added five tests for operator policy/cancel, shared scene + Table Pro, shared eviction, overlap, mixed image. Their execution remains pending. Prior head e1ab582: six successful workflows, 4 browser shards + end-to-end journeys completed successfully, aggregate Frontend CI cancelled (successor). New head 23be9c8 at last observation 2/7 workflows successful, five in progress. Recheck exact final head; no full qualification claim.

Next tasks D03B: subscriber-aware priority scheduler with configurable concurrency and indexed region queries; 16/158/1000 browser latency, worker memory/cancellation/revision tests. D04: native-first and multiple tables, use owner p7/p9 privately, compare all 82 p7 positions and signed p9 data across Writer/CSV/DOCX. Retain raster fallback and forced OCR. No new converter. No merge.

## Stage 4 — D03B / D04A implementation and measured index validation
Production 918eef255cc5d5238cf9972d423997bf970c7191, 865d7c517c150c00f16c1e0bae6ba5c782f733de, final UI/test/report commit. Existing Settings now controls geometry concurrency and timeout and displays active/queued/abandoned jobs; default derived from device hardware, configurable. Existing scene worker builds the packed BVH; source order and crop counts are preserved and index typed-array bytes charged to retained cache budget. The scheduler is source-scene scoped, not a universal worker pool; non-abortable PDF.js streams may complete independently. Existing Table Pro reconstruction and OCR region review now prefer native visible text with coherent geometry and unambiguous assignments where no image/raster/explicit OCR cleanup or comparison requires raster recognition. Uncertain inputs continue the existing fallback, not a new admission gate. Native review distinguishes preview from cell cleanup and preserves existing export actions. No claim of whole-page multi-table recognition yet. Four real-PDF scheduler/index tests and one real digital PDF Playwright native-first regression added; CI pending.

Independent validation: exact sourceSceneIndex.ts Git blob f32d085c1699eac7fe21fb40dc9c000336a9168a verified with git hash-object. Local Linux Node 22.16.0, real source SHA256 unchanged d736da905b521cf2a26184bff68c0deedc054666629b99e3c64b0e91aef163bc. Independent PyMuPDF extracted geometry bounds, ReportLab generated dense PDFs, 200 query rectangles per page; independently implemented linear inclusive-intersection oracle compares exact sorted path indices. 16 original pages 3200/3200; dense 1000 paths 200/200, 10000 paths 200/200, 40000 paths 200/200. Empty source pages included; no false candidates on them. Five spatial component falsifiers passed (three density controls, all original pages, blank pages). Measurements below are single-run warm queries, exclude PDF parsing, build time separate, no heap or browser performance claim.
| Paths | Queries | Matches | Build ms | Index query ms | Linear query ms | Index bytes |
|---:|---:|---:|---:|---:|---:|---:|
|1000|200|200|2.224|0.219|17.509|12128|
|10000|200|200|13.853|1.833|21.787|171008|
|40000|200|200|62.834|8.300|23.287|684224|
At 865d7c5, Guards and V3.1 Relay successful, other five workflows in progress; no exact-head CI pass claimed. Actual owner PDF never published or modified. Browser runs use GitHub Actions Playwright rather than inaccessible D: drive. No merge. Next D04B: two disconnected p7 grids, 82 logical positions and signed p9 native values with stable identities and rich runs; prefer shared Table Pro topology over new detector. D05: migrate Select Box and Writer/CSV/DOCX projections, compare 2 tables x 3 consumers x 2 export formats; prefer shared source model over additional UI path. D03C remains explicitly registered.


## D04B / D05 checkpoint — disconnected grids and shared table consumption

Production commits 6cbbd18, b8a228a, 7e86894, bc9a46f plus this checkpoint. Common native table query uses whole-page measured raw PDF text runs, stable page-local geometry-derived table/cell IDs, source-run provenance, common paint scene and Table Pro partition/reconstruction. Select Box and Guided Region OCR consume the same native table entities; explicit table selector supports multiple grids. Writer projection uses existing importer; CSV/TSV share logical cell projection; HTML keeps span ownership. The structural result is retained in the existing bounded cache, with shared execution following scene acquisition (no nested scheduler). A native clipping candidate is advisory, not proof of visibility; force OCR and comparison remain. Formula visibility remains strict. Native table topology still runs synchronously in the scheduler callback; dedicated structure worker and cross-revision stable identity remain open.

Actual independent benchmark (private source unchanged SHA-256 d736da905b521cf2a26184bff68c0deedc054666629b99e3c64b0e91aef163bc). Exact ruledComponents.ts blob 65314ebef6eabb8c06a7f8d88548fa149720ae94 and native ruling projection, Node 22.16.0 with independent PyMuPDF drawing extraction. Page 7: 2 grids 11x5 and 9x3, 82 positions, 78 and 48 retained rules. Page 9: rendered-reference 5x8 and 5x5, 65 positions; first candidate initially 5x9 because a colored heading mark touched the outer rule. Independent PyMuPDF table axes 7x13 are also spurious for that first table; rendered reference adjudicates. Single-contact rule pruning removes the mark, leaves 53/38 rules and correct axes. Signed numeric source words 12/12 placed in expected table/row/column using independent word-center assignment to those axes, not the production Table Pro importer/exporter. Controls: side-by-side generated real PDF two 2x2 grids, separate non-grid marks zero candidates, blank page zero, shaded background zero. These are executed geometry/placement checks only. Real-PDF regression for shared identities, separate selection, native signs/leading zeros/blanks, existing Writer CSV/DOCX ZIP and HTML/TSV serialization committed; pending integrated CI, not claimed passed. Original PDF and extracted owner values not published.

Earlier head e24140c had six successful workflows, Frontend CI cancelled (three browser shards passed, fourth cancelled). Exact successor CI pending. D04B/D05 are implemented in part; owner-page all cell values/merged headers/rich script fidelity, full production export comparisons, other OCR batch/table paths, document layout and full-document export remain unfinished. Next: (1) D04C — 147 logical positions on four grids, 12 signed values, multi-level header spans and explicit scientific script, exact PDF.js/Table Pro replay and 12 end-to-end output comparisons; (2) D06 — common block/reading-order reconstruction across 16 pages and same shared model, no new converter. D03C remains outstanding (all-worker consolidation, cross-revision identity, full browser heap/latency). Do not merge.
