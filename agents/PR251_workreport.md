# PH — A01 common document UI color contract
## 0. PR Mission Control
| Field | Current value |
|---|---|
| Mission | Fix unreadable engineering UI without changing PDF artwork or extraction |
| Source task | Owner screenshot, Benchmark Lab page 6, Select Box Copy; roadmap R01 |
| PR number | 251 |
| Branch | fix/document-color-contract-a01 |
| Base commit | 368ce323abaaa70d458cebfafde6a9814582a348 |
| Current HEAD | 45c9ec31e2fdddee57461596d72c90f37c18dbfb + A02 setup route reconciliation |
| PR status | Draft open; no merge |
| Current stage | 4 — A03 actual browser navigation corrections |
| Last completed stage | Analyzed completed release and cancelled browser shard; corrected mobile routes and Writer chip |
| Engineering status | Six surface families migrated; paired theme controls |
| Validation status | 4/6 workflows success; release passed; browser shard 1 cancelled after 4 new failures |
| Current blocker | No local GitHub checkout (DNS); CI runtime pending |
| Exact next action | Replay all 25 real color scenarios and verify compact navigation and table selection |
### Handover in 60 seconds
Owner requested implementation after R01 plan. SelectBoxCopyResultPanel hardcodes white surfaces, inherits dark app text, and fails to pair input foreground/background. Existing themes.css has app and Writer tokens. Production styles/controls migrated across six families. Reference token checks passed; full browser matrix unexecuted. Risk: responsive clipping and portal/theme inheritance; verify exact browser outputs. Next native editing PR remains separate.
## 1. Mission and Engineering Intent
Readable engineering values are essential to reviewing signs, decimals and material quantities. Reuse centralized theme, preserve source PDF artwork and extraction/export data. No separate theme engine, mocks, gates, or hardcoded alternate theme settings. Keep modules under 600 lines.
## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| A01 source RCA | Critical | VALIDATED | 1 | Screenshot and merged source |
| Select Box theme migration | Critical | IMPLEMENTED | 1A | Paired styles and bounded scrolling |
| Adjacent five surface audit | High | IMPLEMENTED | 1B/1C | Scoped theme migration |
| Real browser regression | Critical | IN_PROGRESS | 3 | 24 planned combinations + system switch committed; pending runtime |
| B01/B02 native editing | Critical | DEFERRED | 1 | Separate PR |
## 3. Engineering Item Register
| ID | Type | Severity/Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | Critical | IMPLEMENTED | White popup with inherited light foreground in dark mode | Yes |
| RISK-001 | Risk | High | INVESTIGATING | Other controls/portals may break color pairing | Yes |
| DEC-001 | Decision | High | ACCEPTED | Use existing semantic tokens; no global inversion | Yes |
| QST-001 | Question | High | INVESTIGATING | Actual dark/light/system switch behavior | Yes |
## 4. Stage 1 — before implementation
Observed owner screenshot: pale title, preview and editable cell text on white panel over dark app canvas. Source: frontend/src/components/select-box-copy/SelectBoxCopyResultPanel.tsx hardcodes white root and light preview, inherits text and input colors; mini buttons lack explicit foreground. Existing frontend/src/styles/themes.css has paired popover/card/foreground/muted/input/ring tokens. Plan: migrate paired surface tokens, focus, form controls, semantics; audit adjacent tools; exercise actual browser on two themes and viewport sizes. Three critical falsifiers: effective contrast, interactive edited cell readability, theme switch/portal ownership. Two general: export content invariant and source PDF unaffected. Initial report committed before production edits.

## Stage 1A — Select Box production implementation
Paired existing popover and Writer tokens across the panel, text preview, editable inputs, table lines, labels, controls, statuses, focus and busy state. Bounded popup width/height, overflow and page-relative horizontal positioning for narrower viewports. No PDF appearance or data path changes. Shared opt-in document-review classes added in existing theme stylesheet. Adjacent surface audit and real app tests next; no runtime claims.

## Stage 1B — Engineering review surfaces
Migrated MTO, guided Region OCR, OCR Table Review, Verified Table and Writer Table Properties to paired existing theme surface and control classes. Source crop and positioned output-grid artwork remain unchanged. Existing large Writer component receives scoped class changes only. ISS-002 forced white Writer table panel and ISS-003 unpaired review selects/inputs implemented; runtime pending. Native editor and tests next.

## Stage 1C — Native editor UI controls
Opt-in native text inspector, inline input and reflow controls share the existing review surface/field tokens. Inline editor displays readable UI text independently of the authored color used in the mutation command; original source, style selection and SVG preview remain unchanged. Stronger accessible control boundary and focus pair. Six surface families audited at source level; complete live matrix remains pending. Existing oversized legacy files receive scoped class-only edits; new modules remain below 600 lines. No changes to PDF mutation or recognition.

## Stage 2 — PR #251 opened; rename living report
PR https://github.com/reallakshman19/PH/pull/251 opened draft from a0f64361723d3668215cb92cd50aba218aeb2a89. Production changes are scoped to UI and styles, plus browser tests. Follow-up bounds grid min-content and wraps mode radios; control/grid borders use stronger contrast token. No actual workflow/core changes. Existing authored PDF rendering, table colors and native mutation ownership remain untouched.
### Source-level falsifiers (executed from exact committed theme token values)
| ID | Result | Evidence |
|---|---|---|
| C1 | PASS (reference) | Light/dark heading and field foreground pairs 19.99/19.09 and 17.85/16.30 |
| C2 | PASS (reference) | Preview and muted text pairs >=4.76:1; semantic status pairs >=6.37:1 |
| C3 | PASS (reference) | Focus and field boundary pairs >=4.76:1; no hardcoded white Select Box background |
| G1 | PASS (source) | 22/22 planned token pairs meet 4.5:1 text / 3:1 control target, explicit app dark scope and opt-in classes |
| G2 | PASS (scope) | Git diff confirms no core or workflow changes; PDF and exports not exercised locally |
Five actual browser scenarios committed: four combinations of explicit app theme opposite OS and desktop public benchmark / narrow actual generated PDF; one live system switch. Assertions include computed contrasts, signed edited cell clipboard, source canvas pixel equality and screenshots. Browser runs not claimed. D:\ unavailable in this runtime; Chromium and Node installed but git clone/ls-remote fails DNS. Full 24-configuration matrix and actual artifact/source fidelity remain pending. PR remains unmerged. Next A02 live tests and correction, then B01 native editing (18 inherited failures + 2 lint errors). No artificial gates.

## Stage 3A — A02 exact-head lint RCA and correction
Exact predecessor 26d011655d140d490386a4a7001dbdc9731b6142: OCR workflow 48447629468 typecheck passed; lint failed on nativeGlyphMutation.ts:24 (two inherited no-useless-escape errors; unrelated BatchRunDialog hook warning). Corrected redundant escapes only; independently executed both regexes across all 65,536 UTF-16 code units at first and interior positions plus seven boundary values, 131079 comparisons with zero disagreement. No semantics changed. Guards, Relay and WP05 focused passed; browser/release jobs were running with raw logs not yet available. No invalid-test removal. Next: add 20 cross-surface application scenarios and verify exact successor.

## Stage 3B — A02 cross-surface browser matrix
Added 20 actual-app Playwright configurations: five remaining surface families (guided table, verified OCR, MTO, Writer table, native text) × two app themes opposite system × two viewport sizes. Each opens a real generated PDF with a ruled 3×4 material grid and native note (not mocked extraction). Routes existing UI actions and checks computed foreground/background contrast, explicit field/option color scheme, real data or edits, screenshot evidence. MTO exports actual CSV; Writer edits its existing table properties; native editor changes only draft. Combined with previous four Select Box theme/viewport cases this defines 24 configurations, plus system-switch case. No runtime pass claimed; narrow workflows may expose pre-existing navigation or positioning defects and must be investigated from actual logs. Five predecessor browser tests still in flight at initial observation; all successor tests pending. No test disabled.

## Stage 3C — Source-route reconciliation
Read actual GuidedPdfOcr wrapper. Profile radio and Read this area exist in setup region, not in the subsequent Source region OCR review. Corrected new test accordingly (no weakened assertions) and paired setup surface/back/redraw controls with existing color contract. Prior Frontend CI was cancelled by branch update; no completed predecessor browser count available. Current successor runs triggered. Current full matrix 25 scenarios including live theme switch; pending execution. Next A03 exact-head test results and real UI fixes; B01 remaining native editing failures in separate PR.

## Stage 4 — A03 actual CI navigation RCA
Exact predecessor ce2ec8ff2d5210e6033488a52877fc3fade6db89: Frontend 48448606775 release passed, shards 3/4 passed, shard 2 failed on same 14 inherited font cases, shard 1 cancelled with four completed new failures. Actual job 148818904128 logs: Select Box narrow light/dark seek desktop Write tab; verified OCR narrow seeks desktop OCR button; Writer desktop click intercepted by writer-honesty-chip. No full 25-case result. Confirmed MobileBottomTabBar uses More → ModeBar for Write and Annotate → More annotation tools for OCR Area, which reveals drawer after selection; native text inspector is not independently accessible without a selected item. Added shared real navigation fixture, existing More sheet mode bar remains available with selection, and existing PDF text inspector exposed through Document Tools on mobile. Informational Writer chip no longer captures underlying pointer actions; dismiss button still interactive. Writer browser test respects selection created by durable insertion and clicks actual body cell if necessary. All contrast, clipboard/CSV/edit and source assertions retained, no timeout increase, no workflow disabled. Runtime pending. Add ISS-004 mobile text/mode access and ISS-005 chip pointer interception to register. Existing PR252 separately corrects baseline native/font issues; reconcile overlap after review, no merge now.
