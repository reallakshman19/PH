# DOCX-IR A2+C1 — Work report
## 0. PR Mission Control
| Field | State |
|---|---|
| Mission | Preserve physical source page, computed reading order, measured native heading size |
| Source task | DOCX-IR A2+C1; owner authorized next two tasks |
| PR | PENDING |
| Branch | feat/docx-ir-a2-c1-source-semantics |
| Base | 622be4644136ac44824db8c88bf6ef82e504ad86 (PR255; stacked to preserve running CI) |
| Current HEAD | report initialization |
| Current stage | 1 — initial findings |
| Last completed stage | B1-R2 test-oracle repair; B1-R3 CI in progress |
| Engineering status | INVESTIGATING |
| Exact next action | Implement shared source page index, retain established order, encode measured size in existing Lexical heading |
Handover in 60 seconds: PR255 exact head has five successful PR workflows and portable/browser work running. Do not restart its CI. A2 uses the existing converter; no new model or exporter. Highest risk: valid DOCX with lost selected page or wrong reading order. Next implement scoped fixes and real-output tests.
## 1. Mission and Engineering Intent
Preserve editable engineering document semantics with source ownership and consistent publication. Existing Writer and OCR remain authoritative. No new gates, mocks, defaults, merge, or private fixture publication. This contribution is SELF_REVIEW.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| B1-R3 exact-head CI | P1 | INVESTIGATING | 1 | 5/6 workflows completed, frontend running |
| A2 source page identity | P1 | ACCEPTED | 1 | converter pageIndex fallback differs from physical export |
| A2 reading order | P1 | ACCEPTED | 1 | converter assigns docxOrder only on native structured pages; serializer resorts raw rect |
| C1 native heading typography | P2 | ACCEPTED | 1 | measured block size overridden by semantic heading defaults |
| 12 docs/30 pages and full product falsifiers | P1 | NOT_STARTED | 1 | full benchmark remains pending |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | Critical | ACCEPTED | sparse pageNumber-only selection can disappear in direct DOCX remap | Yes |
| ISS-002 | defect | High | ACCEPTED | Writer second sort loses OCR column/rotated order | Yes |
| ISS-003 | defect | High | ACCEPTED | measured native heading size not expressed as explicit inline style | Yes |
| DEC-001 | decision | High | DONE | stacked branch based on PR255 exact head; leave its CI intact | Yes |
| RISK-001 | risk | High | INVESTIGATING | existing authored element order and image insertion must not regress | Yes |
| IMP-001 | improvement | High | DEFERRED | full source-run provenance, paragraphs, sections, mixed-page and scale suite | Later A2/C2/E |
Stage 1 recorded before production implementation.
