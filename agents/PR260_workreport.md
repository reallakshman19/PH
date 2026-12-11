# R11 — PDF-to-editable-DOCX production engineering
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Preserve canonical source reading ownership; improve physical and semantic Word reconstruction |
| Source | Owner R11 governing assignment, 2026-12-11 |
| PR | #260 DRAFT OPEN; no merge authorized |
| Branch | fix/r11-source-custody-docx |
| Base | 4f84e30f5767f931a8be1f7a5ff607d27499c76c |
| Current HEAD | Production 7b699b42c9abeea1a3cd0cf0105dddc55cf42855; report-only commit follows; resolve branch ref for exact latest HEAD |
| Stage | Stage 2 consolidated implementation; scoped evidence available |
| Last completed | Five production slices, seven scoped falsifiers, two-mode native replay |
| Engineering status | Implemented source review, receipt, image geometry, furniture deduplication, TOC line separation; integrated acceptance pending |
| Exact next action | Execute five follow-up tasks below; finish application-level custody, receipts, physical and semantic fidelity |
### Handover in 60 seconds
Main unchanged at 4f84e30f. PR260 production candidate 7b699b42c9abeea1a3cd0cf0105dddc55cf42855; draft, not merged. Five slices wired through existing source review/export/reconstruction. Owner-source native-path replay: 16/16 review associations, 0 foreign targets, 25 distinct TOC paragraphs vs 7 baseline, 10/10 exact native-path table matrices both modes, independent LO render 18→18 flow and 17→17 layout; actual full owner latest 19 pages vs 16 original remains unresolved. Page 4 raster OCR partial; verified image footprints not carried into replay exporter. Highest risk: full application export and persistence not proven. Browser navigation unavailable (administrator policy); actual CI preview smoke passed. Continue five tasks without adding gates or revealing hidden text. No merge.
## 1. Mission and engineering intent
Source PDF remains canonical and unmodified. Distinguish visible content, suppressed native references, visible OCR alternatives and explicit review; no hidden/redacted text in default export, no invented readings, no document-specific literals or runtime gates. Reuse native PDF, OCR, Table Pro, Writer V2 and existing exporter. R11-A source custody first; R11-B physical layout; R11-C semantic structure. Raw owner documents, source readings and screenshots remain in restricted storage.
## 2. Mission status
| Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Main reconciliation | P0 | DONE | 1 | exact commit/deployment |
| Owner artifact baseline | P0 | DONE | 1 | actual XML, independent renderer |
| Page 4 loss at native/raster boundary | P0 | VALIDATED | 1 | 16→0 associations at four scales |
| R11-A custody / review / persistence / actual exports | P0 | IN_PROGRESS | 2 | review+receipt wired; 16/16 references; full UI/persistence pending |
| R11-B measured physical layout | P0 | IN_PROGRESS | 2 | verified geometry/furniture scoped pass; 18/17 native replay pages unchanged |
| R11-C editable semantic fidelity | P1 | IN_PROGRESS | 2 | 25 separate TOC paragraphs; editable leaders and exact engineering values pending |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | VALIDATED | Kernel retains 16/16 source associations and stable page identity; full persistence pending | yes |
| ISS-002 | Defect | P0 | INVESTIGATING | All-suppressed grid has zero nonempty anchor; no raster transfer | yes |
| ISS-003 | Defect | P0 | ACCEPTED | Physical overflow 3 pages and duplicate furniture | yes |
| RISK-001 | Risk | P0 | ACCEPTED | Revealing concealed/intentional redaction by default | yes |
| RISK-002 | Risk | P1 | ACCEPTED | Existing draft PR255 overlaps ownership/export and is 155 commits behind Main | yes |
| RISK-003 | Risk | P1 | IMPLEMENTED | Inherited toolbar ref lint corrected; OCR CI lint passes; full frontend CI running | yes |
| DEC-001 | Decision | P0 | ACCEPTED | Keep source custody independent of visible projection; avoid another engine | yes |
| QST-001 | Question | P0 | INVESTIGATING | Full UI and actual OCR export entry point trace pending | yes |
## 4. Validation / falsifiers
Baseline only: actual native reading 16/16, loss at each of 4 real raster scales, latest actual OOXML 0/16, 8/8 earlier exact matrices, 19-page independent render. Original source and output hashes matched. No production package yet completed; its 3 critical / 2 general falsifiers remain due. Browser blocked by environment; local real Skia/Node compatibility adapter used for deployed native kernel, no mocks.
## 5. Next consolidated production tasks (five, reconciled)
| Task | Quantitative acceptance | Justification versus alternative |
|---|---|---|
| R11-A1b review/persistence | 16/16 source refs; 8 exact row pairs; 3 save/reopen, undo/cancel, export journeys | Preserve canonical custody, not auto-reveal unpainted content |
| R11-A2b complete export provenance | 2 entry points × 2 modes, 4 receipts, source/output hash, build/revision/run IDs and timings | Extend common exporter, not separate benchmark-only pipeline |
| R11-B1b physical geometry | 16 pages, 2 actual logos, 19 hold rows, >=100 geometry anchors (median/p95), preserve original 8 matrices and all recovered valid matrices | Source-aware layout and table reconstruction, not fixed margins or blanket scaling |
| R11-B2b furniture/pagination | 15 body-page boundaries; 16-page source-layout target; no extra blank overflow; repeated header/footer/page fields | Semantic ownership and measured layout budget, not dropping content |
| R11-C1b semantic Word structure | 25 TOC entries with native tab leaders, 27 exact engineering values, 6 node IDs, 9 load/design rows, 7 reference/drawing rows | Reconstruct editable OOXML from verified source, not literal patching |
For each completed task: >=5 critical +2 general falsifiers. Consolidate implementation and testing. No merge.

## Stage 2 — Candidate source custody checkpoint (2026-12-11)
PR: https://github.com/reallakshman19/PH/pull/260 (draft, unmerged). Production HEAD: bda2eaf9cb2438b3184a205b43c85e8583f82b6c; report-only commit follows. Six files changed. R11-A remains IN_PROGRESS; R11-B/C NOT_STARTED. Candidate uses a page-scoped native source reference ledger, keeping original cell/run IDs, geometry, page identity, and suppressed-run references separate from visible OCR. No concealed literal storage, automatic reveal, alternate conversion engine or runtime gates. Restore clones allowed ledger fields; evidence key includes ledger. Exact candidate source blob hashes checked against repository and executed with deployed PDF.js and real Skia rasterizer; not a complete rebuilt browser application.

| Scoped falsifier | Result |
|---|---|
| CF1: all 16 suppressed cell associations retained at 1x,2x,3x,4x | PASS 4/4, 16/16 each |
| CF2: exact original cell/run ownership and geometry, unique references | PASS at all four scales |
| CF3: unchanged visible cells/words, no concealed text field | PASS at all four scales |
| GF1: JSON round trip / reference cloning / repeat deduplication | PASS scoped kernel |
| GF2: visible blocks and words on independent pages 2,5,6 unchanged | PASS 3/3; pages 1,3 not tested due to native canvas dependency |

These are scoped falsifiers only; complete package falsifiers, actual UI save/reopen, four real export journeys and before/after candidate DOCX remain unexecuted. No claim of recovered visible cell content or improved Word pagination. Main frontend lint failed independently of this candidate; candidate CI not yet established. Browser launch/navigation unavailable in current environment. Preserve owner-only source and output; share aggregate counts only.

## Current concept note
Canonical immutable PDF is the authority. Preserve source ownership separately from visible projection and from explicit owner-approved recovery. The next agent should wire the ledger through actual review/transfer and export/save-reopen, without revealing non-painted readings by default. Then solve physical reconstruction and editable semantic structure using existing engines. Current checkpoint is a production source-custody slice, not R11-A completion. Never merge without Owner approval.

## 6. Stage 2 — five-task production continuation (2026-12-11)
Production commits 306be388ba93a7089bbf07e6e7446f5a7f90d7bf and 7b699b42c9abeea1a3cd0cf0105dddc55cf42855. Five slices implemented; no whole package declared DONE. New modules modular; existing large files retained. A1 source-reference review panel and stable PageGraph binding on reorder, no concealed literal reveal; A2 optional JSON receipt in shared exporter, source/output SHA256 and settings, build/run ID and timing still incomplete; B1 verified image footprint/order and measured footer budget; B2 coincident recurrent furniture dedup, retain distinct occurrences; C1 native TOC line separation (literal leader dots remain). Also fix inherited React callback-ref lint. 
Scoped falsifiers 7/7: CF1 16/16 owner refs with reorder; CF2 zero foreign/competing refs; CF3 same-place duplicate removed, distinct preserved; CF4 actual two image geometry witnesses and phantom rejected; CF5 25 source TOC lines preserved; GF1 exact source/output hashes, no private warning text; GF2 normal prose reflow unchanged. Exact source blobs exercised through compatibility adapters with deployed Main compiled modules, not a rebuilt browser. Actual source 16-page extraction, real runner 15 success + page 4 partial; full OCR engine unavailable locally. Main/candidate native DOCX flow and source-layout exported and rendered in LibreOffice; 7→25 separate TOC paragraphs, 10/10 table matrices byte-text exact per mode, rendered 18→18 flow and 17→17 layout; no verified image crops in this replay, page 4 blank readings still unresolved. No pagination success claimed. Owner-only archive uploaded and checksum verified; shared records aggregate only. CI at production HEAD: Guards, V3.1 Relay, OCR Workflow Certification (322 tests/31 files, lint and build), Pages preview build+Chromium smoke successful; Frontend CI and WP05 running when checked. New focused source tests also exercised in local scoped harness; not claim they ran in OCR workflow's enumerated suite. Administrator policy prohibits local browser navigation; no bypass. IR Stage 1 source-first prompt updated, Stage 2 producer packet and concept updated separately; no independent reviewer return or approval claimed. Owner-only artifacts kept private. 
