# PR258 — Shared document layout intelligence
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Recover source layout once for OCR, Writer, table extraction and DOCX |
| Source | Owner benchmark audit and approved L02–L04, Dec 10, 2026 |
| PR | [258](https://github.com/reallakshman19/PH/pull/258) draft OPEN |
| Branch | feat/shared-document-layout-intelligence |
| Base | 3898f162ed672b738d8d99855c3e693608f0ee1a |
| Production head before report/test commit | 971ea23e46940c16140bc489350e7b3eb54e94ac |
| Current stage | 3 — L02–L04 integrated implementation and validation |
| Last completed | Stage 2 source RCA and paired-row implementation |
| Engineering status | IMPLEMENTED in candidate; independent rendered validation pending |
| Exact next action | Inspect exact-head CI and run owner benchmark against candidate, fix actual failures; no merge. |
### Handover in 60 seconds
L01 compile failure in old candidate traced to undefined pageIndex in pairedRowStructure and corrected. The prior numeric-caption path is retained for numeric matrices. L02 adds negative raster evidence reconciliation and unique image placement owners. DOCX image-text consumption is explicitly configurable and disabled by default; original OCR remains editable. L03 propagates measured native cell fills, borders, font/size and geometric alignment through existing table import. L04 reuses existing writer and DOCX renderer for page geometry, repeated header/footer fields, measured block indents/gaps and fixed-width native tables. Full Word visual parity is not implied: flow and font substitution still matter. Owner page 4 contained stored but effectively clipped text in independent renderers; never automatically expose intentionally hidden content. Highest risks are actual PDF.js run segmentation and false geometry association; execute prior five falsifiers, new actual-PDF tests and compiled browser clipping test. Restricted owner document not committed.
## 1. Mission and Engineering Intent
Preserve source relationships, geometry, editable values and source appearance across OCR, native tables, Writer and Word without replacing the existing OCR, Table Pro or serializer. No keyword-specific glossary path, no artificial product gates. Negative uniform paint is not positive glyph recognition. Source clipping may be intentional; the original PDF is not altered. Preserve default editable text unless the owner selects image-only text in layout mode.
## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Source clipping and semantic RCA | P0 | DONE | 1 | Independent owner-document render and source operations |
| L01 shared paired rows and numeric contrast | P0 | IMPLEMENTED | 2–3 | pairedRowStructure; undefined pageIndex corrected |
| L02 source-native/render disagreement | P0 | IMPLEMENTED | 3 | nativeRegionVisibility + existing PDF rasterizer |
| L02 unique image ownership | P0 | IMPLEMENTED | 3 | imageRegionOwnership; OCR and DOCX opt-in projection |
| L03 source table appearance | P0 | IMPLEMENTED | 3 | nativeTableAppearance; table import and writer cell style |
| L04 layout-aware Word | P0 | IMPLEMENTED | 3 | sourceDocxPageSetup; runningFurniture; sourceBlockLayout; existing serializer |
| New critical/general falsifier tests | P0 | IMPLEMENTED | 3 | actual PDF/OOXML tests, browser clipping journey, prior paired-row tests |
| Exact-head CI and owner benchmark | P0 | NOT_STARTED | 3 | candidate needs execution, no claim of pass |
| Full complex form and rendered fidelity closure | P0 | INVESTIGATING | 4 | owner benchmark and independently rendered comparison pending |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | P0 | IMPLEMENTED | Caption/numeric predicate excludes uncaptained text tables | Yes |
| ISS-002 | defect | P0 | IMPLEMENTED | XY-cut separation loses paired relations | Yes |
| ISS-003 | defect | P0 | IMPLEMENTED | Native/render discrepancy; regional negative evidence | Yes |
| ISS-004 | defect | P0 | IMPLEMENTED | Page geometry and typography lost in export | Yes, partial fidelity |
| ISS-005 | defect | P0 | IMPLEMENTED | Partial OCR claims retain stale bounds | Yes |
| ISS-006 | defect | P0 | IMPLEMENTED | Image placement text duplication and ownership | Yes |
| ISS-007 | defect | P0 | IMPLEMENTED | Previous undefined pageIndex compile failure | Yes |
| RISK-001 | risk | P0 | INVESTIGATING | False association of independent prose columns | Yes |
| RISK-002 | risk | P0 | INVESTIGATING | Nonuniform render is not proof of glyph identity; clipped source may be intentional | Yes |
| RISK-003 | risk | P0 | INVESTIGATING | Complex forms and independent Word layout/repagination | Yes |
| DEC-001 | decision | P0 | ACCEPTED | Reuse shared native query, OCR, Table Pro and Writer | Yes |
| DEC-002 | decision | P0 | ACCEPTED | Image-owned OCR remains editable unless explicit option selected | Yes |
## 4. Next three production batches
1. L02 closure: run 16 source pages, compare 16 clipped readings, 2 image placements and 3 source classes; assess actual browser raster behavior and performance. Prefer existing evidence pipeline rather than alternative OCR engine.
2. L03 closure: run 9 structures, 8 pairs, 27 signed values and 6 unrelated layouts; resolve source fill, border and complex-form failures using current Table Pro rather than a duplicate topology model.
3. L04 closure: run 16 source pages and both modes, plus independent 12-document/30-rendered-page corpus when available; compare measured geometry, native editable content and pagination using real renderers rather than XML-only claims.
No merge without explicit Owner approval.
