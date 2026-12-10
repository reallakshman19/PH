# DOCX-IR A1+B1 — PR work report
## 0. PR Mission Control
| Mission | Source task | PR | Branch | Base | HEAD | Stage | Status |
|---|---|---|---|---|---|---|---|
| Source faithful engineering tables | DOCX-IR A1+B1 | PENDING | fix/docx-ir-a1-b1-table-transfer | 204a7365e6f3cbbdbf03d241ae91a2b2519573bc | report initialization | 1 | INVESTIGATING |
Handover in 60 seconds: baseline source inspected; OcrPanel passes correctedResult to export. Review path drops rich cell runs, heights; correction updates text without updating runs. Confirm source/actual output via local or CI tests. Highest risk is lost engineering meaning despite valid tables. Next action: preserve review data through existing importer and correction paths.
## 1. Mission and Engineering Intent
Deliver editable table data without altering engineering values or silently losing source script formatting. Reuse Table Pro, Writer V2 and existing exporters. No new engine, no gates, no merge. Owner fixture remains private. Contributor role: SELF_REVIEW on changes; preserve Stage 1.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Trace correction route | P1 | DONE | 1 | OcrPanel correctedResult at lines 508–511 |
| Review transfer | P1 | IN_PROGRESS | 1 | ocrTableReviewModel drops runs and heights |
| Correction run fidelity | P1 | IN_PROGRESS | 1 | ocrCorrections updates cell text only |
| Authentic page 7 application replay | P1 | NOT_STARTED | 1 | private fixture, direct Git clone unavailable |
| Native output/five falsifiers | P1 | NOT_STARTED | 1 | targeted real production tests planned |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | High | ACCEPTED | Review round trip drops run formatting and row height | Yes |
| ISS-002 | defect | High | ACCEPTED | Corrected cell leaves stale rich runs | Yes |
| QST-001 | question | Critical | INVESTIGATING | Actual first divergence on Owner page 7 | Yes |
| DEC-001 | decision | High | DONE | Do not apply corrections twice; parent supplies correctedResult | Yes |
| RISK-001 | risk | High | INVESTIGATING | Native DOCX and authentic browser execution not established | Yes |
Stage 1 initialized before production implementation. No private values or source links in public repo.
