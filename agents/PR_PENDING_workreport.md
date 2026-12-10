# DOCX-IR Batch A — owner workflow fixes
## 0. PR Mission Control
| Mission | Batch A: reliable source ownership and on-demand workflows |
|---|---|
| Source task | DOCX-IR; Owner approved implementation 10 Dec 2026 |
| PR | PENDING |
| Branch | feat/docx-ir-a-owner-workflow |
| Base / initial HEAD | 40b4fa4bdebf4cc9a01abea0467f6cd737ebd362 |
| Status | Stage 1 recorded; production not yet changed |
| Exact next action | Implement on-demand fill inventory and source-anchored OCR table review |
### Handover in 60 seconds
Existing stacked PR255/256 are not merged here. Use current Main so the viewport fixes are not overwritten. Highest risk: wrong table page ownership and stale fill inventory after mutation. Next: production changes then actual browser checks.
## 1. Mission and engineering intent
Preserve physical source ownership for editable engineering tables and avoid costly page-fill enumeration merely from mounting a page. No new engine, gate, mock or automatic merge. Owner requests first selected page and explicit fill-load icon. For region OCR, preserve explicitly marked source page; for document OCR, prefer first selected page and retain parent page identity. Do not move another page's geometry to an unrelated sheet.
## 2. Mission Status
| Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Stage 1 source inspection | High | DONE | 1 | Current Main tree and consuming paths inspected |
| OCR insertion | High | IN_PROGRESS | 1 | OcrReviewWorkspace selects first result array table; OcrTableReviewWorkspace defaults missing block page to 0 |
| Page fills | High | IN_PROGRESS | 1 | NativePageFillOverlay effect runs on every enabled page |
| Stack reconciliation and mixed source conversion | High | NOT_STARTED | 1 | PR255/256 remain separate |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | High | INVESTIGATING | Review table may lose parent page identity and ignore selection order | Yes |
| ISS-002 | Defect | High | ACCEPTED | Fill enumeration starts before explicit request | Yes |
| RISK-001 | Risk | High | ACCEPTED | Cache and geometry must be scoped to physical page + revision | Yes |
| RISK-002 | Risk | High | INVESTIGATING | Original PR stack diverged; reconcile separately without merging | Later Batch A |
| DEC-001 | Decision | High | ACCEPTED | Preserve region source page, prefer first selected document OCR page | Yes |
## 4. Verification
Three critical: first selected page table owner; unselected pages remain unloaded; revision-safe fill edits. Two general: navigation/undo preserves viewport; no lost table content or original PDF changes. Actual execution pending, no PASS claims.