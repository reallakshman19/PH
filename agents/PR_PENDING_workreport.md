# Shared document layout intelligence — work report
## 0. PR Mission Control
| Field | Current value |
|---|---|
| Mission | Recover source structure once for OCR, Writer and DOCX |
| Source | Owner benchmark audit, 2026-12-10 |
| PR | PENDING |
| Branch | feat/shared-document-layout-intelligence |
| Base | 3898f162ed672b738d8d99855c3e693608f0ee1a |
| Current stage | 1 — initialization |
| Last completed | Source RCA |
| Engineering status | IN_PROGRESS |
| Next | Implement shared row relationship recovery and integrate recognition |
### Handover in 60 seconds
Eight paired rows have no vector rulings; caption/numeric-only native recovery excludes them and XY-cut separates columns. Native and raster recognition must share a semantic grid candidate before reading order. Highest risk: falsely claiming prose. Next action: common detector and hard contrasts.
## 1. Mission and Engineering Intent
Preserve editability and document meaning, use source-owned geometry and stable word IDs. Reuse OCR/table/Writer contract. No sample-specific labels, no second OCR engine, no new release gates. Do not publish restricted source.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Paired region recognition | P0 | IN_PROGRESS | 1 | Source page 4 geometry |
| Native/raster integration | P0 | NOT_STARTED | 1 | Shared table contract |
| OCR coverage and graphics ownership | P0 | INVESTIGATING | 1 | Cover logo contamination |
| Full page/form/typography projection | P0 | NOT_STARTED | 1 | 16→19 rendered pages |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | P0 | ACCEPTED | Caption/numeric predicate excludes uncaptained text tables | Yes |
| ISS-002 | defect | P0 | ACCEPTED | XY-cut column separation loses row relations | Yes |
| RISK-001 | risk | P0 | INVESTIGATING | Mistaking independent prose columns for tables | Yes |
| ISS-003 | defect | P0 | INVESTIGATING | Mixed OCR graphics contamination and extraction disagreement | Follow-up |
| ISS-004 | defect | P0 | ACCEPTED | Page geometry and typography not faithfully projected | Follow-up |
