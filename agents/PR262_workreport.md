# R14-01 — PR262 mixed-page reconstruction
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Editable source-owned mixed PDF to DOCX without full-page duplication |
| Source | Owner ASME B31.3 and PHY-R12 benchmarks |
| PR | [262](https://github.com/reallakshman19/PH/pull/262), OPEN DRAFT, not merged |
| Branch | fix/r14-mixed-page-reconstruction |
| Base | 9e72749297252fe5484b1edd81480171151078b9 |
| Production/test checkpoint | 7bca1cdd28e87a7ca59483ed3a6d6d08ec319973 (report-only commits follow) |
| Current stage | Stage 2 — implementation and scoped evidence |
| Last completed stage | Stage 1 — source investigation and corrected baseline |
| Engineering status | IMPLEMENTED, partial validation; exact build and physics/table validation outstanding |
| Exact next action | Rebuild branch; run exact ASME Layout/Flow and inspect revision marker and column vertical origin |
### Handover in 60 seconds
ASME actual published baseline and Main, corrected raster adapter, each: 39 blocks, 64 lines, 4 image placements, 3 Layout pages. Instrumented candidate: 31 blocks, 71 lines, 82 original run IDs/text retained; 1 image placement; 0 rather than 3 crossing body blocks; 1 Layout page with continuous two-column section; 2 Flow pages. 13 blocks represented by coherent diagram with OCR evidence retained. Actual image extent 321.14 × 302.57 pt, 41 residual pixels within scaled measurement tolerance. Six identified native font families, three in Layout editable body. Current literal 831 vs B31 and wrapped revision marker remain. No full browser or exact candidate bundle validation; don't imply completion. No private source committed. Highest risk: other graphical marks under editable text masks, layout overflow, and regressions on other documents.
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
| PHY-R12 | P0 | NOT_STARTED | 2 | no new physics replay |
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
## 4. Evidence and falsifiers
Corrected baseline includes real image-mask adapter (earlier diagnostic lacked it). Replay uses compiled Main modules plus explicit instrumentation of candidate source logic, real PDF.js/Skia, actual DOCX builder and LibreOffice rendering. It is not a fresh compiled branch or full browser run. CF1 actual figure ownership 13 IDs; CF2 duplicate caption refuses ambiguous reduction; CF3 out-of-band graphic keeps original projection; CF4 controlled extra outside ink keeps original projection; CF5 repeated gutter splits, two observations do not. GF1 all 82 raw run IDs and strings unchanged; GF2 paint measurement leaves input pixels unchanged. Seven scoped assertions passed in Node. Seven additional Vitest cases committed; repository test suite not executed. OOXML: one drawing, two sections, one two-column section, continuous section transition, actual one-page render. Source marker wraps and embedded literal is wrong; full literal accuracy not validated. Original ASME/physics files remain restricted to Owner's evidence channel.
## 5. Next five tasks
1. Exact branch build, actual browser/export and ASME replay (2 modes; 1 Layout page, 1 image, 0 crossing blocks).
2. Correct visible engineering identifiers and revision markers (all visible identifiers and markers on ASME; preserve raw text and provenance).
3. Run PHY-R12 (8 pages × 2 modes; quantify equations, reading order, table geometry and loss).
4. PR255 reconciliation on real tables (at least 5 cases: merged cells, nested, font runs, heights, widths).
5. Mixed regression corpus (at least 10 real documents/30 pages, both modes; compare duplication, ordering, image coverage and timings).
Rationale: exact application integration first, rather than adding recognition providers or further isolated prototypes. Owner approval required for merge; no merge performed.
