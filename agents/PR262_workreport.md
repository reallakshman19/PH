# R14-01 / R14-02 — PR262 mixed and scanned-page reconstruction
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Editable source-owned mixed PDF to DOCX without full-page duplication |
| Source | Owner ASME B31.3 and PHY-R12 benchmarks |
| PR | [262](https://github.com/reallakshman19/PH/pull/262), OPEN DRAFT, not merged |
| Branch | fix/r14-mixed-page-reconstruction |
| Base | 9e72749297252fe5484b1edd81480171151078b9 |
| Production/test checkpoint | 767a4777fb91c0ec329e7be0b9c56a5e394e859f (report-only commit follows) |
| Current stage | Stage 2 — implementation and scoped evidence |
| Last completed stage | Stage 1 — source investigation and corrected baseline |
| Engineering status | IN_PROGRESS — real PHY-R12 instrumented replay improved, accuracy and exact branch/browser outstanding |
| Exact next action | Recover remaining source-owned table text and validate fraction operands; then exact branch/browser replay |
### Handover in 60 seconds
R14-02: actual bundled OCR at 300 DPI/table-heavy, eight-page PHY-R12, real PDF and DOCX export. Source-equivalent instrumented Main replay: false tables 2→0, figures 7→8, exact master cells 16→36/84 including four true blanks, populated 12→36, Layout 15→11 rendered pages after font fallback, Flow 16, math 11. Separate page-one native-window fraction replay obtained numerator 15, denominator misread B; no false verified fraction published. Six production files changed across six commits; exact branch build and browser not executed. R14-01 ASME instrumented replay remains 1 Layout page/1 figure. Highest risk: table omissions and glyph misreads. Next action: recognition residuals, full exact UI path and authentic independent table corpus. No merge.
## 1. Mission and Engineering Intent
Source evidence is authoritative. Preserve physical reading order, native paragraphs and font identity, and output a single source-derived diagram rather than a redundant page raster. Use existing OCR, source scene, Writer V2, Table Pro. No paid/local installed user service, no new dependency, no runtime blocking; retain prior projection with warning when evidence is ambiguous. Do not guess source literals or remove meaningful graphics. Do not cherry-pick PR255 wholesale; its overlapping rich table paths already exist on Main.
## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| R14-01A figure ownership | P0 | IMPLEMENTED | 2 | 4 to 1 placement; 13 owned blocks, paint check |
| R14-01B reading order | P0 | IMPLEMENTED | 2 | 3 to 0 cross-column body blocks |
| R14-01C typography | P0 | IN_PROGRESS | 2 | explicit composite faces recovered, literal/revision marker outstanding |
| R14-01D Word composition | P0 | IMPLEMENTED | 2 | instrumented 1 Layout page, 2 Flow pages |
| R14-01E PR255 reconciliation | P0 | INVESTIGATING | 2 | existing rich table runs, row heights, merged widths/nested export retained; table replay not run |
| Exact production build/browser | P0 | NOT_STARTED | 2 | repository checkout/network and browser restrictions; branch CI not independently checked |
| PHY-R12 | P0 | IN_PROGRESS | 2 | actual bundled OCR and instrumented exports; 36/84 exact, 11 Layout pages |
| R14-02A common ownership | P0 | VALIDATED | 2 | instrumented replay: 2 false tables to 0; 8/8 figures |
| R14-02B science literals | P0 | IN_PROGRESS | 2 | crop-budget implementation; 15/B independent readings; correct denominator unresolved |
| R14-02C table fidelity | P0 | IN_PROGRESS | 2 | 84 masters preserved, 36 exact including 4 blanks |
| R14-02D composition | P0 | IN_PROGRESS | 2 | Layout 15 to 11, Flow 16; 16208 nonspace characters unchanged by fallback |
| R14-02E integration | P0 | INVESTIGATING | 2 | source trace of shared download path; five independent table cases and exact UI pending |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | IMPLEMENTED | duplicate full-page image | yes |
| ISS-002 | Defect | P0 | IMPLEMENTED | crossed native lines | yes |
| ISS-003 | Defect | P0 | IMPLEMENTED | physical page overflow due to one flow | yes |
| ISS-004 | Defect | P0 | IN_PROGRESS | native OCR-layer identifier 831/B31 and detached revision marker | yes |
| ISS-005 | Defect | P1 | INVESTIGATING | exact column start and page-footer fidelity | yes |
| RISK-001 | Risk | P0 | INVESTIGATING | dark paint outside graphic or within text masks; conservative fallback and counterexamples | yes |
| RISK-002 | Risk | P0 | INVESTIGATING | full build and regression against physics/table cases | yes |
| DEC-001 | Decision | P0 | ACCEPTED | reuse existing engines and measured continuous sections | yes |
| DEC-002 | Decision | P0 | ACCEPTED | no silent literal repair; preserve evidence | yes |
| DEC-003 | Decision | P0 | ACCEPTED | existing PR255 paths preferred to duplicate implementation | yes |
| ISS-006 | Defect | P0 | IMPLEMENTED | cross-gutter prose/label alignment creates false tables | yes |
| ISS-007 | Defect | P0 | IMPLEMENTED | downsampling discards original cell ink and bypasses recovery | yes |
| ISS-008 | Defect | P0 | IN_PROGRESS | whole-page cap excludes fraction recognition; 15/B remains ambiguous | yes |
| ISS-009 | Defect | P0 | IN_PROGRESS | unresolved font substitution doubles wraps; 11/8 pages remain | yes |
| QST-001 | Question | P0 | INVESTIGATING | exact full browser, production profile reuse and PR255 authentic-table reconciliation | yes |
| DEC-004 | Decision | P0 | ACCEPTED | original-resolution measured windows within existing pixel budget; no full-page enlargement or invented literals | yes |
## 4. Evidence and falsifiers
Corrected baseline includes real image-mask adapter (earlier diagnostic lacked it). Replay uses compiled Main modules plus explicit instrumentation of candidate source logic, real PDF.js/Skia, actual DOCX builder and LibreOffice rendering. It is not a fresh compiled branch or full browser run. CF1 actual figure ownership 13 IDs; CF2 duplicate caption refuses ambiguous reduction; CF3 out-of-band graphic keeps original projection; CF4 controlled extra outside ink keeps original projection; CF5 repeated gutter splits, two observations do not. GF1 all 82 raw run IDs and strings unchanged; GF2 paint measurement leaves input pixels unchanged. Seven scoped assertions passed in Node. Seven additional Vitest cases committed; repository test suite not executed. OOXML: one drawing, two sections, one two-column section, continuous section transition, actual one-page render. Source marker wraps and embedded literal is wrong; full literal accuracy not validated. Original ASME/physics files remain restricted to Owner's evidence channel.
## 5. Next five tasks
1. Exact branch build, actual browser/export and ASME replay (2 modes; 1 Layout page, 1 image, 0 crossing blocks).
2. Correct visible engineering identifiers and revision markers (all visible identifiers and markers on ASME; preserve raw text and provenance).
3. Run PHY-R12 (8 pages × 2 modes; quantify equations, reading order, table geometry and loss).
4. PR255 reconciliation on real tables (at least 5 cases: merged cells, nested, font runs, heights, widths).
5. Mixed regression corpus (at least 10 real documents/30 pages, both modes; compare duplication, ordering, image coverage and timings).
Rationale: exact application integration first, rather than adding recognition providers or further isolated prototypes. Owner approval required for merge; no merge performed.

## 6. R14-02 execution — 12 December 2026
Concept note: https://docs.google.com/document/d/177772ohOx7gg4s1Kr638r7Pa4CzAAxlHsUBuOdkqc-Y/edit
Evidence: https://drive.google.com/file/d/1OVUhjsz5eeZiI95xLnXETY4OpmzgOzeT/view
Starting HEAD 8a70ce199d52382b155d5bf262c532b4dc8d3e85. Production checkpoint 767a4777fb91c0ec329e7be0b9c56a5e394e859f. Actual PDF SHA a91455088f15a9f3ddb7ed8f62500608b07cdf37ee851fd172fba64e4c680ebc.
Production commits: ebe08d16 (region conflict); 65548b44 and 0f1bcb60 (original-resolution master cell crop and worker routing); e013591c and d01cf740 (region-local fraction measurement and engine routing); 767a4777 (font metric line-wrap fallback). Existing Table Pro grid, source provenance, OCR, Writer native tables/math, shared download logic reused. No user-side dependency or paid provider introduced. Actual WASM run from published Main, instrumented equivalent code changes, PDF.js/Skia and real DOCX/LibreOffice render. Not exact branch bundle or full browser. Table-heavy at 300 DPI, not historical R13 comparison. Four repeated variants of one physical table, not four independent table designs. Baseline exact cells by source page 2/4/6/8: 8,3,2,3; candidate 14,6,4,12. Nonblank exact 12→32/80. Populated 12→36/84. Four genuine blanks preserved. Math objects unchanged at 11 in full replay; later fraction change run on page 1 only, independently read numerator 15 (96%) denominator B (57%) and retained uncertain source reading. Layout 15→11 following final metrics fallback; Flow 16. Both modes archive valid. Seven falsifiers: false tables eliminated PASS; grid and true blanks PASS; all literals exact FAIL; corroborated fraction correct FAIL; 8 rendered Layout pages FAIL; both DOCX packages and render PASS; 16208 nonspace text/math chars unchanged after layout replay PASS. Scoped result 4/7, not full validation. No fresh branch build, full browser or merge. Source-level integration only: File command and existing OCR download share downloadOcrDocx/exportOcrDocumentDocx, existing PR255 overlap retained. Do not claim authentic-table suite finished.
### Reconciled next five tasks (R14-03)
1. Source-owned reread of 48 remaining incorrect master cells, exact literal target 84/84, no false fills in four blanks.
2. Math recovery of 68 expected objects and 96 substructures, independent glyph/operand corroboration, no guessed equations.
3. Native editable Layout 11→8 on PHY-R12, 8 figures and 84 masters preserved, no global shrink.
4. Exact PR262 browser validation on both entry points × both modes × ASME/PHY-R12 (8 scenarios), confirm selected profile and content ownership.
5. Five independent authentic engineering tables, including merged rows, nested tables, style runs, numeric formatting and widths; reconcile residual PR255 differences, rerun ASME and physics.
Choice: fix evidenced recognition/geometry losses rather than add an OCR provider, hardcoded benchmark literals, page-image flattening, or wholesale cherry-pick. No merge without owner approval.
