# PR258 — Shared document layout intelligence
## 0. PR Mission Control
| Field | Value |
|---|---|
| Mission | Recover source layout once for OCR, Writer, table extraction and DOCX |
| Source | Owner benchmark audit and approved L02–L04, Dec 10, 2026 |
| PR | [258](https://github.com/reallakshman19/PH/pull/258) draft OPEN |
| Branch | feat/shared-document-layout-intelligence |
| Base | 3898f162ed672b738d8d99855c3e693608f0ee1a |
| Production head before report/test commit | df93ca0140ba84b90c5e165d1064a68c66d30816 |
| Current stage | 7 — cross-document physical layout and mixed ownership |
| Last completed | Stage 6 exact owner replay and image anchors |
| Engineering status | Stage 6 layout 20→18 pages verified; Stage 7 cross-document corrections implemented, validation pending |
| Exact next action | Execute exact-head CI and private 16-page replay; compare font families, page counts, all table/image owners and rendered overflow. No merge. |
### Handover in 60 seconds
Stage 6: exact compiled d5aa5af replay completed 16/16 pages, 10 tables and two source image crops. Auto-flow 19 pages, layout 20 pages. DOCX run font declarations in layout: Arial 399, Times New Roman 10, Symbol 6, Aptos 86 (prior 496 Aptos only). 766/766 tests passed Pages build including 5 font and 5 source-closure cases; OCR CI failed only lint control regex, corrected. Real source render showed sequential logo paragraphs and extra line wraps/leading. Production changes now anchor independent leading images at source coordinates, preserve body spacing, use measured line-envelope blank-margin reserve and account for measured leading once. No font size shrinking. Five added falsifiers not yet executed. Re-run actual rendered benchmark on new exact head; do not report pagination fixed until confirmed. 
L01 compile failure in old candidate traced to undefined pageIndex in pairedRowStructure and corrected. The prior numeric-caption path is retained for numeric matrices. L02 adds negative raster evidence reconciliation and unique image placement owners. DOCX image-text consumption is explicitly configurable and disabled by default; original OCR remains editable. L03 propagates measured native cell fills, borders, font/size and geometric alignment through existing table import. L04 reuses existing writer and DOCX renderer for page geometry, repeated header/footer fields, measured block indents/gaps and fixed-width native tables. Full Word visual parity is not implied: flow and font substitution still matter. Owner page 4 contained stored but effectively clipped text in independent renderers; never automatically expose intentionally hidden content. Highest risks are actual PDF.js run segmentation and false geometry association; execute prior five falsifiers, new actual-PDF tests and compiled browser clipping test. Restricted owner document not committed.
### Stage 4 actual benchmark evidence — 2026-12-10
Prior compiled artifact 38513d5a3c7a3663c0ade8007219812bd490ab4a (GitHub artifact 16441180314) executed all 16 owner pages locally using exact bundled PDF.js/native reconstruction with real Skia canvas. Managed Chromium policy denied localhost, so this was computational replay, not UI proof. Page 4: 16 uniform-region stored runs omitted, visible heading/footer retained; 2 image footprints measured on cover; 8 reconstructed source tables. Independent source table extraction confirms all 27 page-9 signed values retain row/column association. Exact bundled DOCX exporter produced two native-only outputs; Node image crop backend unavailable (@napi-rs/canvas), therefore images missing from these comparison outputs. LibreOffice rendered auto-flow 19 A4 pages and layout 20 Letter pages; 15 source pages gained native header/footer fields. Cover form and isolated delimiter legend were not recovered. Do not claim actual fidelity closure.
Stage 4 changes: full-width physical rule cuts isolate image-free form bands; master-cell perimeter evidence supports sparse inner rules in merged forms; aligned explicit delimiter lanes preserve key/value ownership; measured paragraph lane and line pitch remove tight ink-envelope wrapping; source table paragraphs remove extra Word spacing and bound padding from measured row height. Five new executable falsifiers added. No restricted source bytes or exact source content committed.
### Stage 7 actual independent-render evidence
Exact 9776214965ef1b2136c5b32cfc6dc3451e5b9268 artifact 16446706811 compiled owner replay: 16 source pages, 10 native tables, 2 source images, both source image anchors (layout); 19 auto-flow pages and 18 layout pages. Two residual overflow pages originate from cover footer and source-page-7 note. Regression build 766/766 passed. Separate repository R01 eight-page synthetic engineering benchmark (not an independent real engineering document) gives 8 auto-flow pages, 15 layout pages, 2 native tables and 4 real image crops. Source page numbers use slash format and were incorrectly retained as overflowing body text; multiple columns can revisit prior vertical bands and accumulate already consumed gaps. Stage 7 production work extends source footer lane recognition (slash fields, corroborated distinct cover footer, measured footer position/clearance, right tab), physical monotonic flow and independent mid-page image anchors, explicit marker/continuation with measured tab/hanging indent, native tall-cell vertical alignment and thin filled-rule styles, plus mixed word/block ownership for equivalent tables and explicit IDs. Actual replay and new exact-head tests pending. No font shrinking, no forced fixed row height, no source text suppression except equivalent owners. No merge. Private source not committed.
## 1. Mission and Engineering Intent
Preserve source relationships, geometry, editable values and source appearance across OCR, native tables, Writer and Word without replacing the existing OCR, Table Pro or serializer. No keyword-specific glossary path, no artificial product gates. Negative uniform paint is not positive glyph recognition. Source clipping may be intentional; the original PDF is not altered. Preserve default editable text unless the owner selects image-only text in layout mode.
## 2. Mission Status
| Work Item | Priority | Status | Stage | Evidence |
|---|---|---|---|---|
| Source clipping and semantic RCA | P0 | DONE | 1 | Independent owner-document render and source operations |
| L01 shared paired rows and numeric contrast | P0 | IMPLEMENTED | 2–3 | pairedRowStructure; undefined pageIndex corrected |
| L02 source-native/render disagreement | P0 | IMPLEMENTED | 3 | nativeRegionVisibility + existing PDF rasterizer |
| L02 unique image ownership | P0 | IMPLEMENTED | 3 | imageRegionOwnership; OCR and DOCX opt-in projection |
| L03 source table appearance | P0 | IMPLEMENTED | 3 | nativeTableAppearance; table import and writer cell style |
| L04 layout-aware Word | P0 | IMPLEMENTED | 3 | sourceDocxPageSetup; runningFurniture; sourceBlockLayout; existing serializer |
| New critical/general falsifier tests | P0 | IMPLEMENTED | 3 | actual PDF/OOXML tests, browser clipping journey, prior paired-row tests |
| Prior exact-head CI and owner benchmark | P0 | VALIDATED (partial) | 4 | 4/6 workflows completed successfully; actual 16-page computational replay; pagination and image-crop deficits |
| Mixed-form bands, isolated delimiters and layout flow | P0 | IMPLEMENTED | 4 | corrected against observed owner replay; fresh CI pending |
## 3. Engineering Item Register
| ID | Type | Priority | Status | Summary | Current PR? |
|---|---|---|---|---|---|
| ISS-001 | defect | P0 | IMPLEMENTED | Caption/numeric predicate excludes uncaptained text tables | Yes |
| ISS-002 | defect | P0 | IMPLEMENTED | XY-cut separation loses paired relations | Yes |
| ISS-003 | defect | P0 | IMPLEMENTED | Native/render discrepancy; regional negative evidence | Yes |
| ISS-004 | defect | P0 | IMPLEMENTED | Page geometry and typography lost in export | Yes, partial fidelity |
| ISS-005 | defect | P0 | IMPLEMENTED | Partial OCR claims retain stale bounds | Yes |
| ISS-006 | defect | P0 | IMPLEMENTED | Image placement text duplication and ownership | Yes |
| ISS-007 | defect | P0 | IMPLEMENTED | Previous undefined pageIndex compile failure | Yes |
| RISK-001 | risk | P0 | INVESTIGATING | False association of independent prose columns | Yes |
| RISK-002 | risk | P0 | INVESTIGATING | Nonuniform render is not proof of glyph identity; clipped source may be intentional | Yes |
| RISK-003 | risk | P0 | INVESTIGATING | Complex forms and independent Word layout/repagination; actual 20 pages vs 16 | Yes |
| ISS-008 | defect | P0 | IMPLEMENTED | Whole ruled form dropped for unrelated image band | Yes |
| ISS-009 | defect | P0 | IMPLEMENTED | Standalone separator lane splits key/value relationships | Yes |
| ISS-010 | defect | P0 | IMPLEMENTED | Tight ink widths and generic cell paragraph spacing expand source layout | Yes |
| RISK-004 | risk | P1 | INVESTIGATING | Exact browser owner replay unavailable under managed local Chromium policy; Node image crop backend missing | Yes |
| DEC-001 | decision | P0 | ACCEPTED | Reuse shared native query, OCR, Table Pro and Writer | Yes |
| DEC-002 | decision | P0 | ACCEPTED | Image-owned OCR remains editable unless explicit option selected | Yes |
| ISS-011 | defect | P0 | IMPLEMENTED | Revisited vertical source bands duplicate flow gaps; slash footer not recognized | Yes |
| ISS-012 | defect | P0 | IMPLEMENTED | Tall-cell label alignment and thin filled rule appearance lost | Yes |
| ISS-013 | defect | P0 | IMPLEMENTED | Explicit source note marker separated from its continuation | Yes |
| ISS-014 | defect | P0 | IMPLEMENTED | Mixed partial blocks with missing reverse owner IDs or equivalent segmented table tokens | Yes |
## 4. Next three production batches
1. L02 closure: run 16 source pages, compare 16 clipped readings, 2 image placements and 3 source classes; assess actual browser raster behavior and performance. Prefer existing evidence pipeline rather than alternative OCR engine.
2. L03 closure: run 9 structures, 8 pairs, 27 signed values and 6 unrelated layouts; resolve source fill, border and complex-form failures using current Table Pro rather than a duplicate topology model.
3. L04 closure: run 16 source pages and both modes, plus independent 12-document/30-rendered-page corpus when available; compare measured geometry, native editable content and pagination using real renderers rather than XML-only claims.
No merge without explicit Owner approval.


### Stage 5 — owner replay reconciliation and CID font identity
Exact compiled c909c4951f0cf35cbf96ecbd12e7b417f56b09fc processed all 16 private source pages; both outputs have 10 editable tables (cover 14 rows, page 7 legend 6 rows), and 2 actual image crops. Original 27 signed/engineering readings and 6 row relationships remain benchmark targets. LibreOffice independently rendered 19 A4 auto-flow pages and 20 Letter layout pages; layout did not yet recover 16 pages. Real Skia adapter in offline Node replay, no browser UI claim or raster OCR claim. Source page 4 has 16 clipped stored runs and visible heading/footer. Prior c909 predecessor full portable suite 6619 pass, 1 failure, 5 skipped; production single-word geometry corrected. c909 Guards, V3.1, OCR certification, Pages build success at check; remaining exact-head workflows in progress.
Root cause of residual wrapping: original embedded TrueType names (including Arial, Verdana, Cambria) hidden behind CID aliases; previous conversion used Aptos. Production change reads bounded SFNT name/style metadata through shared source font resolver; dedicated OCR proxy requests PDF.js fontExtraProperties (retains font data until proxy disposal), ordinary viewer unchanged. WeakMap caches per actual face. No embedded font bytes exported; fonts already present in repository used in four generated real-PDF test cases plus malformed input contrast. Font change and new rendered pagination are not yet validated. Work remains: actual repeated owner replay with new exact head, source line/cover flow, independent corpus and scanned/mixed actual OCR. No merge.

### Stage 6 — benchmark and corrective batch
Exact d5aa5af artifact 16444149963 replayed through compiled native source and DOCX modules with Skia (not browser UI), both real images included. Source font recovery: 220 Arial and 6 Symbol of 273 native prose runs; 47 no family (includes line separators). OOXML layout 399 Arial, 10 Times New Roman, 6 Symbol, 86 Aptos font declarations. Auto-flow 19 A4 pages, layout 20 Letter pages, same as prior. Independent LibreOffice visual comparison source vs output identified cover logos stacked in flow and extra breaks on reconstructed lines. Diagnostic-only XML width allowance of 12/24/36 pt reduced layout to 19 pages, not full resolution; not production evidence. Production changes use measured line height reserve into unused right margin only for multiline near-full-width lanes with no neighboring block, signed source-only right indent, single-line exact pitch bounded by source envelope and font size, compensate excess line leading in next gap; independently positioned pre-body captionless images are page anchored in layout mode. Other images remain inline. Fixed no-control-regex lint failure by equivalent character code checks. Five new falsifiers authored (anchored images, measured reserve, leading, adjacent lane, inline image contrast). Exact production validation pending; no merge. Source file not committed.
