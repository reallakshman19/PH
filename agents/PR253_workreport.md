# PH — R02-N01A form revision ownership
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Preserve form values across compatible native PDF revisions without leaking fields between documents |
| Source issue/task | R02-N01 / IR-01; ISS-N01 |
| PR number | 253 |
| Branch | fix/r02-n01-form-revision-ownership |
| Base commit | 204a7365e6f3cbbdbf03d241ae91a2b2519573bc |
| Current HEAD | Production/test head ca4582450398452ac1bf5d618c7af6cf0f053d56; subsequent report-only commit |
| PR status | Draft open |
| Current stage | Stage 5 — Writer revision ownership corrective batch |
| Last completed stage | Stage 3 — production correction and regression implementation |
| Engineering status | Implemented; exact helper 11/11 positive and 5/5 seeded wrong controls; application CI pending |
| Exact next action | Correct common Writer transaction/history ownership; retain failing browser journey |

### Handover in 60 seconds
Draft PR253 implements physical AcroForm field/widget ownership in existing hydration and publication state. Current production/test revision ca4582450398452ac1bf5d618c7af6cf0f053d56. Exact Git helper blob 85006090f0ef13cd3c3f3d61d38977191b28e07b executed on real PDF descriptors; 11 positive cases passed, three critical and two general wrong PDFs rejected; unchanged control stream/raster hashes equal. 13 real-PDF application-store regression cases and extended seven-route Chromium journey committed, exact-head CI not complete. No local checkout because DNS unavailable; independent helper uses pypdf/MuPDF, NOT production pdf-lib writer or Zustand/browser. Highest risk is integrated hydration/Writer lifecycle and compatible field ownership when a complex native rewrite reallocates objects. Next: inspect actual CI and emitted output, address any divergence; no merge. Drive verified SHA-256 evidence: https://drive.google.com/file/d/1psQnwTPzXvYzgP_xZXmA0MwZKKMbXIDS/view.

## 1. Mission and Engineering Intent
Preserve engineering form data across native editing, page transforms and publication. Keep working source, disk receipt/reset baseline and current user value distinct. Reuse existing session generation and physical field/widget references. Do not revive deleted fields, infer identity by field name alone, introduce an application admission gate or duplicate publication store. Scope: AcroForm extraction/ownership, hydration and publication preparation, native-after-form real-PDF regressions. Non-goals: broad native engine rewrite, crop race repair unless evidence demonstrates same cause, new framework.
## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Baseline CI reconciliation | High | DONE | 1 | Candidate jobs 148883532446/148883532536 |
| Form revision RCA | Critical | IMPLEMENTED | 3 | source identity and reconciliation implemented |
| Bounded production correction | Critical | IMPLEMENTED | 3 | 7 production modules; no parallel store/gate |
| 13 lifecycle cases / 5 falsifiers | Critical | IN_PROGRESS | 4 | 13 CI cases added; exact helper independent 11/11 positives and 5/5 wrong cases rejected |
| Browser publication replay | High | IN_PROGRESS | 4 | original seven-route test extended after first disk receipt; CI pending |
| Main crop retry | High | DEFERRED | 1 | separate root cause investigation |
## 3. Engineering Item Register
| ID | Type | Severity/Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Confirmed source defect path | Critical | IMPLEMENTED | Hydration discards legitimate same-session values on native revision advance | Yes |
| RISK-001 | Risk | Critical | IMPLEMENTED | New revision key can temporarily identify stale fields, particularly cross-document transition | Yes |
| RISK-002 | Risk | High | IMPLEMENTED | Physical field replacement, deletion, schema conflict or donor object collisions | Yes |
| DEC-001 | Decision | High | ACCEPTED | Reuse physical field/widget refs and existing document session owner; no name-only carry | Yes |
| DEC-002 | Decision | High | ACCEPTED | Preserve source/receipt/current separately; actual changed source takes precedence when conflicting | Yes |
| RISK-003 | Risk | High | DEFERRED | Intermittent crop output mismatch on candidate browser shard 2; retry succeeded | No |
| QST-001 | Question | Medium | IN_PROGRESS | Whether all publication routes capture only fully hydrated owner state | Yes |
| RISK-004 | Risk | High | INVESTIGATING | Full physical object renumbering can cause incompatible-field warning; actual native lineage mapping not yet proven | Yes |

ISS-001: DocumentWorkspace.tsx lines 885–967, core/pdf-forms/store.ts lines 48–73, core/session/store.ts lines 675–688. Source-derived consequence: text edits may lose engineering form values. Need real PDFs and actual browser journey. RISK-001: do not retag old model before hydration; latest ownership required. RISK-002: physical identity and compatibility, no blind name match. RISK-003: expected CropBox 32/47/199/282, actual 20/30/220/320 at first attempt, candidate retry passed; separate tracking. 
## Stage 1 — baseline, technical findings and implementation stages
Owner authorized full hygiene and implementation. Baseline SHA above. Report created BEFORE production changes. First plan: extract physical identities, reconcile same-session values with incoming fields, deduplicate/sequence hydration, ensure publication awaits the owned extraction where needed. Second: real PDF tests for saved/unsaved, transformations, field replacement/deletion, unrelated session and stale hydration, then strengthen existing seven-route browser test. Third: inspect exact-head CI, actual output artifacts and falsifiers; no merge. Local checkout unavailable (DNS), connected GitHub edits and CI; do not imply local execution. Stage 1 is not cold IR: reviewer previously exposed to producer solution; contribution affected scope SELF_REVIEW. Drive findings https://docs.google.com/document/d/1-j0mfC1dhkjaXNR3o5vi9_FKViDgLeHPnIufRzdRSNk/edit.

## Stage 2 — PR assignment and report rename
Draft [PR #253](https://github.com/reallakshman19/PH/pull/253) opened against main, exact base 204a7365e6f3cbbdbf03d241ae91a2b2519573bc. Rename pending report to agents/PR253_workreport.md. No production changes yet; no merge authority.

## Stage 3 — production implementation
Types and existing AcroForm extraction expose indirect field and widget references. Small formRevisionReconciliation.ts compares unique name + field reference + surviving widget reference + compatible schema within existing session/source lineage. Source value, disk receipt/reset value and user draft retained independently. If the incoming source equals the last verified receipt, preserve a newer unsaved draft. Independently changed values or incompatible/removed fields adopt actual source and notify with a nonblocking info toast. No guessed name-only transfer. Hydration deduplicates same source, rejects superseded asynchronous completions and never retags old model with the incoming revision. New sessions, including exact same byte hash, do not inherit old values. Shared prepareAcroFormPublication joins actual owned extraction before Save/Save As/editable copy, flattened/Writer, Print and PDF/A snapshots. Existing recovery semantics and editable writer reused. No new validation gate or default setting. Added 13 real PDF revision cases: saved and unsaved content, reset, source incorporates receipt, independent source change, crop, rotate, reorder, delete, undo/redo, replacement ref, exact identical bytes new session, overlapping hydration. Existing seven-route browser test now performs a second native edit after actual first Save receipt; retains original checks. Production/test head ca4582450398452ac1bf5d618c7af6cf0f053d56. 
## Stage 4 — executed independent proof and limitations
Local node 22.16.0 / TS 5.8.3 transpiled exact helper blob 85006090f0ef13cd3c3f3d61d38977191b28e07b (git hash-object verified). pypdf 5.9.0 parses real PDF field and widget refs; MuPDF 1.26.7 writes separate output and both read reopened values. 11/11 positive cases: native content, crop, rotation, reorder, saved receipt, changed source, replaced field, removed field, source incorporating receipt with newer draft, fresh-session helper contract, three-revision undo/redo. C1 wrong output loses delta; C2 same-name new physical field receives stale value; C3 deleted field resurrected; G1 altered control stream/raster; G2 foreign session value in reopened PDF. Each seeded wrong output rejected by same checker. G2 demonstrates helper caller contract, NOT real session generation/worker test. Control-page decoded stream SHA256 92ef13bbad3c260454547ea1093691a20e96a138e471889d90ea30eb106bf1de, raster f7da610c33661f62c7f9fd18a2513fad70b2188462e8845cc8812ac1bde4adc6 unchanged. Evidence R2 ZIP https://drive.google.com/file/d/1psQnwTPzXvYzgP_xZXmA0MwZKKMbXIDS/view SHA256 fb69f8e6642c0feeed5f1dcc4e46b2801b678d78a33482af6e5cfa9909550e97 verified via Drive metadata. Prior intermediate ZIP superseded. No private source in archive. Actual app store tests, browser routes and original Owner PDF NOT_RUN independently; exact-head CI pending. RISK-004: native operations that reallocate all physical refs may trigger explicit conflict warning and source adoption rather than preserve draft; investigate actual engine ownership mappings before expanding carry. RISK-003 crop remains separate and not fixed by this PR. 
## 5. Next tasks
N01A exact-head integration: inspect 13 tests, 7 route output files, 36 inherited composition cycles and 5 wrong-case assertions; compare candidate/main crop retries and validate real publication data. Alternative additional abstraction rejected; fix first divergent boundary. N02: 24 adversarial native editing occurrences, edit/move/resize/reflow, 2 independent readers; reuse existing engine, prioritize physical identity over font-only changes. No merge without Owner approval.

## Stage 5 — newly demonstrated Writer revision lifecycle defect (before corrective implementation)
Exact prior head 19e7b73ecde5cc0fb069883273494d2e5bd0ef0b CI 48472718203: portable 6308 passed/5 skipped, new form 13/13, publication 14/14. Browser shard1 job 148900835385 mixed-pdf-publication.spec.ts fails three attempts at line139/setWriter line44: no [data-writer-v2-element-id] after second native edit and verified form receipt. Crop first-attempt mismatch recurs in shard2; separate root cause still unconfirmed. ISS-005: native mutations omit nextWriterElements, transaction rekeys only explicit arrays; writerFlowRevision further restricts to flow/geometry; useWriterPersistence loads new fingerprint and can hydrate empty record. Actual browser failure confirmed; exact persistence interleaving not replayed. DEC-005 reuse existing transaction and history ownership/revision marker; transfer ordinary owned overlay elements and assets as well as flow; do not borrow foreign/blank state. Add actual PDF transaction tests, retain original failing browser assertions. No new workflow admission checks, no timeout increase. Existing report is authoritative. Contributor SELF_REVIEW. Separate PR254 exact head e3d2102625e44e0084123b3e958f5f1513a6a887 CI all workflows pass including 12/12 scoped frame integration, 6307 portable passed/5 skips. Do not merge.
