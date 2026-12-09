# Native PDF object identity — N00/N01 work report

## 0. PR Mission Control
| Field | Current |
|---|---|
| Mission | Replace PDF.js text-item mutation identity with original content ownership; integrate native vectors into PDF workspace |
| Source task | Owner Move/Edit repeated selection and printed highlights report |
| PR | #247 (draft, open) |
| Branch | feat/native-pdf-source-identity |
| Base | 1d85926d03baa124a48b5089774335f51ca4b338 |
| HEAD | a27f9fb2d5bad2c9678a204d906e4f1fcd59fe03 (first production increment; report-only rename follows) |
| Stage | N01 / Stage 2 |
| Last completed | Native source catalog and direct resolver foundation; UI lifecycle key |
| Engineering | INVESTIGATING |
| Validation | Independent source observations; product runtime not run |
| Current limitation | Local network DNS unavailable; connector source access works |
| Next action | Wire native catalog into actual selection and command payloads, then grouped row and Form ownership |

### Handover in 60 seconds
14 merged text PRs and 3 vector PRs already exist. #91, #103, #114, #190 diffs preserve reverse matching. Main selection uses revision/page/PDF.js item index. The current report is same-agent SELF_REVIEW, not blind OnBoard IR. Owner source is private Drive; never commit bytes or extracted text publicly. Independent pypdf/MuPDF census: 16 pages, 976 TJ shows, 12089 glyphs, 4 page-6 vector highlights, zero annotations. All 976 origins independently agree within 0.000035 pt after CTM replay for this source. UI/product coverage remains unmeasured. Highest risk: an identity helper unused by actual user gesture. Next: source-owned selection and direct writer consumption, then exact output tests.

## 1. Mission and engineering intent
Use actual PDF operators, glyph ranges and form invocation ownership to make native content editing deterministic. Reuse parser, walker, font decoders, writers, copy-on-write, Canvas spatial geometry, command bus and undo. No matcher tolerance expansion, no OCR conversion, no new runtime qualification gates, no mock inputs, no private documents in GitHub, no merge/deployment without separate authorization. Warnings and editable correction remain distinct from native success.

## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Historical PR reconciliation | P0 | VALIDATED | N00 | #77/83/86/88/89/91/99/103/114/115/172/173/174/190, #58/184/200 |
| Source census | P0 | VALIDATED | N00 | Two independent PDF libraries; private original |
| Native object identity | P0 | IN_PROGRESS | N01 | Physical catalog, explicit source locator, direct single-run resolver committed; UI remains legacy |
| UI/editor lifecycle | P0 | IMPLEMENTED | N01 | Revision/page/index/mode key added; browser tests not run |
| Native vector workspace | P1 | NOT_STARTED | N02 | Four fills, no annotations |
| Browser and saved-output verification | P0 | NOT_STARTED | N01/N02 | No deployed acceptance claimed |

## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | INVESTIGATING | Reverse text/geometry ownership ambiguity; mixed-size common baseline witness | Yes |
| ISS-002 | Defect | P0 | INVESTIGATING | Reused inline state when target changes | Yes |
| ISS-003 | Defect | P1 | ACCEPTED | Page paint not selectable as markup | Yes |
| RISK-001 | Risk | P0 | ACCEPTED | Existing six adapters still use reverse matching | Yes |
| RISK-002 | Risk | P0 | ACCEPTED | A passing helper without integrated UI is not closure | Yes |
| RISK-003 | Risk | P0 | ACCEPTED | Repeated/shared Form occurrence can be confused | Yes |
| DEC-001 | Decision | P0 | ACCEPTED | Source-owned identity; retain legacy read path during migration; no tolerance widening | Yes |
| QST-001 | Question | P0 | INVESTIGATING | Exact deployed PDF.js failing row and baseline coverage; browser not run | Yes |

## Stage 1 — source derivation and review exposure
Baseline pinned above. Reviewed previous PRs and candidate concepts before this task, so independence classification SELF_REVIEW. Read OnBoard IR SKILL, PROTOCOL, METHODOLOGY, CHECKLIST, AGENT_ONBOARD_BRIDGE. Independent source rule: PDF text display grouping is not equivalent to operator ownership; each show has a physical stream and offset, revision and occurrence path, and native glyph ranges. A page 6 heading contains three source shows at one baseline with distinct text sizes. Same-matrix requirement cannot represent that logical row. Page 6 four yellow fills are painted paths, not /Annots. Source proofs are not application tests. Preserve exact untouched objects and distinguish native success from correction.

## Planned falsifiers
Critical: wrong duplicate occurrence; fragmented mixed-size/spacing ownership; unrelated source/paint changed. General: alternating inline selection; undo/save/reopen. Execute product cases on exact candidate. No global approval gate. Independent reviewer to receive source and baseline first; do not present this self-review as independent.

## Stage 2 — PR assigned and first production increment
PR #247 created as draft. Actual source changes: nativeTextSourceCatalog.ts, types.ts, model.ts, independentTextShow.ts, provenanceMatcher.ts, DocumentWorkspace.tsx, and PdfLibNativeTextSourceCatalog.test.ts. Reused existing parsed page program and writer materialization; direct source-bound lookups never fall back to a different equal-looking show. Physical owner lookup is cached per decoded page. New tests create real PDFs and exercise duplicate coincident shows and stale locators. They are authored, not executed locally. No source bytes published. Remaining: real UI producer still uses PDF.js item index; commands and all six adapter flows must carry the native identity, grouped mixed-size rows, glyph subranges, nested Form occurrences, vector paint edit integration and end-to-end verification. No claim of completed fix. No change to OCR or matching tolerances.
