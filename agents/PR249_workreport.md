# Native glyph integration test — TS2769 hotfix

## 0. PR Mission Control
| Field | Current |
|---|---|
| Mission | Restore TypeScript compilation on main while retaining shared-stream integrity tests |
| Source issue/task | Pages run 48367540891 job 148530469785; owner requested isolated main-based hotfix and merge |
| PR number | #249 |
| Branch | fix/native-glyph-ts2769-main |
| Base commit | c9ccc32754930fbeaf880b7639bdcc7ff32c1730 |
| Current HEAD | 390ad07641d9c07ed00ed0cdcff989eae5eccee1 (material correction) |
| PR status | OPEN, owner-authorized merge |
| Current stage | Stage 2 |
| Last completed stage | Root cause and main source reconciliation |
| Engineering status | IMPLEMENTED |
| Validation status | Five prior real-library runtime controls passed; exact-head CI pending |
| Current blocker | None |
| Exact next action | Verify isolated PR diff, merge and check main CI |

### Handover in 60 seconds
Main contains the two unsupported lookup overload calls from merged PR #247. The previously prepared correction d1b4c245a90ea2c3771d4514189a35012def9860 resolves objects untyped, checks instanceof PDFRawStream, and compares decoded bytes. Do not assume the new full build has passed. No production code or test suppression. Highest risk: new CI could expose additional unrelated failures. Next: apply isolated fix, confirm diff, open and merge owner-authorized PR, verify main Pages CI.

## 1. Mission and Engineering Intent
Restore buildability while preserving proof that original shared streams remain byte-identical after native glyph edits. No production changes, no casts, no disabled assertions, no additional gates. Scope: one existing integration test and this work report. Owner expressly authorized merge.

## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Root cause | P0 | VALIDATED | 1 | TS2769 lines 57–58; exact main source read |
| Narrowing correction | P0 | IMPLEMENTED | 2 | 390ad07; identical blob to d1b4c24 |
| Real-library falsifiers | P0 | VALIDATED | 1 | Prior 3 critical + 2 general controls; same correction |
| Main build and regression | P0 | NOT_STARTED | 1 | Exact-head CI pending |

## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | ACCEPTED | Unsupported PDFRawStream typed PDFContext.lookup overload | Yes |
| DEC-001 | Decision | P0 | ACCEPTED | Runtime type narrowing instead of cast or test removal | Yes |
| RISK-001 | Risk | P1 | ACCEPTED | Full application CI not yet rerun; owner requests merge | Yes |

## Stage 1 — Findings and intended implementation
Main c9ccc32754930fbeaf880b7639bdcc7ff32c1730 contains the exact failing lookup calls. Prior test evidence: https://drive.google.com/file/d/1XRFvzk57Tg9PjpRqH4rKpl5mqyRklnbk/view. C1 missing stream, C2 wrong type, C3 changed bytes, G1 save/reopen original, G2 sibling preservation all passed previously. No claim of current full CI. Apply the exact same validated block, verify one test file diff, then merge as requested.

## Stage 2 — PR #249 created and source correction implemented
Material commit 390ad07641d9c07ed00ed0cdcff989eae5eccee1. Corrected test content exactly matches d1b4c245a90ea2c3771d4514189a35012def9860, blob 49291dc72778fa61169f8293186ec770b521d95d. No new production functionality or test suppression. Rename pending workreport to PR249_workreport.md. Owner explicitly requested merge; exact-head full CI remains pending.
