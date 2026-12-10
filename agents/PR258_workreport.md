# PR258 — Shared document layout intelligence
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Recover source layout once for OCR, Writer, table extraction and DOCX |
| Source | Owner benchmark audit, Dec 10, 2026 |
| PR | [258](https://github.com/reallakshman19/PH/pull/258) draft OPEN |
| Branch | feat/shared-document-layout-intelligence |
| Base | 3898f162ed672b738d8d99855c3e693608f0ee1a |
| Production head before report | 7fe334857a93a4d66bbc2fe19e47e090757d000f |
| Current stage | 2 — integrated production implementation, validation pending |
| Last completed | Stage 1 report initialization and source RCA |
| Engineering status | IMPLEMENTED, not VALIDATED |
| Exact next action | Inspect exact-head CI, fix any regressions, then complete regional visible/native reconciliation. No merge. |
### Handover in 60 seconds
Paired row recognition now precedes generic OCR table clustering and lives inside common native table queries. It uses measured row pitch, gutters, column alignment, compact key/value asymmetry and unique source identities. Native ruled owners take precedence. Partial prose is re-bounded; clipping advisories reach Writer. Benchmark has an unexpected source defect: 16 abbreviation strings stored under narrow clipping paths, body effectively blank in MuPDF and Poppler. Do not classify stored text as visible. Highest risk: false pairing and actual PDF.js run grouping. Next: execute five falsifiers and two real PDF-byte tests; then region-level visual/native reconciliation and image-role ownership. No owner PDF committed; generic fixture substituted in final tree.
## 1. Mission and Engineering Intent
Preserve original data relationships across modules, not merely DOCX appearance. Reuse native PDF evidence, current table kernel and OCR/Writer contracts. No keyword-specific glossary path, no new OCR engine, no artificial qualification gates. A clipped reading is draft/advisory, not proof of appearance. Do not automatically expose intentionally hidden or redacted content; full per-run visibility reconciliation is still required.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Source clipping and semantic RCA | P0 | DONE | 1 | Independent MuPDF/Poppler render plus source painting operations |
| Shared paired-row recovery | P0 | IMPLEMENTED | 2 | pairedRowStructure.ts |
| Native/raster integration | P0 | IMPLEMENTED | 2 | nativeDocumentTables, ocrTableDetector |
| Owner identity and bounds | P0 | IMPLEMENTED | 2 | ocrRecognizedStructure, paired rows |
| Clipping advisory | P0 | IMPLEMENTED | 2 | nativePageStructure, OCR-to-Writer bridge |
| Five critical/general falsifiers + two PDF integration tests | P0 | NOT_STARTED (execution) | 2 | committed test files; CI pending |
| Visibility/graphics ownership | P0 | INVESTIGATING | 3 | Native/render disagreement and mixed logo OCR |
| Complex forms and DOCX layout | P0 | NOT_STARTED | 4 | Benchmark 16→19 pages |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | P0 | IMPLEMENTED | Caption/numeric predicate excludes uncaptained text tables | Yes |
| ISS-002 | defect | P0 | IMPLEMENTED | XY-cut column separation loses row relations | Yes |
| ISS-003 | defect | P0 | INVESTIGATING | Native stored vs painted text discrepancy; clipping | Partial |
| ISS-004 | defect | P0 | ACCEPTED | Page geometry and typography lost in export | Follow-up |
| ISS-005 | defect | P0 | IMPLEMENTED | Partial OCR claims leave stale bounds/text-run metadata | Yes |
| ISS-006 | defect | P0 | INVESTIGATING | Logo OCR contamination and region ownership | Follow-up |
| RISK-001 | risk | P0 | INVESTIGATING | False association of independent prose columns | Yes |
| RISK-002 | risk | P0 | INVESTIGATING | Clipped text may reflect intended concealment; advisory does not resolve per-run visibility | Follow-up |
| DEC-001 | decision | P0 | ACCEPTED | Shared native query and OCR detector, existing table import/render retained | Yes |
## 4. Next production batches
1. L02: per-region source visibility and mixed ownership. 16 benchmark pages, 16 paired source readings, 2 image placements, 3 source classes. Prefer existing immutable evidence and rasterizer over new parser.
2. L03: unified form/table structural inference, source fill/border/font roles. 9 structures, 8 pairs, 27 signed values, 6 unrelated layouts. Extend native scene and Table Pro, not a second grid kernel.
3. L04: layout-aware downstream projection and real rendered fidelity. 16 source pages, 2 conversion modes, 12 real documents, 30 rendered pages; reuse Writer exporter. No merge without explicit Owner approval.
