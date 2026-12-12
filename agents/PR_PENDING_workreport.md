# R14 — mixed-page document reconstruction
## 0. PR Mission Control
Mission: preserve source-owned editable prose and one coherent graphic; no duplicate full-page raster. Source: Owner ASME benchmark and PHY-R12. Branch: fix/r14-mixed-page-reconstruction. Base: 9e72749297252fe5484b1edd81480171151078b9. PR pending. Stage 1 — source investigation. Next: implement measured mixed image ownership and persistent source gutter. Main untouched.
### Handover in 60 seconds
Corrected actual raster adapter includes image masking; current compiled native path produces 39 blocks (previous diagnostic adapter omitted masking and yielded one). Current export retains four images. Highest risk: source content loss on ambiguous background/figure classification; keep original projection on uncertainty. Full browser and fresh candidate pending.
## 1. Mission and Engineering Intent
Reuse existing source scene, OCR, Writer V2 and Table Pro. Non-local/non-paid requirement retained; no new service or dependency, no runtime gate, no fabricated source text. Keep private sources out of repository.
## 2. Mission Status
| Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Mixed figure ownership | P0 | INVESTIGATING | 1 | actual source raster footprint |
| Reading order | P0 | INVESTIGATING | 1 | measured native runs cross gutter |
| Typography and literal recovery | P0 | NOT_STARTED | 1 | unverified embedded text |
| Word composition | P0 | NOT_STARTED | 1 | physical overflow |
| PR255 reconciliation | P0 | INVESTIGATING | 1 | existing source review runs and table export |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | ACCEPTED | Full-page raster exported alongside editable text | yes |
| ISS-002 | Defect | P0 | ACCEPTED | Adjacent native text runs joined across measured gutter | yes |
| RISK-001 | Risk | P0 | INVESTIGATING | Other graphic regions must not silently disappear | yes |
| DEC-001 | Decision | P0 | ACCEPTED | Reuse current modules; no whole PR255 cherry-pick | yes |
## 4. Validation
Pending exact candidate. Five critical and two general falsifiers scoped to actual outputs. No merge.
