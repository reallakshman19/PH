# PH — R02-N01A form revision ownership
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Preserve form values across compatible native PDF revisions without leaking fields between documents |
| Source issue/task | R02-N01 / IR-01; ISS-N01 |
| PR number | 253 |
| Branch | fix/r02-n01-form-revision-ownership |
| Base commit | 204a7365e6f3cbbdbf03d241ae91a2b2519573bc |
| Current HEAD | Use current branch ref; Stage 1 commit 4acff5d132282fc60075eed5f2ee0575023a038a |
| PR status | Draft open |
| Current stage | Stage 2 — draft PR and report rename |
| Last completed stage | Merged-main reconciliation |
| Engineering status | Source-level data loss path identified; runtime replay pending |
| Exact next action | Implement bounded store/field identity fix and test real PDFs |

### Handover in 60 seconds
PR252 merged; main baseline above. Candidate CI 6295 portable passes, 392 browser passes, one crop retry, 14 publication tests including 36 composition cycles and seven-route journey passed. Existing mixed test edits native text before form fill. Workspace hydrates form state whenever working bytes/revision changes; store replaces current, saved and source values from incoming PDF. Native mutation does not incorporate pending AcroForm values. A previously saved or unsaved value can therefore disappear. Preserve existing store/owner and reuse writer. No runtime claim, no merge. Highest risk is copying old values to unrelated or replaced physical fields. Next: prove same-session identity and replay actual bytes.
## 1. Mission and Engineering Intent
Preserve engineering form data across native editing, page transforms and publication. Keep working source, disk receipt/reset baseline and current user value distinct. Reuse existing session generation and physical field/widget references. Do not revive deleted fields, infer identity by field name alone, introduce an application admission gate or duplicate publication store. Scope: AcroForm extraction/ownership, hydration and publication preparation, native-after-form real-PDF regressions. Non-goals: broad native engine rewrite, crop race repair unless evidence demonstrates same cause, new framework.
## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Baseline CI reconciliation | High | DONE | 1 | Candidate jobs 148883532446/148883532536 |
| Form revision RCA | Critical | INVESTIGATING | 1 | store.ts hydration replaces state; workspace effect on revision |
| Bounded production correction | Critical | ACCEPTED | 1 | Owner authorized coding/hygiene |
| 12 lifecycle cases / 5 falsifiers | Critical | NOT_STARTED | 1 | actual PDFs; planned |
| Browser publication replay | High | NOT_STARTED | 1 | existing seven routes, reversed ordering |
| Main crop retry | High | DEFERRED | 1 | separate root cause investigation |
## 3. Engineering Item Register
| ID | Type | Severity/Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Confirmed source defect path | Critical | INVESTIGATING | Hydration discards legitimate same-session values on native revision advance | Yes |
| RISK-001 | Risk | Critical | INVESTIGATING | New revision key can temporarily identify stale fields, particularly cross-document transition | Yes |
| RISK-002 | Risk | High | INVESTIGATING | Physical field replacement, deletion, schema conflict or donor object collisions | Yes |
| DEC-001 | Decision | High | ACCEPTED | Reuse physical field/widget refs and existing document session owner; no name-only carry | Yes |
| DEC-002 | Decision | High | ACCEPTED | Preserve source/receipt/current separately; actual changed source takes precedence when conflicting | Yes |
| RISK-003 | Risk | High | DEFERRED | Intermittent crop output mismatch on candidate browser shard 2; retry succeeded | No |
| QST-001 | Question | Medium | INVESTIGATING | Whether all publication routes capture only fully hydrated owner state | Yes |

ISS-001: DocumentWorkspace.tsx lines 885–967, core/pdf-forms/store.ts lines 48–73, core/session/store.ts lines 675–688. Source-derived consequence: text edits may lose engineering form values. Need real PDFs and actual browser journey. RISK-001: do not retag old model before hydration; latest ownership required. RISK-002: physical identity and compatibility, no blind name match. RISK-003: expected CropBox 32/47/199/282, actual 20/30/220/320 at first attempt, candidate retry passed; separate tracking. 
## Stage 1 — baseline, technical findings and implementation stages
Owner authorized full hygiene and implementation. Baseline SHA above. Report created BEFORE production changes. First plan: extract physical identities, reconcile same-session values with incoming fields, deduplicate/sequence hydration, ensure publication awaits the owned extraction where needed. Second: real PDF tests for saved/unsaved, transformations, field replacement/deletion, unrelated session and stale hydration, then strengthen existing seven-route browser test. Third: inspect exact-head CI, actual output artifacts and falsifiers; no merge. Local checkout unavailable (DNS), connected GitHub edits and CI; do not imply local execution. Stage 1 is not cold IR: reviewer previously exposed to producer solution; contribution affected scope SELF_REVIEW. Drive findings https://docs.google.com/document/d/1-j0mfC1dhkjaXNR3o5vi9_FKViDgLeHPnIufRzdRSNk/edit.

## Stage 2 — PR assignment and report rename
Draft [PR #253](https://github.com/reallakshman19/PH/pull/253) opened against main, exact base 204a7365e6f3cbbdbf03d241ae91a2b2519573bc. Rename pending report to agents/PR253_workreport.md. No production changes yet; no merge authority.
