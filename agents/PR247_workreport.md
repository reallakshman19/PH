# Native PDF object identity — N00/N01/N02 work report

## 0. PR Mission Control
| Field | Current |
|---|---|
| Mission | Replace PDF.js text-item mutation identity with original content ownership; integrate native vectors into PDF workspace |
| Source task | Owner Move/Edit repeated selection and printed highlights report |
| PR | #247 (draft, open) |
| Branch | feat/native-pdf-source-identity |
| Base | 1d85926d03baa124a48b5089774335f51ca4b338 |
| HEAD | d76bddb44ae83ed3fe66cbc1bfa686223c099d0b (material head before report update) |
| Stage | N02 / embedded rectangular page paint |
| Last completed | Native rectangular fill catalog, page mutation and UI; 28/28 independent private-PDF operations |
| Engineering | IN_PROGRESS |
| Validation | 5210202: 17+377 focused tests passed; 83143b3: alternating selection passed, mixed-row Alt gesture failed and corrected. N02 source oracle 28/28 + 5/5 negative controls. Exact-head CI pending. |
| Current limitation | Local network DNS unavailable; connector source access works |
| Next action | Verify corrected exact-head CI and browser Save/Undo/reopen; then complete shared Form and glyph-range ownership. |

### Handover in 60 seconds
N01 page-native single-run and multi-run row ownership is integrated; focused 17/17 and general 377/377 confirmed at 5210202. The first browser attempt failed to open files; after the established file-chooser harness was used, the 50 alternating-selection case passed, but Alt-double-click on a selected row reopened the whole row because the frame intercepted the gesture. d76bddb forwards the alternative hit through the frame; exact-head rerun pending.
N02 implemented embedded rectangular fill inventory by extending the existing raw paint/CTM/clip interpreter, sharing the existing decoded page cache with native text, and using the existing occurrence-local content-stream patch writer. Select workspace has a Page fills toggle, per-object selection, RGB recolor, PDF-point translation and removal. The writer changes original content; no synthetic /Annots entries or whiteouts. Uses existing APPLY_WORKING_COPY with explicit original page lineage, revision ownership and Undo history. Shared Form paint, arbitrary paths and unknown graphics states not yet implemented. The independent private source benchmark executed 28 operations on all four actual page-6 highlights; 28/28 plus five deliberate-error controls passed; all glyph traces, unrelated streams and out-of-footprint pixels preserved. Public generated PDF tests: 28 cases initially reached final annotation assertion and failed because source has an empty /Annots array; corrected to compare actual counts. Two negative-control tests passed. OCR workflow lint failure (synchronous state reset in effect) corrected. Browser Save/Undo/reopen test authored and wired to existing focused CI. Current exact-head acceptance remains pending, as does actual private PDF browser replay. Highest risk: working-copy transaction preserving all live overlay ownership; inspect real browser results. No merge. SELF_REVIEW, not independent IR.

## 1. Mission and engineering intent
Use actual PDF operators, glyph ranges and form invocation ownership to make native content editing deterministic. Reuse parser, walker, font decoders, writers, copy-on-write, Canvas spatial geometry, command bus and undo. No matcher tolerance expansion, no OCR conversion, no new runtime qualification gates, no mock inputs, no private documents in GitHub, no merge/deployment without separate authorization. Warnings and editable correction remain distinct from native success.

## 2. Mission Status
| Work item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Historical PR reconciliation | P0 | VALIDATED | N00 | #77/83/86/88/89/91/99/103/114/115/172/173/174/190, #58/184/200 |
| Source census | P0 | VALIDATED | N00 | Two independent PDF libraries; private original |
| Native object identity | P0 | IN_PROGRESS | N01-C | Source-run and ordered row identity implemented, group Move proved on generated source PDF; Form/glyph subrange and original PDF UI pending |
| UI/editor lifecycle | P0 | IMPLEMENTED | N01-C | 50 alternating selections and mixed-row browser tests authored; exact results pending |
| Native vector workspace | P1 | IMPLEMENTED | N02 | Rectangular fill selection/recolor/move/remove wired; 28/28 owner source oracle; product browser pending |
| Browser and saved-output verification | P0 | IN_PROGRESS | N01/N02 | 50 alternating selections passed at 83143b3; corrected Alt path and new fill Save/reopen pending |

## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | Defect | P0 | INVESTIGATING | Reverse text/geometry ownership ambiguity; mixed-size common baseline witness | Yes |
| ISS-002 | Defect | P0 | INVESTIGATING | Reused inline state when target changes | Yes |
| ISS-003 | Defect | P1 | IMPLEMENTED | Embedded page paint selectable in separate Page fills mode; source benchmark 28/28; browser pending | Yes |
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

## Stage 5 — N02 embedded vector page fill integration
- Source original: SHA256 d736da905b521cf2a26184bff68c0deedc054666629b99e3c64b0e91aef163bc, 16 pages, page 6 four yellow fill-only polygons, no annotations. Independent PyMuPDF/pypdf oracle executed 4 occurrences × 7 edits (12 recolor, 12 move, 4 remove). Reopened every output and compared all glyph traces excluding paint sequence ordinal, other page decoded streams, all path colors and bounds, and 1pt raster footprint. 28/28 passed. Critical controls: wrong occurrence, wrong color, wrong displacement; general: unrelated stream mutation, no-op output. 5/5 detected. Benchmark ZIP: https://drive.google.com/file/d/1fJvY2SwpH1nkjuUntFRLfN7GVmMT7HVA/view . No private PDF or extracted text committed.
- DEC-004: Reuse raw nativeTextClearance interpreter (rectangular paint and clip) rather than reverse match PDF.js CAD geometry or invent annotation appearance. New source record includes physical stream/byte span, paint ordinal and revision/page. Distinguishes source object from annotations. Only contiguous simple filled rectangles with known RGB/gray and understood clips supported; no arbitrary path/Form/pattern/complex transparency editing claim.
- DEC-005: Reuse existing content stream copy-on-write installer and working-copy history command with explicit unchanged page lineage. Page fill UI is opt-in selection mode; original markup and text selection remain available. Numeric translation in PDF user-space points, not pointer drag. No new runtime qualification gate.
- Shared native page source cache replaces duplicate document parsing for text and fill reads. Edits use separate loaded writable PDF and existing revision checks.
- 5210202 focused source CI 17/17 plus 377/377; browser file opening failed, corrected harness in 83143b3. Subsequent browser first test passed (50 alternations), second failed Alt run selection on selected frame. Actual source fix forwards Alt event from frame and resolves pointer target; retest pending.
- N02 test run c912ab8: 28 mutation cases reached final /Annots assertion; failure caused by empty PDFArray in fixture, not count of real annotations. Compare source and output annotation counts exactly instead of undefined. 19/47 tests passed (17 existing + two vector negative cases), all 28 reached final assertion. Corrected test at 57d4b7f. Full rerun pending. OCR workflow lint error from synchronous effect reset corrected 9b8c5b7. No OCR engine changes.
- New Chromium test exercises recolor, remove, Undo/Redo, native Save and reopen, text extraction and annotation count. Pending execution result. RISK-005: working-copy full-document parse/save and ownership replay; large-doc timing unmeasured. RISK-006: fill recognition only for supported rectangular paths, complex fill/clip/Form remains deferred. ISS-004: selected frame Alt gesture interception fixed, verification pending. 
- Next: N02 verification on exact head including owner PDF; N03 complete remaining source identities/6 adapters and 20 Move/Edit cycles. No merge/deploy.
