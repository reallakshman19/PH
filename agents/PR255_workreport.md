# DOCX-IR A1+B1 — PR #255 work report

## 0. PR Mission Control
| Field | Current state |
|---|---|
| Mission | Source-faithful engineering table transfer to Writer, CSV and DOCX |
| Source issue/task | DOCX-IR A1+B1, Owner authorized start |
| PR | #255, draft OPEN, not merged |
| Branch | fix/docx-ir-a1-b1-table-transfer |
| Base commit | 204a7365e6f3cbbdbf03d241ae91a2b2519573bc |
| Current HEAD | Production-code commit 1e33aa7990ec7124d48e4bd6ddca16514da3e8f4; this report rename is its direct descendant. Read PR head for exact test identity. |
| Current stage | Stage 2 — first implementation checkpoint |
| Last completed stage | Stage 1 — source findings and intended implementation recorded before code |
| Engineering status | IMPLEMENTED (bounded review/correction repair); production execution not yet verified |
| Exact next action | Inspect exact-head CI logs for all five new tests, then replay private page 7 through real browser and inspect DOCX/CSV |

### Handover in 60 seconds
Review round trip previously dropped cell runs and row height. Direct table-cell correction updated text but left stale runs; canonical importer then discarded formatting. OcrPanel already passes correctedResult to export, so no duplicate correction pipeline is needed. Production repair reuses editRuns/runsFor. Five new real-module regression cases are committed. Authentic page 7 app replay, full source mapping, source style/geometry and cancellation benchmarks remain outstanding. Highest risk: correct-looking table with wrong ownership or script. Next: exact-head CI, then original-byte replay in permitted environment.

## 1. Mission and Engineering Intent
Deliver editable table data without altering engineering values or silently losing source script formatting. Reuse Table Pro, Writer V2 and existing exporters. No new engine, no gates, no merge. Owner fixture remains private. Contributor role: SELF_REVIEW on changes; Stage 1 remains separate. The first patch is NOT a complete PDF-to-DOCX converter or proof of authentic page 7 behavior.

## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Trace correction route | P1 | DONE | 1 | OcrPanel correctedResult at lines 508–511 |
| Review transfer | P1 | IMPLEMENTED | 2 | ocrTableReviewModel retains runs and heights; edit/revert maintains run content |
| Correction run fidelity | P1 | IMPLEMENTED | 2 | ocrCorrections uses existing editRuns on table-cell correction |
| Focused tests | P1 | IMPLEMENTED | 2 | docxIrTableTransfer.test.ts, five cases, execution pending |
| Authentic page 7 application replay | P1 | INVESTIGATING | 2 | private fixture locally received, GitHub DNS unavailable for local clone |
| Product falsifiers | P1 | NOT_STARTED | 2 | no actual product replay or cancellation workload |
| Full source ownership trace | P1 | IN_PROGRESS | 2 | original cell IDs retained by importer; source run provenance across Writer remains open |

## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | High | IMPLEMENTED | Review round trip drops run formatting and row height | Yes |
| ISS-002 | defect | High | IMPLEMENTED | Corrected cell leaves stale rich runs | Yes |
| QST-001 | question | Critical | INVESTIGATING | Actual first divergence on Owner page 7 | Yes |
| DEC-001 | decision | High | DONE | Do not apply corrections twice; parent supplies correctedResult | Yes |
| RISK-001 | risk | High | INVESTIGATING | Native DOCX and authentic browser execution not established | Yes |
| IMP-001 | improvement | High | ACCEPTED | Preserve source run provenance across Writer, including persistence and structural edits | Yes |
| IMP-002 | improvement | Medium | DEFERRED | Rich header semantics and source dimensions in multi-section export | Later B2/C |
| RISK-002 | risk | High | INVESTIGATING | Word rendering and cancellation/recovery are not covered by focused module tests | Yes |

### Detailed entries
ISS-001: ocrTableReviewModel.ts — reviewed data copied text and topology but not rich runs or heights. Engineering consequence: superscripts and row geometry lost, including unedited cells. Chosen fix: carry existing canonical runs and measured height; editRuns preserves unchanged formatting, reverting restores original runs; existing structure reconciler retained. Test C1/C2/C3 written, NOT_RUN.
ISS-002: ocrCorrections.ts — correction changed cell.text while retaining original runs; runsFor later detects mismatch and falls back to plain text. Chosen fix: update runs using existing editRuns without changing raw result; no new settings or engine. Test G1/G2 written, NOT_RUN.
QST-001: Original private source page 7 contains two native ruled tables; actual app conversion remains unexecuted. Do not treat synthetic data or source extraction as app replay.
DEC-001: OcrPanel passes correctedResult to OcrStructuredExportPanel, which supplies it to DOCX download. Earlier hypothesis that DOCX omitted corrections is narrowed to downstream fidelity, not absent correction wiring.
RISK-001: Local clone failed DNS resolution. GitHub connector allowed branch/commit/PR. No Windows D: access; Chromium exists locally but app build not available. Exact-head CI to be read, private replay stays outstanding.
IMP-001: Existing native run IDs are present in OCR cell structure; full persistent source ownership requires careful mutation semantics. No new parallel store.
IMP-002: Native header runs may be flattened by synthetic header mode; source page geometry and true section boundaries are remaining scope.
RISK-002: C1–C3/G1–G2 names in focused tests correspond to bounded checks, not full product falsifiers. Resource cancellation, revision changes, real browser and external Word rendering still NOT_RUN.

## 4. Evidence and falsification
- C1 unit edit/revert with superscript; C2 merged owner, signed value, blank row, height and CSV; C3 actual native Word XML; G1 source immutability and corrected CSV; G2 cross-document and repeat conversion. Five tests authored; execution NOT_RUN at report rename.
- All use generated input data and actual production modules, no mocked engine.
- Product scope: authentic source text/order, exact 82 cell positions, Word/LibreOffice editing, source revision and cancellation/recovery remain pending.
- No private source bytes or values included in repository.
- Stage 2: rename PR_PENDING_workreport.md to PR255_workreport.md; retain one report.

## 5. Next two tasks
1. B1 verification: 5 focused tests, exact-head CI; authentic page 7 2 tables/82 positions across source, Writer and DOCX/CSV, 3 checkpoints and 5 product falsifiers. Prefer verifying actual transfer over another detector.
2. A2+C1: 12 docs/30 pages, 6 mixed-page cases, 24 typography/transform variants. Expand only after measuring first slice; preserve existing architecture.
