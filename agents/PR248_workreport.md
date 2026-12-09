# PH — D01/D02 common document evidence
## 0. PR Mission Control
| Field | Current value |
|---|---|
| Mission | Replace fragmented native extraction with common evidence ownership; reuse Table Pro, Writer and existing revision/lease infrastructure |
| Source task | Owner-approved document-centric architecture; cs2.pdf page 7 |
| PR | #248 (draft) |
| Branch | feat/shared-document-evidence-d01-d02 |
| Base commit | 1d85926d03baa124a48b5089774335f51ca4b338 |
| Current HEAD | D02B/D03A production `23be9c881583102778288c7af1944842dead3f4b` plus this commit's destroyed-proxy guard; exact head in PR |
| PR status | Open draft; unmerged |
| Current stage | D02B/D03A implemented; independent component benchmark executed; exact-head integrated CI pending |
| Last completed stage | D02B shared paint evidence and D03A bounded whole-page reuse |
| Engineering status | Shared native text, paint classification and page scenes; disjoint compound filled rules; configurable shared LRU |
| Validation status | Exact ruling/cache components exercised on real PDF evidence independently; 2 grids and 3 controls pass; 3 size controls bounded; candidate browser/CI not complete |
| Current blocker | None; no new export admission requirements |
| Exact next action | Inspect exact-head CI; D03B priority/cancellation and revision-aware worker lifecycle; D04 native-first multi-table recognition |
### Handover in 60 seconds
One shared native evidence owner now backs renderer/search/editor, OCR, CAD/Engg, formula and chart acquisition on matching page proxies and policies. CAD and guided native table recovery use the same existing source-scene worker and parser. Page 7's 70 paint operations contain 149 rectangles, 19 compound fills; exact new ruling projection recovered both grid axes (11×5 and 9×3) from independently parsed real source geometry. D03A replaces the text-only LRU with one budget for text and full-page scenes and adds Settings > Document performance. No new converter or source bytes published. Do not assume page 7 live DOCX/CSV export is fixed: raster-first routing, full native structure, independent content equality, bounded priority worker scheduling, persistent/cross-revision reuse and large-browser tests remain. Current source-scene queries share whole-page paths but scan linearly; worker continues if all callers cancel. The chart/formula independent document lease and image location/asset ownership remain D03B/D05 scope. Exact CI pending; prior e1ab582 six workflows and four browser shards succeeded, Frontend CI aggregate cancelled by successor. Next: validate latest exact head, then D03B/D04.
## 1. Mission and Engineering Intent
Source PDF engineering data must retain signs, units, blanks, cell ownership and provenance across the Editor, OCR, Writer, engineering workspace and export. Reuse immutable revision and lease boundaries; page-position is not evidence identity. Preserve existing PDF editing and OCR semantics. No whole-document preprocessing, mocks, new qualification gates, separate converter engine, source mutations or public owner PDF.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| D01 ownership audit | critical | DONE | 1 | Exact Main source references below |
| D02A text evidence owner | critical | IMPLEMENTED | 2 | Shared cache and production consumer migration in 617bafa |
| D02B vector/image evidence ownership | critical | IMPLEMENTED | 3 | 51d5a1a, 1fff565, 950ffdf; shared paint and scene; image paint classification, not extracted image assets |
| D03A bounded whole-page native reuse | critical | IMPLEMENTED | 3 | 23be9c8; unified LRU, whole-page scene reuse and Settings |
| D03B revision cache / priority worker scaling | high | NOT_STARTED | 3 | Persistent cross-revision identity and all-consumer cancellation; independent leases and image assets |
| D04 unified table recognition | critical | NOT_STARTED | 1 | cs2 p7: fill-only rules, 2 tables, 82 logical positions |
| D05–D08 consumer migration and export | high | NOT_STARTED | 1 | Writer/CSV/DOCX/structured OCR |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | high | IMPLEMENTED | Renderer text LRU vs OCR in-flight text acquisition; equivalent normalized reads have different owners | Yes |
| ISS-002 | Defect | high | IMPLEMENTED | CAD preview independently acquires annotation-free operator list already requested by guided OCR | Yes |
| ISS-003 | Defect | critical | IMPLEMENTED | Table-specific thin-fill projection including disjoint compound contours; independent axes verified, live export unproven | D02B/D04 |
| ISS-004 | Defect | high | DEFERRED | Guided table recognition raster-first; OCR values preferred over native | D04 |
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
| RISK-004 | Risk | high | DEFERRED | Full-page scene transfer and linear crop scan; bounded LRU is not worker concurrency or heap bound | D03B |
| RISK-005 | Risk | high | DEFERRED | Shared scene worker runs to finish/timeout when every consumer aborts; add subscriber-aware scheduler | D03B |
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
