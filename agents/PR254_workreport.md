# IR-02B — Scoped native frame reflow
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Resize/reflow text inside the selected shared Form occurrence without affecting siblings |
| Source issue/task | IR-02B / ISS-IR02-01 |
| PR number | 254 |
| Branch | fix/ir02b-scoped-form-reflow |
| Base commit | 204a7365e6f3cbbdbf03d241ae91a2b2519573bc |
| Current HEAD | Production/test revision 546fa40bff5fee32ef310711cebad931242d49a0; next commit report-only |
| PR status | Draft open |
| Current stage | Stage 5 — scoped multi-fragment editing |
| Last completed stage | Stage 4 — 12/12 production integration, full CI success |
| Engineering status | Implemented; exact geometry helper 12/12 real-PDF positive cases, 5/5 negative controls; integration CI pending |
| Exact next action | Inspect exact-head typecheck and 12 integration cases; verify source-backed browser frame resize; correct first divergent boundary |

### Handover in 60 seconds
PR254 implements explicit same-Form source runs in native frame width/semantic reflow. Production/test revision 546fa40bff5fee32ef310711cebad931242d49a0. Exact geometry helper blob 4008740a4972b673d4747adcd39abdbf71e4456a compiled and executed; independent pypdf construction + MuPDF/Poppler readback 12/12 positive and 5/5 seeded wrong PDFs rejected. 12 production integration tests committed, not yet verified. PR253 separate: 6308 portable passes / 5 skips, new 13/13, 14 publication tests, 3/4 browser shards complete; shard2 crop retry recurred; seven-route shard1 pending. Highest risk: end-to-end source selection and clipping/paint state in real owner PDFs. Local checkout unavailable (Git DNS). Next inspect both PR CI logs and advance scoped row grouping only after actual evidence. No merge.

## 1. Mission and Engineering Intent
Preserve physical source and searchable text while changing frame width and semantic line wrapping. Reuse page-space layout, scoped traversal, native byte patches and private Form resource bindings. Maintain original nonselected text, cursor, clip, resource scope and page topology. Initial non-goals: cross-Form paragraphs, arbitrary marked-content/clip reconstruction, new UI/workstation, font-only changes, global rewrite. Unsupported source cases retain existing behavior and explicit reason; no extra workflow gates.
## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Existing glyph planner | High | VALIDATED | 1 | 24 positive and 5 negative independent controls |
| Scoped physical frame resolver | Critical | IMPLEMENTED | 3 | exact path and source key, same occurrence |
| Scoped reflow writer | Critical | IMPLEMENTED | 3 | existing private Form writer extended |
| 12 scoped PDF cases | Critical | IN_PROGRESS | 4 | 12 application tests committed; separate 12/12 geometry benchmark |
| Browser journey | High | NOT_STARTED | 1 | existing UI frame resize |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | High | IMPLEMENTED | Frame resize uses direct page row resolver even for Form sources | Yes |
| RISK-001 | Risk | Critical | IN_PROGRESS | shared sibling mutation and incorrect inherited CTM | Yes |
| RISK-002 | Risk | High | INVESTIGATING | internal clipping / marked content / transformed font resources | Yes |
| DEC-001 | Decision | High | ACCEPTED | retain glyph planner, measured wrapper and copy-on-write writer | Yes |
| IMP-001 | Improvement | High | DEFERRED | scoped row grouping + multi-fragment direct Apply and Move after all consumers share scope | No, next batch |
| QST-001 | Question | High | INVESTIGATING | Actual owner source PDF not replayed | No |
| RISK-003 | Risk | High | INVESTIGATING | Baseline-only clipping bounds, appended draw can alter paint ordering; validate full ink/overlaps | Yes |
| IMP-002 | Improvement | High | DEFERRED | Local clipping/marked content and mixed style reconstruction; preserve original when unsupported | No, next batch |
| RISK-004 | Risk | High | DEFERRED | Recurring page-crop first-attempt mismatch on PR253 | No, separate publication task |
## Stage 1
Source: frame reconstruction adapter lines 186–253; nativeFormScopes; existing Form writer; nativeGlyphMutation. Initial scope: frame resize/reflow for explicit source-owned runs sharing one physical invocation, not cross-scope grouping. Use inverse inherited Form CTM when translating page-space layout into leaf stream. Preserve original decoded operators except selected shows (cursor-only replacement), append reflow inside private Form; retain original resource dictionaries. Add 12 real PDF scenarios with stale/foreign/clip controls. Full browser/CI proof pending; prior independent helper benchmark https://drive.google.com/file/d/1k3m7GAGbazR7A07e3_mzqbo-hztySNqg/view. Owner approved prior hygiene protocol; stage 1 before production edits. Contributor role SELF_REVIEW, not cold IR. Local Git DNS unavailable; use connector + exact-head CI.

## Stage 2
Draft PR #254 assigned; renamed report. No production change before this stage.

## Stage 3 — implementation
The existing frame adapter selects an exact scoped resolver if any source span has a Form path. All explicit runs must belong to one invocation, verify canonical span ID, physical source key, text, matrix and advance against current parsed scope. Existing width wrapping, font resolution, measured layout, cursor advancement and transaction are retained. The private Form writer accepts a multi-range leaf patch and private resource dictionary, wraps the original leaf in q/Q and appends the measured layout under inverse inherited Form CTM. Original shared resource objects/streams remain unchanged. No new store or replacement engine. Baseline form/region Apply and general row assembly not modified. Unsupported mixed-font/paint, local clip/effects, quoted shows, cross-scope and singular geometry retain original source and explicit error; these are actual reconstruction limitations, not a global qualification gate. Clip checks use line baseline endpoints, not full ink extents; full glyph-ink and paint-order overlap verification still needed. 
## Stage 4 — engineering evidence
Exact committed helper frontend/src/core/existing-text/scopedFormLayoutGeometry.ts, Git blob 4008740a4972b673d4747adcd39abdbf71e4456a verified locally with git hash-object, tsc compiled. Independent fixture writer pypdf constructs real two-page shared Form PDFs and invokes the helper for inverse transform and clip membership. 3 scope patterns (direct, nested translated, affine) x 4 supplied line layouts = 12/12 positive. MuPDF checks character origins within 0.045 pt, following cursor, other invocation and control page; Poppler character inventory independently verified; control-page raster hash identical. 3 critical wrong cases C1 incorrect inverse, C2 duplicate source, C3 lost cursor; 2 general G1 changed control page, G2 wrong invocation; all 5/5 rejected by the same verifier. Poppler affine render visually inspected. ZIP https://drive.google.com/file/d/1_L2b58cJSP4dKEvDeAhX_wW7bu5mWXEJ/view SHA256 646e422e8c02b60d78cc9b8b2977269ee983bc8a6bcca1bad38d8c38ff39b26d verified via Drive. This proves the exact geometry helper with independent Form writer and supplied line layouts, NOT actual production pdf-lib writer, frame wrapper, scope resolver, browser or private Owner source. Prior 24/24 glyph planner proof remains independent. New 12-case production suite covers 3 nesting patterns x single/multiple runs, internal clip preservation and stale path; application tests not yet executed at checkpoint. 
## 4. Next tasks
N01B-final: PR253 remaining browser shard, actual seven-route log, crop first-attempt discrepancy (separate defect); avoid restarting passing CI with report-only writes until result known. IR-02C: validate PR254 actual 12 tests and browser resize, add scoped row assembly and multi-fragment Apply/Move using existing source resolver; include 12 more cases (3 scope patterns x four edit operations) and actual PDF readback. Alternative broad rewrite rejected by 24/24 glyph and 12/12 geometry proof. No merge.

## Stage 5 — IR-02C plan before production changes
Exact prior head e3d2102625e44e0084123b3e958f5f1513a6a887 passed full CI 48475708497, release job 148910770599: 6307 tests/5 skips, scopedFormFrameLayout 12/12; all browser shards and focused workflow passed. PR253 a3555e63 running. Reuse existing row grouping in each interpreted Form scope, exact canonical row ID validation and existing glyph planner, atomic multi-range copy-on-write writer. Initial deliverable: scoped row catalog and backend full-row move/delete/slot-preserving replace plus existing semantic resize. UI default grouping requires coherent command consumers; do not remove existing individual-run editing. Source identity, inferred whitespace, cursor and shared sibling integrity checked. 3 nesting patterns x 4 operations; five falsifiers. No new gates, no merge. Contributor SELF_REVIEW.
