# Stable PDF revision viewport

## 0. PR Mission Control
| Field | Current |
|---|---|
| Mission | Prevent workspace shaking when removing native page fills and applying same-layout PDF edits |
| Source | Owner observed page shake after removing a yellow embedded fill in cs2.pdf page 6 |
| PR number | #250 |
| Branch | fix/stable-pdf-revision-viewport |
| Base commit | b13642639ebdc76086496bf2b5d98955cc682e8a |
| Current HEAD | 803725940020da660897209260cb6c35f0a035cf (material VS-02C candidate) |
| PR status | DRAFT OPEN |
| Current stage | 5 — VS-02C raster continuity |
| Last completed stage | Stage 4: all seven actual viewport journeys passed |
| Engineering status | Fill continuity validated; zoom raster replacement implemented; other tool matrix incomplete |
| Validation status | 7 actual viewport journeys passed at ec7955e; new 72 isolated Chromium raster publications, 5/5 controls; latest full CI pending |
| Current blocker | None |
| Exact next action | Verify the original zoom regression and new four-zoom pixel test; extend native text and annotation motion measurement |

### Handover in 60 seconds
All seven compiled viewport journeys passed at ec7955e (three page-six removals, plus 18 fill edits across three modes/two widths and history checks). The portable suite found one genuine zoom placeholder regression. Material head 8037259 separates same-source visual continuity from exact-scale completion and publishes zoom replacements through scheduler-owned detached canvases. Exact helper strict compiled; 72 real Chromium canvas publications from six MuPDF PDF rasters and five falsifiers passed. The full hook and application are not yet validated on this new head. Four-zoom pixel browser test authored; original rapid-scroll regression unchanged. No stale-revision raster reused. Native text and 21 annotation tool displacement checks, structural changes and independent Writer/engineering workspaces still pending. Highest risk: cancelled renders and full-app rendering lifecycle; 14 inherited font and 4 Pan/reflow failures remain open. Next: inspect actual exact-head CI, then extend content/overlay measurement and structural anchor testing. No merge.

## 1. Mission and Engineering Intent
A local paint edit must not move other page positions or invalidate the reader's navigation. Separate view geometry from current PDF renderer availability. No changes to source PDF or persistence semantics. Scope: workspace lifecycle, viewport navigation and regression tests; no private owner file publication. Non-goal: new render engine or masking the problem by increasing delays.

## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Lifecycle source diagnosis | P0 | ACCEPTED | 1 | DocumentWorkspace 361, 909, 1501–1509; useWorkspaceViewport |
| Equal-layout continuity | P0 | IMPLEMENTED | 2 | 408f58f and ac24cc8 |
| Revision-safe rendering | P0 | IMPLEMENTED | 2 | 5793f25; passive placeholders |
| Real multi-page regression | P0 | VALIDATED | 4 | 826a22a WP05 job 148563407192, dedicated test passed |

## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | ACCEPTED | Revision load removes virtualizer/scroll host | Yes |
| ISS-002 | Defect | P1 | ACCEPTED | Cold surface geometry differs from known PDF page geometry | Yes |
| RISK-001 | Risk | P0 | ACCEPTED | Stale page objects must never gain new revision mutation authority | Yes |
| DEC-001 | Decision | P0 | ACCEPTED | Preserve layout only with same session and ordered PageIds/dimensions/rotation | Yes |
| QST-001 | Question | P1 | INVESTIGATING | Actual owner browser motion trace and remaining raster flicker | Yes |
| ISS-006 | Defect | P1 | IMPLEMENTED | Same-spread activation resets scroll | Yes |
| ISS-007 | Defect | P1 | IMPLEMENTED | Canvas intrinsic dimensions and zoom readiness | Yes |
| ISS-008 | Defect | P2 | IMPLEMENTED | Two unnecessary regex escapes fail lint | Yes |
| RISK-002 | Risk | P1 | ACCEPTED | Neutral/current-revision preview can still flash during load; measure paint blank intervals | Yes |
| ISS-009 | Defect | P1 | IMPLEMENTED | Scale-dependent cleanup clears completed raster; zoom readiness conflates current source and resolution | Yes |

## Stage 1
Source inspection completed. Introduce pure geometry continuity helper; keep the existing viewport and measured virtual list during eligible revision loads using noninteractive geometry placeholders (no old PDF source bound to new revision); update existing scroll tracking without unnecessary scrollToIndex. Use PageGraph dimensions on surface mount. Author five geometry falsifiers and an actual multi-page fill-removal browser regression. CI pending. No production merge.

## Stage 2 — Draft PR #250, cross-tool source audit and implementation
Material head 5793f2514c5d82008f3d2bb412a1c6118e8a2897. Root cause is shared revision load/unmount, not fill geometry. New workspaceRevisionLayout helper uses authoritative ordered physical PageIds, dimensions and rotation. Candidate retains continuous virtual list and scroll host for same-generation equal-layout changes, uses actual geometry for page surfaces and passive previews, does not offer stale PDF source for editing. Removes forced page jump from native fill command. Existing structural route retained. No PDF mutation logic changed, no gate, no merge. Scope audit: all 31 command definitions classified (15 content/metadata, 11 structural, 2 mixed, 2 overlay, 1 output-only); all 21 registered annotation types enumerated. Source routes examined, not 52 runtime passes. Save/download ordinarily retains working bytes; history restore calls commitMutation. Macro/Bates/collate/normalize/redaction use shared working-copy path. Writer and engineering presentation need separate runtime coverage.

Local falsifiers: strict compilation of exact helper (type-only equivalent PageGraph declarations); 380/380 size comparisons across six actual synthetic PDFs and four zooms; C1 reorder/delete, C2 crop/rotate, C3 different physical PageId, G1 content-only edit, G2 invalid dimensions all pass. Not full application typecheck. Existing WP05 now includes authored geometry tests and actual 16-page continuous viewport test: 3 fill removals, undo/redo, frame-sampled scroll and slot displacement <=2 CSS px, host/slot attachment checks. Browser NOT_RUN locally. No claim of solved structural navigation or eliminated canvas flicker. Highest risk: virtualizer size estimation and legitimate structural/user-navigation transitions, and stale passive raster during sanitization. Next 1: 15 content routes, 3 fill operations, 21 annotation modes, Undo/Redo, 3 viewport modes and 2 widths; measure actual displacement and paint blank intervals. Next 2: 11 structural routes, split/macro cases, minimum 60 anchor cases; CAD/MTO/OCR panel and Writer surface interaction verification. Keep common lifecycle, not individual timers.

## Stage 3 — Shared viewport anchor correction (VS-02/03)
Material commit 786c6a87466538e6ad484f05887c149ad19168d2. Found ISS-003: page-relative offsets clamped to nonnegative values even when the current page starts below the viewport top; ISS-004: horizontal pan lost on revision swap and noncontinuous view scroll not captured; ISS-005: deferred restore callbacks lack user gesture epoch and active revision ownership. Implemented signed offsets, retain both axes by physical PageId and unchanged geometry across reordered pages, scale retained offsets by zoom, clamp only final scroll target, capture host scroll for all modes, check current revision and gesture epoch before deferred restore. Existing layout-changing route retained; incompatible crop/rotation anchor resets rather than inventing coordinates. Local strict TypeScript compilation and 969 checks on actual synthetic PDF-derived dimensions across 5 revision classes, 16 source pages, 3 modes, 4 zooms plus 9 extra control checks passed. Five controls: C1 physical owner mismatch, C2 new generation, C3 incompatible geometry/mode, G1 signed offset and final clamp, G2 nonfinite values. These are helper tests, not full browser results. Prior f26daf7 focused job 148559901289 passed source suite and production build; compiled browser job 148559901960 in progress at inspection. New material run 48376364363 job 148562064042 passed Typecheck and Native text source regression steps; other jobs still running. New Guards and Relay succeeded. Prior Frontend/Pages cancelled by newer revision, not failures. Existing hourly continuation automation now checks latest PR and pending batches. No merge. Next: actual fill regression, 15 content routes, 21 overlay types, then structural/Writer/engineering panel coverage; ensure stale passive preview risk and crop/rotation navigation behavior are measured.


## Stage 4 — VS-02B exact-head reconciliation and multi-mode continuity
Head 826a22a. WP05 source job 148563408062 passed; compiled browser job 148563407192 ran 28 native journeys, 14 passed and 14 previously known font failures. The dedicated page-six viewport regression passed (three removals <=2 CSS px, same scroll host/slot; Undo/Redo attachment). Frontend shards 1 and 2 retain 4 Pan/reflow and 14 font failures; other two shards pass. Release job 148563731856 fails two no-useless-escape errors in nativeGlyphMutation.ts:24. Guards, Relay, Pages successful. ISS-006: same spread page activation can reset vertical scroll even though spread geometry is unchanged. ISS-007: canvas intrinsic startup size can exceed small-zoom canonical page box, and paint readiness omits scale. Intended repair: preserve same-spread host position, constrain actual canvas layout to canonical dimensions, scope paint identity to scale, retain original test and extend real fill cases across three view modes/two widths. Correct regex without changing its accepted language. No claim that other known font/reflow failures are invalid. No merge.

Stage 4 implementation: 3f74b1a (spread selection, canonical CSS canvas, zoom-scoped paint identity, current-revision thumbnail lookup, two lint fixes), 84cd5b7 (six layout/width browser matrix tests), a310458 (revision-specific test readback). New local isolated strict compilation of exact workspaceRevisionLayout.ts blob 1cb0197f4217a4130cea3feff8f41d41d153cf77 passed with type-only declarations. 1,000,000 spread-pair comparisons against enumerated cover/pair mapping, 65,536 UTF-16 character-level regex equivalence checks, 5/5 controls passed. Not a million browser tests. Six authored browser journeys cover 18 real fill operations (recolor, move, remove) plus 12 history actions, 3 view modes, widths 1080/1440; observe both axes and page slot, require new revision identity, retain <=2px tolerance. Current-revision preview may be blank if no current thumbnail; intentional decision to avoid showing previous revision content after sanitization. Do not claim zero raster flicker. Existing original test retained; no test skip or new gate. CI started; latest full app build and six cases unverified. No merge.


## Stage 5 — VS-02C raster continuity and viewport regression reconciliation
Exact head ec7955e: WP05 focused source/build successful (148801348951); compiled browser 148801348398 completed all seven viewport journeys, original plus six matrix cases, with no viewport failures (20 native group passes, 14 inherited font failures). Frontend release 148801535898: 6240 portable pass, 5 skipped, 1 failed: usePageRenderer.rapidScroll test requiring no placeholder on a zoom change after paint. ISS-009: scale-dependent render cleanup purges the visible canvas and paint readiness now turns on placeholder during zoom, conflicting with stable display contract. Correct by separating same-source visual continuity from exact-scale readiness, render zoom replacement into a bounded scheduler-owned detached canvas, publish only after current successful completion; purge on physical source change or unmount. Do not reuse previous revision raster. Retain original rapid-scroll regression unchanged. Add actual browser zoom paint test with pixel sample and revision changes, not simulated adapter. Scope does not include known unrelated font/reflow repair. No merge.

Stage 5 material commits f7a86b7 (source-scoped raster continuity, detached zoom replacement, exact paint marker), 8037259 (real pixel browser regression and existing focused workflow integration). Exact pageRasterContinuity.ts blob 7a00e00563d96ef6dea33b6c8204ba052f8f3089 compiled strictly. Real local Chromium 144 (Linux; D: not available) published 72 actual rasters drawn from six independently rendered synthetic PDF scales (0.5,0.75,1,1.25,1.5,2); pixel and full encoded canvas equality verified. C1 revision and proxy mismatch, C2 page mismatch, C3 cancelled replacement preserves image, G1 successful same-source zoom and resolution separation, G2 empty/self replacement leaves original raster and missing identity is rejected: 5/5. This exercises the actual helper with real canvas and PDF raster, not the entire hook/PDF.js scheduler. New browser test measures sampled center paint across four real zoom actions; original test unchanged. Latest CI pending. A failed or cancelled detached replacement cannot be published, but no guarantee yet for full browser flicker, memory cost or source-revision blank frames. No merge. Next 1: instrument 20 existing native move/edit cycles and 21 registered annotation types; verify original portable zoom and new pixel test. Next 2: 11 structural operations and at least 60 physical page-anchor cases, then Writer/CAD/MTO/OCR transitions. Reuse existing test paths rather than add duplicate command pipelines.
