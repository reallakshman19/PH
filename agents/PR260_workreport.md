# R11 — PDF-to-editable-DOCX production engineering
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Preserve canonical source reading ownership; improve physical and semantic Word reconstruction |
| Source | Owner R11 governing assignment, 2026-12-11 |
| PR | #260 DRAFT OPEN; no merge authorized |
| Branch | fix/r11-source-custody-docx |
| Base | 4f84e30f5767f931a8be1f7a5ff607d27499c76c |
| Current HEAD | Production 662664da1479bb374d94922655da0d7c9ed0e459; typed tests 62fd3faeb8f9a7d0d56c74c6a4086361ed835199; resolve live report HEAD |
| Stage | Stage 2 consolidated implementation; scoped evidence available |
| Last completed | Five follow-up slices; seven scoped falsifiers; actual two-mode native replay with image crops and editable leaders |
| Engineering status | Source-layout 16 pages; two logos and 25 native leaders; full UI, page 4 reading recovery, geometry and flow overflow remain open |
| Exact next action | Execute R11-A3/A4/B3/B4/C2 below; use current full-app CI and actual owner files |
### Handover in 60 seconds
PR260 draft, unmerged, Main baseline 4f84e30f. Five follow-up production slices committed at 662664da, typed tests at 62fd3fae. Exact four local source blobs verified and actual owner PDF processed through compiled production helpers with real Skia adapter (not rebuilt candidate). Native-path 17→16 layout pages, 18→19 flow, 2 logos, 14-row cover table, 11 tables/88 rows/323 cells, 10/10 previous matrices retained, 25 native right-dot tab leaders, 33 signed values/node IDs match owner DOCX. 526 exact unique-word geometric anchors median 7.97 pt/p95 22.70 pt miss target. Page 4 independent Tesseract sees 15 visible words; 16 suppressed cell references retained, 0 recovered paired rows; no automatic reveal. Highest risk full app custody and all four UI/receipt journeys unproven, flow has one unintended blank. Guards, Relay, OCR Workflow and Pages preview successful at typed-test HEAD; two workflows running. Continue five tasks, no merge.
## 1. Mission and engineering intent
Source PDF remains canonical and unmodified. Distinguish visible content, suppressed native references, visible OCR alternatives and explicit review; no hidden/redacted text in default export, no invented readings, no document-specific literals or runtime gates. Reuse native PDF, OCR, Table Pro, Writer V2 and existing exporter. R11-A source custody first; R11-B physical layout; R11-C semantic structure. Raw owner documents, source readings and screenshots remain in restricted storage.
## 2. Mission status
| Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Main reconciliation | P0 | DONE | 1 | exact commit/deployment |
| Owner artifact baseline | P0 | DONE | 1 | actual XML, independent renderer |
| Page 4 loss at native/raster boundary | P0 | VALIDATED | 1 | 16→0 associations at four scales |
| R11-A custody / review / persistence / actual exports | P0 | IN_PROGRESS | 2 | ledger-based grid anchor and v2 receipt wiring; real full OCR/persistence pending |
| R11-B measured physical layout | P0 | IN_PROGRESS | 2 | 16 rendered layout pages, 2 logos, 11 matrices; flow 19, geometry above target |
| R11-C editable semantic fidelity | P1 | IN_PROGRESS | 2 | 25 right-dot leaders and 33 numeric/node values match owner output; full UI/persistence pending |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | VALIDATED | Kernel retains 16/16 source associations and stable page identity; full persistence pending | yes |
| ISS-002 | Defect | P0 | IMPLEMENTED | All-suppressed grid now has unique structural custody anchor; no actual recovered text claimed | yes |
| ISS-003 | Defect | P0 | IN_PROGRESS | Source layout 16 in partial replay; flow 19 and geometry residual remain | yes |
| RISK-001 | Risk | P0 | ACCEPTED | Revealing concealed/intentional redaction by default | yes |
| RISK-002 | Risk | P1 | ACCEPTED | Existing draft PR255 overlaps ownership/export and is 155 commits behind Main | yes |
| RISK-003 | Risk | P1 | IMPLEMENTED | Inherited toolbar ref lint corrected; OCR CI lint passes; full frontend CI running | yes |
| DEC-001 | Decision | P0 | ACCEPTED | Keep source custody independent of visible projection; avoid another engine | yes |
| QST-001 | Question | P0 | INVESTIGATING | Full UI and actual OCR export entry point trace pending | yes |
## 4. Validation / falsifiers
Baseline only: actual native reading 16/16, loss at each of 4 real raster scales, latest actual OOXML 0/16, 8/8 earlier exact matrices, 19-page independent render. Original source and output hashes matched. No production package yet completed; its 3 critical / 2 general falsifiers remain due. Browser blocked by environment; local real Skia/Node compatibility adapter used for deployed native kernel, no mocks.
## 5. Next consolidated production tasks (five, reconciled)
| Task | Priority | Focus | Quantitative acceptance | Justification versus alternative |
|---|---|---|---|---|
| R11-A3 | P0 | Visible reading recovery and correction | 8 paired rows, 16 cell refs; compare actual raster readings, explicit manual correction, 3 save/reopen/undo/cancel journeys | Recover only verified visible readings; no hidden literal injection |
| R11-A4 | P0 | Native export and receipt integration | 2 entry points × 2 modes = 4 real journeys and v2 receipts; current revision/build/run IDs and hash/timing | Extend existing shared command/export, not benchmark-only workflow |
| R11-B3 | P0 | Physical anchor fidelity | 526 existing word anchors; target median ≤2 pt, p95 ≤5 pt; 16 pages, 2 logos, 11 matrices; measure source typography and furniture | Fix measured geometry rather than blanket font shrink |
| R11-B4 | P0 | Flow page budget and images | Remove 1 unintended blank overflow; reduce 19 rendered flow pages without losing 14 cover rows, 19 hold rows, 11 tables, 2 logos | Reconcile intrinsic table/figure size and page break placement, not deleting content |
| R11-C2 | P1 | Semantic and engineering fidelity | 25 native leader entries, 33 signed values/node IDs, 9 load/design rows and 7 reference/drawing rows; 15 page boundaries, 3 persistence controls | Extend existing typography and semantic source ownership rather than literal substitutions |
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

## 7. Stage 2 — five-task follow-up production (2026-12-11)
Production 662664da1479bb374d94922655da0d7c9ed0e459; typed test head 62fd3faeb8f9a7d0d56c74c6a4086361ed835199. A1b allows fully suppressed native grid structural anchor only with unique exact cell custody, matching raster grid and existing exclusive recognized-word checks. No concealed literal read or transfer. A2b adds optional v2 local receipt entrypoint, actual build SHA from environment, revision, UUID and elapsed time; four application journeys NOT_RUN. B1b retains verified image footprints and native structure even when words are absent. B2b uses a compact structural page-break line; no content scale override. C1b converts corroborated single-line native dot-leader lanes into existing Writer right-aligned tab typography on export only. Source evidence immutable. 16 files touched; test types corrected subsequently.
Scoped exact-blob execution 7/7 (CF1 actual 8x2 native grid with 16 custody refs; CF2 absent/foreign/duplicate refs; CF3 shifted cell and reused run; CF4 25/25 TOC projected, terminal values and runs consistent; CF5 insufficient lane/mismatched line; GF1 actual blank hold list not eligible; GF2 immutable 16 pages and unrelated prose). Not seven full application tests. Actual independent Tesseract raster page4 15 visible words; not proof of the 16 suppressed cell readings; zero recovered pairs. Original actual PDF, verified 2 cover image footprints from real PDF rasterizer with local Skia compatibility layer; exact candidate helpers plus adapted compiled Main Writer pipeline, no full candidate browser execution. Before/after: 17→16 layout physical pages, 18→19 flow, 10→11 tables, 74→88 rows, 260→323 cells, 14 cover rows, 19 hold rows, 2 logos, 0→25 OOXML right-dot tab leaders both modes, 10/10 unchanged prior table matrices. 33 numeric/node fields match owner prior DOCX; source-independent detailed verification remaining. 526 unique exact word anchors (source vs rendered layout same page) median 7.97pt, p95 22.70pt; target missed. Visual inspection cover and TOC: both logos and native leaders, cover one sheet. Flow still has one extra blank. Receipts in replay archive are prior schema1, not proof of new v2 UI. CI typed-test head: Guards, Relay, OCR Workflow, Pages preview success; WP05 and Frontend running. No whole package DONE. Owner-only archive https://drive.google.com/file/d/1Y62ZpKtC5_tp5lu_l6OvjRZ95LkaJfbv/view SHA256 bbb56721d724d7d520fb332abf68c7aca27e09968b335d9dbadfd821b662b2e2, uploaded and redownload verified. Shared Drive only aggregate evidence; no raw restricted material. IR source-first prompt and producer packet kept separate. No merge.
