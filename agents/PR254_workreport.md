# IR-02B — Scoped native frame reflow
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Resize/reflow text inside the selected shared Form occurrence without affecting siblings |
| Source issue/task | IR-02B / ISS-IR02-01 |
| PR number | 254 |
| Branch | fix/ir02b-scoped-form-reflow |
| Base commit | 204a7365e6f3cbbdbf03d241ae91a2b2519573bc |
| Current HEAD | Stage 1 initialization |
| PR status | Draft open |
| Current stage | Stage 2 — report rename |
| Last completed stage | IR-02A source and glyph planner proof |
| Engineering status | Existing glyph planner passed 24/24; scoped frame reflow missing |
| Exact next action | Add scope-aware frame resize using existing copy-on-write writer, then actual PDF regressions |

### Handover in 60 seconds
PR253 separate, unmerged. Existing native Form resolver and copy-on-write work for glyph operations; frame resize resolves only direct page content. Reuse existing measured wrap and physical byte patch planner. No source guessing, no replacement engine, no new application gate. Highest risk: changing another shared occurrence or reflow outside its original clipping/resources. Initial bounded work: explicit source runs in one Form occurrence; do not expose new row selection before all consumers support it. Verify actual reopened outputs; no merge.
## 1. Mission and Engineering Intent
Preserve physical source and searchable text while changing frame width and semantic line wrapping. Reuse page-space layout, scoped traversal, native byte patches and private Form resource bindings. Maintain original nonselected text, cursor, clip, resource scope and page topology. Initial non-goals: cross-Form paragraphs, arbitrary marked-content/clip reconstruction, new UI/workstation, font-only changes, global rewrite. Unsupported source cases retain existing behavior and explicit reason; no extra workflow gates.
## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Existing glyph planner | High | VALIDATED | 1 | 24 positive and 5 negative independent controls |
| Scoped physical frame resolver | Critical | ACCEPTED | 1 | existing Form traversal |
| Scoped reflow writer | Critical | ACCEPTED | 1 | existing private Form branch |
| 12 scoped PDF cases | Critical | NOT_STARTED | 1 | actual PDF readback required |
| Browser journey | High | NOT_STARTED | 1 | existing UI frame resize |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | High | INVESTIGATING | Frame resize uses direct page row resolver even for Form sources | Yes |
| RISK-001 | Risk | Critical | INVESTIGATING | shared sibling mutation and incorrect inherited CTM | Yes |
| RISK-002 | Risk | High | INVESTIGATING | internal clipping / marked content / transformed font resources | Yes |
| DEC-001 | Decision | High | ACCEPTED | retain glyph planner, measured wrapper and copy-on-write writer | Yes |
| IMP-001 | Improvement | High | DEFERRED | scoped row grouping + multi-fragment direct Apply and Move after all consumers share scope | No, next batch |
| QST-001 | Question | High | INVESTIGATING | Actual owner source PDF not replayed | No |
## Stage 1
Source: frame reconstruction adapter lines 186–253; nativeFormScopes; existing Form writer; nativeGlyphMutation. Initial scope: frame resize/reflow for explicit source-owned runs sharing one physical invocation, not cross-scope grouping. Use inverse inherited Form CTM when translating page-space layout into leaf stream. Preserve original decoded operators except selected shows (cursor-only replacement), append reflow inside private Form; retain original resource dictionaries. Add 12 real PDF scenarios with stale/foreign/clip controls. Full browser/CI proof pending; prior independent helper benchmark https://drive.google.com/file/d/1k3m7GAGbazR7A07e3_mzqbo-hztySNqg/view. Owner approved prior hygiene protocol; stage 1 before production edits. Contributor role SELF_REVIEW, not cold IR. Local Git DNS unavailable; use connector + exact-head CI.

## Stage 2
Draft PR #254 assigned; renamed report. No production change before this stage.
