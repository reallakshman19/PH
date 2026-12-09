# Native PDF object identity — N00/N01 work report

## 0. PR Mission Control
| Field | Current |
|---|---|
| Mission | Replace PDF.js text-item mutation identity with original content ownership; integrate native vectors into PDF workspace |
| Source task | Owner Move/Edit repeated selection and printed highlights report |
| PR | #247 (draft, open) |
| Branch | feat/native-pdf-source-identity |
| Base | 1d85926d03baa124a48b5089774335f51ca4b338 |
| HEAD | c3913395445803b496d8665bb2fe6f62611dab81 (material head before report update) |
| Stage | N01-B / workspace source-run integration |
| Last completed | Single-run source identity integrated into UI and commands; tests authored |
| Engineering | IN_PROGRESS |
| Validation | Intermediate 9d168bb: five of six workflows passed; Frontend cancelled. Exact-head tests pending. Source oracle 5/5 re-executed. |
| Current limitation | Local network DNS unavailable; connector source access works |
| Next action | Exact-head CI and browser review; source-owned multi-run row and Form occurrence integration, then vector paint. |

### Handover in 60 seconds
Current source-run UI integration: workspace native hit catalog uses page-owned operator identities, with original PDF.js text layer retained for copy/search and display-row fallback. Text Inspector, InlineExistingTextEditor and frame Move/Resize consume the explicit source. Existing Edit command validates canonical native ID, and page-native selection is not reinterpreted as a Form. Native object lists are cached per bytes/revision/page. Source presentation dedup is not mutation ownership. Current mixed-size multi-operator logical row grouping and Form occurrence selection remain unfinished; selecting a direct run does not move an entire mixed-size row. Page 6 vector highlight editing pending. Previous CI TS shadowing fixed. Intermediate head 9d168bb passed five workflows, Frontend superseded. No current-head native browser acceptance. Private PDF oracle 976 shows, 12089 glyphs, all five controls detected again. Highest risk: selection coverage and preservation of legacy workflows. Next: inspect exact-head CI and extend explicit native group identities, then native vector paint. Same-agent SELF_REVIEW; no merge/deployment.

## 1. Mission and engineering intent
Use actual PDF operators, glyph ranges and form invocation ownership to make native content editing deterministic. Reuse parser, walker, font decoders, writers, copy-on-write, Canvas spatial geometry, command bus and undo. No matcher tolerance expansion, no OCR conversion, no new runtime qualification gates, no mock inputs, no private documents in GitHub, no merge/deployment without separate authorization. Warnings and editable correction remain distinct from native success.

## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Historical PR reconciliation | P0 | VALIDATED | N00 | #77/83/86/88/89/91/99/103/114/115/172/173/174/190, #58/184/200 |
| Source census | P0 | VALIDATED | N00 | Two independent PDF libraries; private original |
| Native object identity | P0 | IN_PROGRESS | N01-B | Single-run source-owned UI and transaction route implemented; mixed-size row and Form ownership pending |
| UI/editor lifecycle | P0 | IMPLEMENTED | N01-B | Identity-specific remount and target invalidation; 12-alternation browser test authored |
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

## Stage 3 — N01-B direct source-run UI integration
- Prior head 8f9332d failed three workflows due to shadowed source fixture function in PdfLibNativeTextSourceCatalog.test.ts; fixed by unambiguous fixture function name (4fbd067). No production tolerance change.
- Added canonical native ID validation, visible-run filtering, page-native Form bypass, cached readNativeSelectionSpans, viewport projection and pointer picking. Existing editor selection stores nativeSpan; explicit native selection goes to inline editor, frame, inspector, mutation command, resolver. Original displayed text layer remains for search/copy/legacy row fallback. Inspector presentation dedup does not transfer ownership.
- Added 3 adapter tests in selectedExistingTextRow.test.ts for native Move/readback, native Edit envelope/readback and corrupted locator; added compiled browser test with 12 alternating real-pointer selections. Not yet confirmed executed by latest CI.
- Prior material 9d168bbaf9b467ef78d47a049f4ed096e6de2feb: Guards, Relay, Pages build, OCR workflow, WP05 focused geometry/ownership passed; WP05 logs 28 files / 377 tests and 21 browser cases, Frontend cancelled by superseding change. These tests are not a product-specific claim for new source selection tests.
- Independent source oracle rerun: exact private SHA matches; 976 shows, 12089 glyphs, 16 pages, max error 3.4545861088930556e-05 pt, 5/5 adversarial controls detected. Source-level only.
- ISS-002 implemented lifecycle, exact browser evidence pending. ISS-001 single-run direct source route implemented; group and Form path unresolved. ISS-003 pending. RISK-001 and RISK-002 open. QST-001 exact source selection coverage and original PDF UI replay not run.
- New DEC-002: retain displayed rows for unsupported/grouped source during migration, not a replacement for direct native ownership. Native hit currently uses last painted run when coincident; full glyph/clip-aware selection is future. RISK-004: source parsing is cached but still performed on the main thread; large-document latency not measured. DEC-003: preserve original PDF.js extraction for ordinary text search/marks. Next: actual source group ownership and mixed-font behavior, then page paint highlight integration. No new runtime gate. No merge.
