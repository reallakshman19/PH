# Page fill toolbar and Main deployment recovery
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Remove per-page load control from document viewing area; restore Main deployment after PR258 |
| Source | Owner screenshot and identical PDF-to-DOCX outputs, Dec 11 |
| Branch | fix/page-fill-toolbar-and-deployment |
| Base | a0adf601e3303e81c80c8a064225c72dc9c038d9 |
| Stage | 1 — implementation and targeted validation |
| PR status | Pending creation |
| Engineering status | Implementation committed; exact CI pending |
| Exact next action | Execute page-fill browser journeys and shared foundation suite; verify deployed commit and owner source output |
## 1. Mission and Engineering Intent
Current native page-fill inventory is explicit and per physical page. Move its existing control to one context toolbar slot for current page only; no automatic loading or new mutation system. Preserve edit selection, revision refresh, undo/redo. Restore stricter image ownership test fixture with actual source footprint and additional missing-footprint check; do not relax production rule.
## 2. Mission Status
| Work item | Priority | Status | Evidence |
|---|---|---|---|
| Toolbar control | P0 | IMPLEMENTED | Shared slot, current-page portal, existing browser journeys revised |
| Pages regression | P0 | IMPLEMENTED | Existing test now supplies measured image regions, absent-footprint negative added |
| Owner DOCX benchmark | P0 | INVESTIGATING | Two OOXML packages identical except core metadata; Main Pages 48747448401 failed |
## 3. Engineering item register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | P0 | IMPLEMENTED | Load button overlays each page | Yes |
| ISS-002 | defect | P0 | IMPLEMENTED | Old fixture omits source image regions required by stricter ownership | Yes |
| ISS-003 | defect | P0 | INVESTIGATING | Owner DOCX unchanged; native/render disagreement on abbreviation page | Follow-up |
## 4. Next three
1. Execute all existing native fill browser journeys including 6 layout/width combinations and 16-page viewport mutation.
2. Verify Main Pages deployment exact commit, no regression bypass.
3. Replay actual owner PDF in new build, compare 16 source pages, eight abbreviation pairs, cover and table matrices, both export modes. No private document content in repository.
