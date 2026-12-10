# PH — B01 native source editing reliability
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Restore source-owned native editing, not font-only expansion |
| Source task | R01 B01, inherited 18 browser failures |
| PR number | 252 |
| Branch | fix/native-edit-source-reflow-b01 |
| Base commit | 368ce323abaaa70d458cebfafde6a9814582a348 |
| Current HEAD | ae6e3a966048372e1de916521e33eafe67871658 + report rename |
| PR status | Draft open |
| Current stage | 4 — B01-D native Apply and row fidelity |
| Last completed stage | Source-owned reflow and native font control correction |
| Engineering status | Ten font controls pass compiled browser; local glyph recovery corrected in code, not yet proven |
| Validation status | Predecessor focused and Pages build passed; ten font-selection cases pass; four local font tests fail |
| Current blocker | Local full checkout unavailable previously; actual CI used |
| Exact next action | Verify exact successor CI and four 25-edit glyph sequences; inspect actual preview/mutation failures |
### Handover in 60 seconds
Main CI 48442991144: shard 1 four failures (three reflow, Pan editing), shard 2 fourteen font failures (four local recovery, five native font control, five Writer font control). Actual shard1 artifact 16353042696 contains reflow alerts "Choose one upright row or consecutive adjacent lines with the same font and left edge" on all three fixtures. The native catalog deliberately emits source geometry and text but no PDF.js direction; reflow requires span.direction==='ltr' unconditionally. Fix at reflow consumer with source evidence, not invented global direction. Native explicit font labels use nested label and option text; make accessible name explicit; five failures to be revalidated. Pan, Writer rich toolbar disabled, local font recovery remain separate RCA. Do not weaken existing assertions or misclassify genuine defects as invalid. 
## 1. Mission and Engineering Intent
Maintain physical source identity, exact content-stream ownership, untouched graphics and resource semantics through editing and save. Reuse existing native row resolver and reflow clearance, no separate engine. For source-owned ASCII upright rows, derive eligibility from actual text and positive axis-aligned matrix instead of requiring missing PDF.js metadata. Explicit RTL/vertical, reflected/skewed or unresolved source remain on existing correction path with warnings. 
## 2. Mission Status
| Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| RCA main CI | Critical | VALIDATED | 1 | Actual logs and browser snapshots |
| Source-owned reflow | Critical | IMPLEMENTED | 1A | Physical geometry and source identity retained |
| Explicit native font control | High | IMPLEMENTED | 1A | Explicit accessible name; five failures pending replay |
| Pan focus/edit lifecycle | High | IMPLEMENTED | 3 | Active source lookup retained independently of hit testing |
| Writer font ownership | High | IMPLEMENTED | 3B | Shared standalone/PDF Writer document identity |
| Local glyph extraction fidelity | Critical | INVESTIGATING | 1 | Four failing cases |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | Critical | IMPLEMENTED | Native source direction absent, legacy reflow rejects actual upright row | Yes |
| ISS-002 | Defect | High | IMPLEMENTED | Native font control exact accessible label missing in CI | Yes |
| ISS-003 | Defect | High | IMPLEMENTED | Pan prevents inline editor activation | Yes |
| ISS-004 | Defect | High | IMPLEMENTED | Writer font control disabled while rich editor open | Yes |
| ISS-005 | Defect | Critical | INVESTIGATING | Local font recovery fidelity | Yes |
| DEC-001 | Decision | High | ACCEPTED | Do not invent direction in general source catalog; derive narrow reflow compatibility from source and verify owner | Yes |
## 4. Stage 1 — actual baseline
Main 368ce323abaaa70d458cebfafde6a9814582a348; CI https://github.com/reallakshman19/PH/actions/runs/48442991144, jobs 148799281297/148799281437. Actual artifact 16353042696 (9,965,254 bytes) reviewed, all three reflow alerts reproduced in report snapshots. No source runtime replay or new app build yet. A01/A02 separate PR251. No merge authorized for B01.

## Stage 1A — Source-owned reflow correction
Implemented consumer-side upright ASCII eligibility for physically bound native rows without PDF.js direction, requires positive finite axis-aligned matrix and printable ASCII, retains same page/revision/font/geometry and existing resolveIndependentTextRow ownership checks. Explicit non-LTR or unknown unbound spans remain unsupported for native reflow (existing editable fallback). Added three actual PDF fixtures with source catalog spans, paint/spacing checks, native mutation, unchanged neighboring stream and PDF.js reopened text. Adversarial controls for absent identity, explicit RTL, non-ASCII and reflection. Explicit accessible name on native replacement font select (five exact label failures; runtime not yet revalidated). No changed original tests. Pan, Writer and local glyph groups remain investigating. Source-level analysis only until actual CI completes.

## Stage 2 — PR #252 created and living report renamed
https://github.com/reallakshman19/PH/pull/252. Draft, unmerged. Initial code targets 3 native reflow failures and 5 explicit font-control failures (not claimed fixed in runtime). 10 other inherited failures remain open. Separate from PR251; both touch the inspector, reconcile after color PR merge. No workflow alterations. Main still contains two lint errors corrected in PR251; avoid duplicate unrelated lint changes in this branch. Next: exact CI, then Pan focus and Writer/local font data recovery. Original source PDF full fidelity and 24 planned scenarios / 3 repeated save-reopen cycles not completed.

## Stage 3 — Correct actual compile error and Pan source lifecycle
Exact predecessor f8dd6a180d3d8e6f773c767d501af573c9e55330 failed TypeScript TS2769 in added regression at line 84 (PDFContext.lookup overload does not accept PDFRawStream as type argument); use existing untyped lookup and runtime instanceof check, retaining byte-equality assertion. Main Pan failure is explained by DocumentWorkspace disabling native source lookup in hand mode while frame onOpenEditor requires selected native hit item. Enable existing native evidence for selected native span independent of tool; use exact native ID lookup for selected frame, while hit surface remains gated by select tool. Existing Pan capture exclusion already protects editor controls. No fallback to a text/index match, no forced tool switch, no test change. Existing Pan actual PDF save/reopen journey remains. Remaining Writer and local font issues: 5 disabled controls and 4 lost ø across all styles. Actual CI logs reviewed; no runtime pass claim. A01 PR251 compiled geometry failures reproduce the same 14 baseline font failures; remaining browser results pending. Next exact-head CI and investigation of rich editor ownership and donor CMap/placement fidelity.

## Stage 3B — Writer formatting ownership
Five actual browser failures show disabled Font Family while a standalone Writer editor is open. WriterRibbon reads only native PDF session.documentKey; standalone Writer correctly has no PDF key. Existing ensureRichTextEditing already uses separate Writer fingerprint and blank-document ownership. Extract that exact rule to a small shared resolver, reuse it for UI controls and queued editing, reject stale or foreign document keys. This restores font family, size, color and typography controls for standalone Writer without bypassing actual editor binding or mutation ownership. Eight explicit reference cases and portable tests; original five actual PDF export browser assertions unchanged. Local font loss (four styles, expected ABCAEø, received ABCAE) still needs real emitted stream/ToUnicode investigation. No runtime result claimed.

## Stage 4 — B01-D current-draft native recovery and measured baseline preservation
Exact predecessor d4727caf911a4b7f0c6b5a6392e59bdbcccbbc85: compiled-browser job 148826211646, 23 passed / 4 failed in font/native annotation subset; all ten previously failing native/Writer explicit font selection cases pass. Four local font tests still fail (three ø baseline mismatches and one source option count). WP05 focused 148826210867 and Pages build passed. Main trace artifact 16353379361: first four native edits succeeded; fifth Preview expectation resolved previous success toast while current preview was running; Apply started immediately and final toast was Existing PDF paragraph replaced. Actual source stream uses PDFHubEdit1 for first four, PDFHubLayout1 for fifth; appended ø on a lower baseline. A confirmed defect is the heuristic 0.6-em implicit paragraph column, not an explicit user reflow request. Exact cause of native planner failure was not proven from archived logs. Corrected physically owned Unicode evaluation to prioritize existing source-object recovery before secondary fit, and never route Unicode through ASCII-only command flag. Share exact in-flight preview in Inspector, so Apply does not spawn duplicate analysis; no button gate. Single-row reconstruction uses measured actual font width and retains literal line and baseline; off-page case uses existing editable correction with reason. Reconstructed outcome reported as such rather than native. Explicit multiline/reflow remains unchanged. Strengthened existing 100-edit real-browser regression to scope current preview to inspector and reject PDFHubLayout in emitted streams. Three new real-PDF tests exercise Unicode physical mutation, measured single line and out-of-page retention. No new mocks or weakened tests. No runtime pass claimed for successor. Existing PR251 remains unchanged; four of six workflows pass, release job passed, two browser shards pending, WP05 reproduces 14 inherited font failures. Source-level fixes, not full architecture closure.
