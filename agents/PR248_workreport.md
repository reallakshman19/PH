# PH — D01/D02 common document evidence
## 0. PR Mission Control
| Field | Current value |
|---|---|
| Mission | Replace fragmented native extraction with common evidence ownership; reuse Table Pro, Writer and existing revision/lease infrastructure |
| Source task | Owner-approved document-centric architecture; cs2.pdf page 7 |
| PR | #248 (draft) |
| Branch | feat/shared-document-evidence-d01-d02 |
| Base commit | 1d85926d03baa124a48b5089774335f51ca4b338 |
| Current HEAD | Production candidate `617bafaaf7616c4910ca6218415466a56e23f39a`; successor report-only commit |
| PR status | Open draft; unmerged |
| Current stage | Stage 2 / D02A implemented; CI pending |
| Last completed stage | D01 source audit; D02A production migration committed |
| Engineering status | Shared native text cache wired into real consumers; equivalent CAD operator acquisition shared |
| Validation status | Three real-PDF tests added; CI and browser results not yet observed |
| Current blocker | None; no new export admission requirements |
| Exact next action | Inspect exact candidate CI and correct regressions; then D02B |
### Handover in 60 seconds
PH already has immutable DocumentSource/WorkingRevisionStore, PageGraph stable page IDs, PDF.js lease/range cache, consumer cancellation, bounded normalized-text LRU, in-flight native reads and a CAD source-scene worker. Do not replace these. The normalized renderer/Select Box/Canvas text cache and OCR's in-flight read have separate ownership. Raw and normalized PDF.js text are not interchangeable. Native Table Pro excludes fill-only paths and guided OCR is raster-first; do not globally alter CAD filtering. DOCX consumes Writer authored elements. D02A now moves bounded native text retention to core/document-source/nativePageTextContent.ts; renderer wrapper delegates, normalized and raw OCR paths use the same owner, Chart/formula reads use it, CAD no-annotation acquisitions use shared in-flight resource reads. Production candidate is 617bafa; no runtime proof yet. D02B must reconcile image/scene ownership; then migrate structural recognition. Cache identity initially remains the immutable PDF.js page proxy; do not claim cross-revision reuse until page-content/resource identity is proven.
## 1. Mission and Engineering Intent
Source PDF engineering data must retain signs, units, blanks, cell ownership and provenance across the Editor, OCR, Writer, engineering workspace and export. Reuse immutable revision and lease boundaries; page-position is not evidence identity. Preserve existing PDF editing and OCR semantics. No whole-document preprocessing, mocks, new qualification gates, separate converter engine, source mutations or public owner PDF.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| D01 ownership audit | critical | DONE | 1 | Exact Main source references below |
| D02A text evidence owner | critical | IMPLEMENTED | 2 | Shared cache and production consumer migration in 617bafa |
| D02B vector/image evidence ownership | critical | NOT_STARTED | 1 | Existing source scene, operator acquisition |
| D03 revision cache / worker scaling | high | NOT_STARTED | 1 | Existing range lease and PageGraph |
| D04 unified table recognition | critical | NOT_STARTED | 1 | cs2 p7: fill-only rules, 2 tables, 82 logical positions |
| D05–D08 consumer migration and export | high | NOT_STARTED | 1 | Writer/CSV/DOCX/structured OCR |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | high | IMPLEMENTED | Renderer text LRU vs OCR in-flight text acquisition; equivalent normalized reads have different owners | Yes |
| ISS-002 | Defect | high | IMPLEMENTED | CAD preview independently acquires annotation-free operator list already requested by guided OCR | Yes |
| ISS-003 | Defect | critical | DEFERRED | Native table path excludes fill-only rules; p7 affected | D04 |
| ISS-004 | Defect | high | DEFERRED | Guided table recognition raster-first; OCR values preferred over native | D04 |
| ISS-005 | Defect | high | DEFERRED | Select Box text-row table detection lacks ruling evidence | D04/D05 |
| IMP-001 | Improvement | high | IMPLEMENTED | Preserve raw text and styles, normalize only when requested | Yes |
| RISK-001 | Risk | high | ACCEPTED | Same physical page number in different revisions is not equivalent; raw/normalized and annotation policies must remain separate | Yes |
| RISK-002 | Risk | high | ACCEPTED | Retention of operator lists/image payloads without byte accounting is unsafe | D02B/D03 |
| RISK-003 | Risk | high | DEFERRED | OCR converts native data into lossy OCR-shaped blocks; synthetic Writer ids use time; JSON projection loses table spans | D04–D07 |
| DEC-001 | Decision | high | ACCEPTED | Extend existing read/lease infrastructure, replace old text cache implementation with delegation; no second long-lived cache | Yes |
| DEC-002 | Decision | high | ACCEPTED | Retain separate authored Writer state and native-edit provenance; shared evidence is read-only | Yes |
| QST-001 | Question | medium | INVESTIGATING | Which page-resource dependencies permit safe reuse after reorder/edit? | D03 |
| DEBT-001 | Debt | medium | ACCEPTED | Preserve existing 24 entries / 24k items / 1M chars bounds during migration; expose tuning with D03 settings | D03 |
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
