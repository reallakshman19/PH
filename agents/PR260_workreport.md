# R11 — PDF-to-editable-DOCX production engineering
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Preserve canonical source reading ownership; improve physical and semantic Word reconstruction |
| Source | Owner R11 governing assignment, 2026-12-11 |
| PR | Pending; no merge authorized |
| Branch | fix/r11-source-custody-docx |
| Base | 4f84e30f5767f931a8be1f7a5ff607d27499c76c |
| Current HEAD | Initialized from Main; read branch ref for current report commit |
| Stage | Stage 1 baseline reproduction; initializing Stage 2 |
| Last completed | Main/deployed artifact and actual owner source reconciliation |
| Engineering status | Confirmed destructive source associations; production change not yet implemented |
| Exact next action | Preserve nonvisible native source references independently of visible projection; verify all call paths and review/persistence identity |
### Handover in 60 seconds
Main is PR259 merge, deployed Pages run 48750155872 success, Frontend run 48750155856 lint failed; four browser shards and E2E passed. PR255 diverges 13 ahead/155 behind; do not merge/reuse whole branch. Owner-only original and exports independently fingerprint-verified. Latest DOCX 11 tables, 88 rows, 323 cells, 19 physical pages vs 16 source; all 8 previous matrices preserved. Deployed native extraction read 16/16 nonempty cells and associated source IDs on source page 4; actual PDF.js + Skia rasterization at scales 1,2,3,4 cleared all 16 associations (20→4 words) and marked cells suppressed. Source render body is nearly invisible; do not restore hidden text automatically. Browser navigation unavailable in current environment, scoped compiled-kernel evidence is not a full OCR-to-DOCX test.
## 1. Mission and engineering intent
Source PDF remains canonical and unmodified. Distinguish visible content, suppressed native references, visible OCR alternatives and explicit review; no hidden/redacted text in default export, no invented readings, no document-specific literals or runtime gates. Reuse native PDF, OCR, Table Pro, Writer V2 and existing exporter. R11-A source custody first; R11-B physical layout; R11-C semantic structure. Raw owner documents, source readings and screenshots remain in restricted storage.
## 2. Mission status
| Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Main reconciliation | P0 | DONE | 1 | exact commit/deployment |
| Owner artifact baseline | P0 | DONE | 1 | actual XML, independent renderer |
| Page 4 loss at native/raster boundary | P0 | VALIDATED | 1 | 16→0 associations at four scales |
| R11-A custody / review / persistence / actual exports | P0 | IN_PROGRESS | 2 | baseline confirmed; implementation pending |
| R11-B measured physical layout | P0 | NOT_STARTED | 2 | 19 vs 16 page baseline |
| R11-C editable semantic fidelity | P1 | NOT_STARTED | 2 | pending |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | VALIDATED | Visibility removes all 16 cell run references at native-to-raster boundary | yes |
| ISS-002 | Defect | P0 | INVESTIGATING | All-suppressed grid has zero nonempty anchor; no raster transfer | yes |
| ISS-003 | Defect | P0 | ACCEPTED | Physical overflow 3 pages and duplicate furniture | yes |
| RISK-001 | Risk | P0 | ACCEPTED | Revealing concealed/intentional redaction by default | yes |
| RISK-002 | Risk | P1 | ACCEPTED | Existing draft PR255 overlaps ownership/export and is 155 commits behind Main | yes |
| RISK-003 | Risk | P1 | INVESTIGATING | Main frontend CI lint failure; deployed Pages succeeded | yes |
| DEC-001 | Decision | P0 | ACCEPTED | Keep source custody independent of visible projection; avoid another engine | yes |
| QST-001 | Question | P0 | INVESTIGATING | Full UI and actual OCR export entry point trace pending | yes |
## 4. Validation / falsifiers
Baseline only: actual native reading 16/16, loss at each of 4 real raster scales, latest actual OOXML 0/16, 8/8 earlier exact matrices, 19-page independent render. Original source and output hashes matched. No production package yet completed; its 3 critical / 2 general falsifiers remain due. Browser blocked by environment; local real Skia/Node compatibility adapter used for deployed native kernel, no mocks.
## 5. Next consolidated production tasks
R11-A: 16 source associations; 8 paired rows; four full actual export journeys; explicit source review and save/reopen. R11-B: 16 pages, 2 logos, 11 matrices, >=100 geometry anchors; source and flow modes. R11-C: 25 TOC entries, 27 engineering values and 6 node IDs; 4 export and 3 persistence journeys. No auto merge.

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
