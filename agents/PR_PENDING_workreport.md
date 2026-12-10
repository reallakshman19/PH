# PH — A01 common document UI color contract
## 0. PR Mission Control
| Field | Current value |
|---|---|
| Mission | Fix unreadable engineering UI without changing PDF artwork or extraction |
| Source task | Owner screenshot, Benchmark Lab page 6, Select Box Copy; roadmap R01 |
| PR number | PENDING |
| Branch | fix/document-color-contract-a01 |
| Base commit | 368ce323abaaa70d458cebfafde6a9814582a348 |
| Current HEAD | Stage 1 report initialization |
| PR status | Preparing |
| Current stage | 1 — source audit and plan |
| Last completed stage | Initial source inspection |
| Engineering status | Confirmed light-background/dark-foreground mismatch |
| Validation status | Source-level finding; browser replay pending |
| Current blocker | None; runtime checks pending |
| Exact next action | Migrate panel to paired existing theme tokens, audit other surfaces, add browser tests |
### Handover in 60 seconds
Owner requested implementation after R01 plan. SelectBoxCopyResultPanel hardcodes white surfaces, inherits dark app text, and fails to pair input foreground/background. Existing themes.css has app and Writer tokens. No production edits yet. Correct paired tokens and controls, not PDF content. Risk: portals and theme switching can separate text from surfaces; verify actual Chromium. Next native editing PR remains separate.
## 1. Mission and Engineering Intent
Readable engineering values are essential to reviewing signs, decimals and material quantities. Reuse centralized theme, preserve source PDF artwork and extraction/export data. No separate theme engine, mocks, gates, or hardcoded alternate theme settings. Keep modules under 600 lines.
## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| A01 source RCA | Critical | VALIDATED | 1 | Screenshot and merged source |
| Select Box theme migration | Critical | ACCEPTED | 1 | Planned |
| Adjacent five surface audit | High | ACCEPTED | 1 | Planned |
| Real browser regression | Critical | NOT_STARTED | 1 | 24 surface/theme/viewport configurations targeted |
| B01/B02 native editing | Critical | DEFERRED | 1 | Separate PR |
## 3. Engineering Item Register
| ID | Type | Severity/Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | Critical | ACCEPTED | White popup with inherited light foreground in dark mode | Yes |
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
