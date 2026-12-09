# Native PDF object identity — N00/N01 work report

## 0. PR Mission Control
| Field | Current |
|---|---|
| Mission | Replace PDF.js text-item mutation identity with original content ownership; integrate native vectors into PDF workspace |
| Source task | Owner Move/Edit repeated selection and printed highlights report |
| PR | #247 (draft, open) |
| Branch | feat/native-pdf-source-identity |
| Base | 1d85926d03baa124a48b5089774335f51ca4b338 |
| HEAD | 0eccb6e3e306f07d32b4ff4fa22d5833008a6d50 (material head before report update) |
| Stage | N01-C / explicit native row ownership |
| Last completed | Native row grouping, direct member resolution, workspace projection, focused CI execution |
| Engineering | IN_PROGRESS |
| Validation | a16da79 typecheck passed, focused 15/17; two byte-array assertions corrected e75b6b4; final exact-head rerun pending. Private oracle 5/5. |
| Current limitation | Local network DNS unavailable; connector source access works |
| Next action | Check exact-head focused source and browser tests; finish original-PDF acceptance, then integrate native vector paint. |

### Handover in 60 seconds
N01-C source-row grouping implemented. Native logical row identity is an ordered list of original physical operators and UTF-16 ranges, including actual whitespace-only shows; inferred spaces have no source owner. Source grouping uses forward layout from existing parsed program, kerning progression, same baseline/direction, and consecutive source shows, not reverse matching. Default pointer selection chooses the logical row; Alt double-click selects individual run on desktop. Existing Move/Edit resolver consumes the full group and passes member identities through fragment edit. Latest executed a16da79 typecheck passed; 15/17 targeted tests passed including mixed-size row grouping, native three-member move/readback and stale/omitted/reordered/duplicated member rejection. Two Edit tests reached byte-array assertions where Vitest reported no visual difference; changed tests to exact numeric byte arrays, not relaxed equality. Latest re-run pending. Independent pypdf/MuPDF private census: 976 shows, 12,089 glyphs, 661 candidate groups including whitespace-only groups, 175 multi-run groups, 525 whitespace-only shows. Two page-6 headings each group into 3 physical members. All 5 independent falsifiers detected again. Browser acceptance on private PDF not run; 50 alternating selections and mixed-row browser test authored. No claims of all rows editable, all six adapters fully migrated or mixed-font arbitrary rewrite preserving formatting. Remaining Form occurrence identity, partial glyph range selection, large-page performance, native vector highlights. Same-agent SELF_REVIEW. Next action: exact-head CI/browser findings, then native vector highlight integration.

## 1. Mission and engineering intent
Use actual PDF operators, glyph ranges and form invocation ownership to make native content editing deterministic. Reuse parser, walker, font decoders, writers, copy-on-write, Canvas spatial geometry, command bus and undo. No matcher tolerance expansion, no OCR conversion, no new runtime qualification gates, no mock inputs, no private documents in GitHub, no merge/deployment without separate authorization. Warnings and editable correction remain distinct from native success.

## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Historical PR reconciliation | P0 | VALIDATED | N00 | #77/83/86/88/89/91/99/103/114/115/172/173/174/190, #58/184/200 |
| Source census | P0 | VALIDATED | N00 | Two independent PDF libraries; private original |
| Native object identity | P0 | IN_PROGRESS | N01-C | Source-run and ordered row identity implemented, group Move proved on generated source PDF; Form/glyph subrange and original PDF UI pending |
| UI/editor lifecycle | P0 | IMPLEMENTED | N01-C | 50 alternating selections and mixed-row browser tests authored; exact results pending |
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

## Stage 4 — N01-C explicit multi-operator row ownership
- Added nativeTextRows.ts, source-space row grouping and cached row catalog. Source item/span nativeRow contains every ordered physical owner and logical range. Whitespace-only runs are carried where they belong; standalone blank groups remain nonselectable. Source geometry joins consecutive compatible shows; kerning advance overlap is allowed only after progress beyond previous last glyph origin, not by widening reverse-match tolerance. Unrelated columns, coincident operators, unknown intervening shows and Form invocations are not merged by this grouping rule. Geometry groups source objects; it does not identify the owner of a displayed PDF.js text item.
- Native Move resolves every row member before applying existing stream patches. Native Edit projects changed fragments to physical member identities, with original font metrics; existing whole-row rewrite remains available with existing layout advisory and may restyle changed runs. Group ID and membership validated at existing command envelope. Default workspace picks row, Alt double-click picks one run; inspector and paragraph/table layout avoid duplicated member inventory.
- Added 4 mixed-row adapter tests and expanded browser selection test to 50 alternations plus one mixed-row and individual selection case. Existing focused CI now explicitly executes two native text test files and the browser test, no new runtime gate or qualification framework.
- a16da799aea278da5b449cc74d55c73405f557f2: typecheck passed; focused test logs https://github.com/reallakshman19/PH/actions/runs/48316479550/job/148347140576 show 15 passed, 2 failed of 17. Single-run native Move, duplicate-source identity, mixed-size group + whitespace, 3-member Move with exact unrelated streams, and omitted/duplicate/reordered group corruption rejected. Both failed Edit tests reached unchanged byte-array assertions with Vitest reporting no visual difference; e75b6b4 converts both expected and actual Uint8Array to plain numeric arrays for strict byte-by-byte comparison. Full assertions after those lines and browser outcome still need evidence; no claim of 17/17.
- Independent source oracle rerun on SHA d736da905b521cf2a26184bff68c0deedc054666629b99e3c64b0e91aef163bc; 976 operators, 12,089 glyphs, 16 pages, 5/5 negative controls. Independent layout census 661 candidate groups including blank groups, 175 multi-run groups, 525 whitespace-only shows. Page6 heading ordinals 2/3/4 (13.195951/10.376325/13.195951pt) and 5/6/7 (11.278575/8.910075/11.278575pt). Independent grouping census is not app execution or ground-truth semantic row labeling. Benchmark shared https://drive.google.com/file/d/1OFV8QTi1znqZKN1YkXwY13t3n9TWfdqE/view. Private PDF not published.
- ISS-001 partly addressed: page-native groups, Move tested; full original-PDF Edit/Save/reopen not yet measured. ISS-002 implementation with browser pending. ISS-003 open. RISK-005: automatic grouping may split or combine semantic cells in unusual layout, individual-run selection retained; needs broad corpus and mobile affordance. DEBT-001: whole-row reconstruction can lose mixed styles, fragment-preserving edits preferred. QST-002: shared Form occurrence and glyph-level selection remain. No merge or deploy requested.
