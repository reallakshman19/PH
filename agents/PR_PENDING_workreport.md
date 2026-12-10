# PH — B01 native source editing reliability
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Restore source-owned native editing, not font-only expansion |
| Source task | R01 B01, inherited 18 browser failures |
| PR number | PENDING |
| Branch | fix/native-edit-source-reflow-b01 |
| Base commit | 368ce323abaaa70d458cebfafde6a9814582a348 |
| Current HEAD | Stage 1 report |
| PR status | Preparing |
| Current stage | 1 — RCA |
| Last completed stage | Main CI and actual browser artifact inspected |
| Engineering status | Reflow direction evidence mismatch confirmed |
| Validation status | 18 main failures; candidate not executed |
| Current blocker | Local full checkout unavailable previously; actual CI used |
| Exact next action | Repair source-owned upright reflow admission and explicit font control name; add real PDF regressions |
### Handover in 60 seconds
Main CI 48442991144: shard 1 four failures (three reflow, Pan editing), shard 2 fourteen font failures (four local recovery, five native font control, five Writer font control). Actual shard1 artifact 16353042696 contains reflow alerts "Choose one upright row or consecutive adjacent lines with the same font and left edge" on all three fixtures. The native catalog deliberately emits source geometry and text but no PDF.js direction; reflow requires span.direction==='ltr' unconditionally. Fix at reflow consumer with source evidence, not invented global direction. Native explicit font labels use nested label and option text; make accessible name explicit; five failures to be revalidated. Pan, Writer rich toolbar disabled, local font recovery remain separate RCA. Do not weaken existing assertions or misclassify genuine defects as invalid. 
## 1. Mission and Engineering Intent
Maintain physical source identity, exact content-stream ownership, untouched graphics and resource semantics through editing and save. Reuse existing native row resolver and reflow clearance, no separate engine. For source-owned ASCII upright rows, derive eligibility from actual text and positive axis-aligned matrix instead of requiring missing PDF.js metadata. Explicit RTL/vertical, reflected/skewed or unresolved source remain on existing correction path with warnings. 
## 2. Mission Status
| Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| RCA main CI | Critical | VALIDATED | 1 | Actual logs and browser snapshots |
| Source-owned reflow | Critical | ACCEPTED | 1 | Missing direction field in source catalog |
| Explicit native font control | High | ACCEPTED | 1 | Five exact-label failures |
| Pan focus/edit lifecycle | High | INVESTIGATING | 1 | One timeout |
| Writer font ownership | High | INVESTIGATING | 1 | Five disabled select failures |
| Local glyph extraction fidelity | Critical | INVESTIGATING | 1 | Four failing cases |
## 3. Engineering Item Register
| ID | Type | Severity | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | Critical | ACCEPTED | Native source direction absent, legacy reflow rejects actual upright row | Yes |
| ISS-002 | Defect | High | INVESTIGATING | Native font control exact accessible label missing in CI | Yes |
| ISS-003 | Defect | High | INVESTIGATING | Pan prevents inline editor activation | Yes |
| ISS-004 | Defect | High | INVESTIGATING | Writer font control disabled while rich editor open | Yes |
| ISS-005 | Defect | Critical | INVESTIGATING | Local font recovery fidelity | Yes |
| DEC-001 | Decision | High | ACCEPTED | Do not invent direction in general source catalog; derive narrow reflow compatibility from source and verify owner | Yes |
## 4. Stage 1 — actual baseline
Main 368ce323abaaa70d458cebfafde6a9814582a348; CI https://github.com/reallakshman19/PH/actions/runs/48442991144, jobs 148799281297/148799281437. Actual artifact 16353042696 (9,965,254 bytes) reviewed, all three reflow alerts reproduced in report snapshots. No source runtime replay or new app build yet. A01/A02 separate PR251. No merge authorized for B01.

## Stage 1A — Source-owned reflow correction
Implemented consumer-side upright ASCII eligibility for physically bound native rows without PDF.js direction, requires positive finite axis-aligned matrix and printable ASCII, retains same page/revision/font/geometry and existing resolveIndependentTextRow ownership checks. Explicit non-LTR or unknown unbound spans remain unsupported for native reflow (existing editable fallback). Added three actual PDF fixtures with source catalog spans, paint/spacing checks, native mutation, unchanged neighboring stream and PDF.js reopened text. Adversarial controls for absent identity, explicit RTL, non-ASCII and reflection. Explicit accessible name on native replacement font select (five exact label failures; runtime not yet revalidated). No changed original tests. Pan, Writer and local glyph groups remain investigating. Source-level analysis only until actual CI completes.
