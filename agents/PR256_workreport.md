# DOCX-IR A2+C1 — Work report
## 0. PR Mission Control
| Field | State |
|---|---|
| Mission | Preserve physical source page, computed reading order, measured native heading size |
| Source task | DOCX-IR A2+C1; owner authorized next two tasks |
| PR | #256 (draft OPEN; stacked on #255) |
| Branch | feat/docx-ir-a2-c1-source-semantics |
| Base | 622be4644136ac44824db8c88bf6ef82e504ad86 (PR255; stacked to preserve running CI) |
| Current HEAD | production commit d95363ec07913feb24c69e8baba41ff5c7e02ad6; report rename direct descendant |
| Current stage | 2 — scoped implementation |
| Last completed stage | B1-R2 test-oracle repair; B1-R3 CI in progress |
| Engineering status | IMPLEMENTED, execution pending |
| Exact next action | Check both exact-head CI runs; run 27 new cases and original authentic-page replay |
Handover in 60 seconds: PR255 exact head has five successful PR workflows and portable/browser work running. Do not restart its CI. A2 uses the existing converter; no new model or exporter. Highest risk: valid DOCX with lost selected page or wrong reading order. Scoped fixes committed; next verify 27 cases and extend authentic-source matrix.
## 1. Mission and Engineering Intent
Preserve editable engineering document semantics with source ownership and consistent publication. Existing Writer and OCR remain authoritative. No new gates, mocks, defaults, merge, or private fixture publication. This contribution is SELF_REVIEW.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| B1-R3 exact-head CI | P1 | INVESTIGATING | 1 | 5/6 workflows completed, frontend running |
| A2 source page identity | P1 | IMPLEMENTED | 2 | converter pageIndex fallback differs from physical export |
| A2 reading order | P1 | IMPLEMENTED | 2 | converter assigns docxOrder only on native structured pages; serializer resorts raw rect |
| C1 native heading typography | P2 | IMPLEMENTED | 2 | measured block size overridden by semantic heading defaults |
| 12 docs/30 pages and full product falsifiers | P1 | NOT_STARTED | 1 | full benchmark remains pending |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | Critical | IMPLEMENTED | sparse pageNumber-only selection can disappear in direct DOCX remap | Yes |
| ISS-002 | defect | High | IMPLEMENTED | Writer second sort loses OCR column/rotated order | Yes |
| ISS-003 | defect | High | IMPLEMENTED | measured native heading size not expressed as explicit inline style | Yes |
| DEC-001 | decision | High | DONE | stacked branch based on PR255 exact head; leave its CI intact | Yes |
| RISK-001 | risk | High | INVESTIGATING | existing authored element order and image insertion must not regress | Yes |
| IMP-001 | improvement | High | DEFERRED | full source-run provenance, paragraphs, sections, mixed-page and scale suite | Later A2/C2/E |
Stage 1 recorded before production implementation.

## 4. Stage 2 — Implementation and verification plan
Shared resolveOcrSourcePageIndex: moved existing physical index policy into a 12-line helper, reused by Writer conversion, Markdown physical scope, DOCX image placement, and OCR correction derivation. Valid explicit pageIndex wins, then original pageNumber, then array position. Writer conversion retains resolved order for every OCR page; existing image marker order remains shared. Native measured heading size encoded in existing Lexical font-size style when within supported renderer range, authored defaults unchanged. No new settings or fallback values. Test suite: 24 rotation × size combinations (0/90/180/270 × 8/10/12/16/20/24 pt); direct DOCX selected-page text/order/heading/size; explicit-vs-legacy source identity; correction isolation and immutability. Tests authored, NOT_RUN. ISS-001/002/003 implementation committed; closure requires actual output evidence. Legacy ocrMarkdownProjection.ts is already >600 lines (3231 after extracting helper); no expansion, full decomposition deferred to avoid unrelated regression. New modules 12 and 67 lines; remaining modified code modules <600. No private source committed. Stage 2 report renamed to PR256_workreport.md.
## 5. Next two tasks
1. B1-R3: inspect PR255 6 focused tests and 6 CI workflows, authentic page7 82 slots/2 tables direct recognition/DOCX, 5 product falsifiers. Preserve working importer.
2. A2+C1 follow-up: 27 new focused tests, 12 documents/30 pages, 6 mixed-page cases, full source-run/paragraph and section fidelity. Prefer existing native evidence and Writer over a separate model. PR256 targets PR255 branch; retarget to main only after explicit owner-approved dependency merge. No merge.

## 6. Five-package integration checkpoint
Owner requested all five packages, not micro-coding. Reconciled PR255: portable suite and four browser shards passed; release workflow still running at initial check. PR256 prior head failed TS1030 (duplicate export token introduced by contributor); corrected in this integrated commit. Work items: (01) shared physical source-page ownership, duplicate advisory and editable unlocated text recovery; (02) configurable source sheet size/section changes; (03) full logical grid width, merged span widths, row heights and native nested tables; (04) cooperative cancellation through packing, page-boundary yield and direct ArrayBuffer packaging; (05) verified linear math as native OMML; unsupported/unverified math retained as editable text with warning. Existing engine and serializer reused. No new blocking admission, no merge. Full table-recognition extensions, semantic header/footer/typography, complex caption ownership, complex equations/RTL and 10/158/500 page performance measurements remain open. New publication tests run through existing OCR CI on stacked branch, no new qualification workflow. All new behavior UNVERIFIED until tests run. Legacy Markdown module remains oversized but reduced. No private source published.

### Stage 3 — integrated candidate reconciliation
PR255 exact head 622be464: portable 6301 passed, 5 skipped, 0 failures; all 5 focused transfer cases and 8 native real-table tests passed; all 4 browser shards and full release job passed (run 48478521190). PR256 integrated commit 3bd3612 addressed earlier TS1030; static inspection found a malformed JSX concatenation, escaped recovery line breaks and a missing test resolver argument; corrected before final candidate. Task 05 additionally associates only explicit adjacent figure captions with unique measured ownership; no speculative caption matching. Added 6 integrated publication test cases; latest-head execution not yet observed. Falsifier controls authored across C1 text/recovery, C2 sections, C3 native nested/merged grid, G1 verified math and caption ownership, G2 cancellation/restart. Actual full benchmark remains outstanding; do not claim all five packages completed. Current exact action: run existing OCR and WP05 CI, expand source recognition and advanced tables using independent real source matrices. All work stays in draft PR256; no merge.

Stage 3 repeat CI: d9dda51 failed TS2554 in the nested-table regression fixture, not production code. Test resolver requires explicit undefined. Corrected the omitted argument; latest head execution pending. Actual private benchmark via compiled PR255 ancestor 2085288: imported both source-derived tables and published 10,173-byte DOCX via actual Writer serializer; XML 82/82 exact, two native tables and superscript; LibreOffice opens and renders two pages. Column widths equalized in older serializer and the second table spills across the page boundary. Authentic extraction was independent of app recognition; no integrated recognition or new-head fidelity claim. No private output in repository.
