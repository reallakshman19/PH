# Stable PDF revision viewport

## 0. PR Mission Control
| Field | Current |
|---|---|
| Mission | Prevent workspace shaking when removing native page fills and applying same-layout PDF edits |
| Source | Owner observed page shake after removing a yellow embedded fill in cs2.pdf page 6 |
| PR number | PENDING |
| Branch | fix/stable-pdf-revision-viewport |
| Base commit | b13642639ebdc76086496bf2b5d98955cc682e8a |
| Current HEAD | b13642639ebdc76086496bf2b5d98955cc682e8a (base) |
| PR status | NOT_STARTED |
| Current stage | 1 |
| Last completed stage | Source diagnosis |
| Engineering status | INVESTIGATING |
| Validation status | Browser reproduction not run |
| Current blocker | None |
| Exact next action | Preserve same-layout scroll host and canonical page dimensions, retain revision-safe interactive ownership |

### Handover in 60 seconds
NativePageFillOverlay uses APPLY_WORKING_COPY, which rebuilds PageGraph and publishes new bytes. DocumentWorkspace currently rejects the prior loaded PDF and unmounts the whole workspace during asynchronous PDF acquisition. PageSurface initial dimensions 800x1000 differ from actual page sizes; useWorkspaceViewport then repeatedly restores offsets on new roots. These are source-supported mechanisms, not a captured browser trace of the owner's shake. Keep same-generation, equal PageId/geometry list mounted through replacement; no stale editable surfaces. Use existing PDF.js-derived dimensions. Retain structural-edit and file-switch navigation. Do not alter fill removal, OCR, history or add gates. No merge authorized for this new PR.

## 1. Mission and Engineering Intent
A local paint edit must not move other page positions or invalidate the reader's navigation. Separate view geometry from current PDF renderer availability. No changes to source PDF or persistence semantics. Scope: workspace lifecycle, viewport navigation and regression tests; no private owner file publication. Non-goal: new render engine or masking the problem by increasing delays.

## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Lifecycle source diagnosis | P0 | ACCEPTED | 1 | DocumentWorkspace 361, 909, 1501–1509; useWorkspaceViewport |
| Equal-layout continuity | P0 | IN_PROGRESS | 1 | Planned |
| Revision-safe rendering | P0 | IN_PROGRESS | 1 | Planned |
| Real multi-page regression | P0 | NOT_STARTED | 1 | Planned |

## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | ACCEPTED | Revision load removes virtualizer/scroll host | Yes |
| ISS-002 | Defect | P1 | ACCEPTED | Cold surface geometry differs from known PDF page geometry | Yes |
| RISK-001 | Risk | P0 | ACCEPTED | Stale page objects must never gain new revision mutation authority | Yes |
| DEC-001 | Decision | P0 | ACCEPTED | Preserve layout only with same session and ordered PageIds/dimensions/rotation | Yes |
| QST-001 | Question | P1 | INVESTIGATING | Actual owner browser motion trace and remaining raster flicker | Yes |

## Stage 1
Source inspection completed. Introduce pure geometry continuity helper; keep the existing viewport and measured virtual list during eligible revision loads using noninteractive geometry placeholders (no old PDF source bound to new revision); update existing scroll tracking without unnecessary scrollToIndex. Use PageGraph dimensions on surface mount. Author five geometry falsifiers and an actual multi-page fill-removal browser regression. CI pending. No production merge.
