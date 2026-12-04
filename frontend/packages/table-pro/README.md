# v0.6 — Writer V2 integration foundation

New modules: `src/overlay-sdk.ts`, `src/overlay-renderer.ts`; expanded `writer-adapter.ts`, core styles, rich runs and per-edge document layout. The host-facing point API retains existing CSS-pixel canonical model units to maintain project compatibility. It emits drawing instructions and stable hit regions, not finished PDF drawing. Canonical legacy migration retains source IDs, formatting, explicit header row content and recoverable covered values. The existing legacy projection is still limited for mixed rich text and repeated explicit header rows.

Verification: 74/74 Node tests; 5 previous Chromium suites plus 1 controlled overlay fixture pass. See `test-results.txt`, `browser-results.txt`, `integration/PDF-Hub-integration.md`. This release is local; no PDF Hub source or GitHub branch has been modified. The package can be installed with `python integration/install-package.py /path/to/Pdf-Hub`. Actual live host activation, combined exports and reload recovery are not yet verified.

---

# Table Pro 0.5 — Office interoperability, Writer V2 migration and bounded row rendering

Independent TypeScript table kernel and working rich-text and paginated document editor. No network calls, paid dependencies, source-evidence requirements, review states, qualification gates or approval workflows. This extends v0.4; the complete Table Pro roadmap is not yet implemented.

## Run

Open `table-pro-offline.html` in a modern browser. It contains the compiled code, requires no installation and runs without a server. Browser policies may restrict local file storage and clipboard access; explicit JSON download remains available where browser downloads are permitted.

Alternatively, serve the package directory with `python -m http.server 8080`, then open `http://localhost:8080/web/`.

## Build and test

Use Node.js 22 and TypeScript 5.8.3. If TypeScript is not already installed, `npm install` installs the sole development dependency. No runtime dependencies.

```sh
npm run build
npm test
```

`npm run build` compiles the TypeScript modules and produces the offline HTML. The source entry point is `src/index.ts`; compiled ESM and declarations are in `dist/`. The optional Python Playwright smoke test (`tests/browser_smoke.py`) requires Playwright and Chromium. Run against an already served editor, with `TABLE_PRO_URL` and `CHROMIUM` set as needed. `TABLE_PRO_INLINE=1` tests the offline HTML directly, without navigation or local-storage reload testing.

## Current implementation

- Stable row, column and cell identities, canonical grid ownership, rectangular merge expansion.
- Insert/delete rows and columns, merge/split, edit, style, resize, rectangular paste.
- Undo/redo with reversible cell patches and a bounded history. Revisions remain monotonic; IDs are not reused by undo.
- Import recovery preserves malformed, overlapping or orphaned input payloads in an optional recovery area. Valid native project roundtrips retain identity and data. Recovery of a malformed project can regenerate IDs.
- CSV/TSV import and CSV export with escaped fields; default formula-text protection for spreadsheet applications. CSV omits merges and styles; native JSON retains them.
- Rich-text formatting runs with range-level bold, italic, underline, superscript, subscript and font size. Plain text remains the compatible interchange representation. Edits preserve matching prefix/suffix formatting; merge preserves run styles; undo restores original cells. Older v0.1 JSON remains readable.
- Independent layout engine: injected font measurement, fixed/content/page sizing, grapheme-safe width minima, wrapped text, merged-height constraints, shared-edge border resolver, and repeated leading header rows.
- Document preview and browser Print / PDF use resolved geometry; fitting merged row groups remain together. Oversized groups may split with exact source geometry coverage and an advisory warning where a shared safe text break is unavailable. The editing grid still uses native HTML table layout.
- Basic standalone DOM editor, keyboard navigation, range selection using Shift, formatting, clipboard, Save/Open, local-storage recovery and download fallback.

## Core API example

```js
import { createTable, TableSession, serialize, occupancy } from './dist/index.js';
const session = new TableSession(createTable(3, 4));
const id = occupancy(session.document).grid[0][0];
session.execute({type: 'edit', id, text: 'DESIGN CONDITIONS'});
session.execute({type: 'merge', range: {r0: 0, c0: 0, r1: 0, c1: 3}});
console.log(serialize(session.document));
```

All work occurs locally. To recover a saved table, use Open. To persist current edits portably, use Save JSON. Merge concatenates nonempty cell text in row-major order; Split leaves that combined text in the surviving anchor. Undo restores the original individual cells. Deleting the last row or column clears its values instead of removing the minimum grid.

## Historical v0.2 verification and limitations

`test-results.txt`: 40/40 passing Node tests, including the 21 original regressions, 19 new content/layout tests and the original 2,000-operation randomized test. `browser-results.txt`: two Chromium inline smoke scripts passed; 80-line engineering schedule printed as 3 PDF pages, with all 80 unique line IDs extracted exactly once. Browser PDF test uses optional `pdfinfo` and `pdftotext` tools. Run `TABLE_PRO_INLINE=1 python tests/browser_smoke.py` and `python tests/browser_document.py` with Playwright and Chromium installed. Actual hosted navigation, persisted reload and Windows-specific behavior remain unverified.

Current resource limit: 100,000 logical positions. Grid rendering is not virtualized; the creation/occupancy benchmark is not an interactive performance benchmark. Commands still clone the model and compare patches. Rich text supports styled text runs, not full paragraph objects, inline images, editable equations or nested tables. Browser font shaping and precise print fidelity across engines are not established; oversized cell content may cross a page boundary. The browser print path is not a dedicated PDF writer or PDF/A export. Fixed widths can expand for indivisible glyphs. Persistence still uses local storage rather than IndexedDB. Native PDF/OCR reconstruction, DOCX/XLSX export, PDF Hub integration and full SDK embedding remain pending. No GitHub repo was created or modified. No mandatory review, evidence or qualification restrictions exist.

## v0.3 — Reconstruction kernel

The v0.3 offline workbench accepts geometry or indexed cell JSON through **Import PDF / OCR geometry**. It does not open PDF/image files directly: PDF Hub (or another host) supplies extracted lines and text/OCR tokens. No OCR engine, PDF parser, paid dependency or remote service is bundled. All existing editing and Save/Export operations remain available irrespective of recognition confidence or optional source details.

Public exports (`src/reconstruction.ts`, re-exported by `src/index.ts`):
- `reconstructTable({region,lines,tokens,raster?,mode?,tolerance?,headerRows?})`: top-left coordinates, same units throughout; joins collinear coverage, reconstructs rectangular merged cells, assigns text by overlap, falls back to spatial text alignment. `region` is `{x,y,width,height}`, line segments are `{x1,y1,x2,y2}`, tokens are `{x,y,width,height,text,id?,confidence?}`.
- `fromIndexedTable({rows,columns,cells,headerRows?,columnWidths?,rowHeights?})`: zero-based explicit cells `{row,column,rowSpan?,colSpan?,text,sourceId?,confidence?}`. No positional-array guessing. Conflicting/out-of-bounds records retained in recoverable project data; spans clipped to bounds. Unreadable values are not coerced to zero.
- `detectRasterLines({width,height,pixels,channels?,bounds?,threshold?})`: grayscale (1 channel) or RGBA (4 channels), axis-aligned dark-run detection from an already deskewed crop; optional bounds convert pixel coordinates to source coordinates.
- `importReconstruction(payload)`: accepts `kind: "table-geometry"` or `kind: "indexed-table"` plus corresponding fields. Result includes editable `table`, `method`, warnings, source boundaries and token assignment indices. Only the table and recovery records persist in the current project format; full provenance is not required or persisted.

Example file: `benchmarks/reconstruction/engineering-table.geometry.json`. Open it using the new import button, then edit/save/export normally. The matching PDF and grayscale raster are development fixtures. `generate_fixture.py` uses ReportLab and PyMuPDF solely to generate/extract the fixture (not runtime dependencies). Geometry and raster tests compare to independently specified table values and merged-cell ownership. The raster fixture supplies native text tokens to isolate line reconstruction; it does not test OCR accuracy.

Verification: 57/57 Node tests (40 prior + 17 reconstruction tests), 3 Chromium smoke scripts passing, including 80-row PDF print regression. See the included logs. Tested via inline browser loading, not deployed hosting.

Remaining scope: PDF Hub adapter wiring, real PDF/image file extraction and OCR runtime, deskew/rotation and complex/degraded scans, multiline borderless grouping, large-reconstruction profiling, virtualization, dedicated editable DOCX/XLSX exports, IndexedDB. Missing boundaries can be ambiguous; the heuristic is not guaranteed to distinguish fully erased rules from true merges. Optional warnings and recovery data never require approval. The existing 100,000 logical cell limit and input/resource checks are technical constraints, not evidence or qualification gates. No production deployment or repository changes have been made.


## Historical v0.4 implementation and verification

This batch adds three independent modules: `src/deskew.ts`, `src/html-format.ts`, `src/storage.ts`, and integrates them in the offline editor and public entry point.

- `reconstructTable({...input, deskew:true})`: optional projection-based rotation correction for grayscale/RGBA scanned tables. Searches ±12 degrees with coarse and fine angular steps, applies a nearest-neighbor padded raster transform, and transforms supplied vector paths and token bounds into the corrected frame. `deskewAngle` reports the applied correction when nonzero. Returned boundaries are in the corrected frame, not the original source coordinates. The `deskewRaster()` API returns point/rectangle mapping functions for clients. Aligned or weak-signal crops stay unchanged. No OCR engine is bundled. Pixel budget remains 16 million; failure falls back to the original reconstruction. Resampling-specific gap tolerance does not change the prior raster path.
- `reconstructTable({...input, multiline:true})`: optional conservative borderless continuation grouping. A closely spaced single secondary-column line following an anchored data row can be attached to that row when a later anchored row supports the inference. This is a heuristic, not full semantic row recognition; default is off to avoid silently conflating genuine sparse rows.
- `importHtmlTable(source, dom?)`: browser-side import of the first HTML table, using an inert template. Reads spans, leading header rows, supported inline rich-text formatting, numeric-looking strings, column widths and basic cell styles. Script/style/embedded content is omitted; image alt text is retained, not the image. Does not attach untrusted source markup or fetch source resources. Arbitrary external CSS, nested-table semantics, equations and complex borders are not preserved. The portable native JSON format remains the lossless project format.
- `exportHtmlTable(table)`: editable HTML table with row/column spans, headers, column widths, supported rich text, alignment and basic borders/backgrounds. Escapes cell content. Available in the standalone application through **Export HTML**; open `.html` or `.htm` using **Open table**. All editing actions remain available immediately after import.
- `BrowserRecoveryStore`: optional asynchronous IndexedDB recovery with serialized writes and timestamp comparison, alongside localStorage fallback and backward-compatible reads of v0.3 snapshots. On startup a newer snapshot is restored only if no new user edit has begun. Explicit Save JSON is independent of both storage paths. Browser permission/storage errors remain advisory; no evidence or qualification check controls editing or exporting. The ordinary asynchronous file-open path preserves current edits by downloading an imported copy if the active document changed during file reading.

### Actual v0.4 verification

- `npm test`: 62/62 passing tests, including 57 previous tests and 5 new tests. Includes original 2,000 randomized structural operations; native/raster PDF fixture regression; deskew angle correction at -7°, 0° and +6°; synthetic 6° rotated ruled table with original token coordinates; multiline grouping; HTML escaping and span export.
- Four Chromium inline smoke scripts pass: editing, rich text and printing, reconstruction, HTML roundtrip. The 80-row print benchmark retains all 80 line IDs exactly once across three pages. HTML test checks merged title/header and vertical span, styled text and superscript, literal formula text, leading zeros, malicious script omission, no observed external requests and zero uncaught JavaScript errors.
- `TABLE_PRO_INLINE=1 python tests/browser_v04.py` exercises the new HTML path. The same script contains an IndexedDB committed-write/reload test in navigated mode. Navigation to the isolated test origin was rejected by the environment (`ERR_BLOCKED_BY_ADMINISTRATOR`); this persistence test has not passed or been exercised beyond navigation. Test in a permitted browser before relying on auto-recovery. No production deployment is claimed.

Remaining: more degraded/rotated scan fixtures, semantic multiline grouping and source correction UI, XLSX/DOCX native adapters, multi-document persistence/concurrent browser-tab handling, virtualized renderer, direct PDF/image extraction and PDF Hub integration. No existing repository has been modified. No qualification, evidence or approval gates have been added.


## v0.5 — Current implementation

- `exportXlsx(table)` / `importXlsx(bytes, index=0)` and `exportDocx(table)` / `importDocx(bytes, index=0)` produce/read actual OOXML ZIP packages, with editable Office tables, horizontal/vertical merges, basic cell styles, leading headers, column widths and supported rich runs. Import returns `{table,name,count,warnings}`. The standalone Open table accepts `.xlsx` and `.docx`; choose a 1-based **Sheet / table #** before opening to import a different worksheet or top-level Word table. Export produces one table/worksheet. No formula execution, remote resources or external services. XLSX values are exported as literal strings, including formula-like text and leading zeros. On import, a formula's cached value is used when available, otherwise its literal expression; source formula information remains in recovery. Numeric/date/custom Excel number formats are not interpreted. DOCX uses native `gridSpan`, `vMerge`, `tblHeader` and rich text runs. Nested Word table XML can be retained as recovery data; images, equations, advanced styles, other document content and arbitrary workbook features are not fully reconstructed. XLSX width conversion and border styling are approximations. JSON remains the lossless canonical format.
- `packZip` / `unpackZip`: no runtime dependencies. Stored ZIP output and stored/deflate input using browser DecompressionStream; CRC and declared size validation; 64 MiB XML expansion/input limit, 4096 entries, no ZIP64, encryption or external package resolution. XML import uses DOMParser, so Office import requires a browser DOM or equivalent implementation. These are technical resource limits, not approval/evidence gates.
- `fromWriterV2(data)` / `toWriterV2(table)`: reference legacy adapter based on PDF Hub `50535d59d91fff10e7d5188a08cfe1186dea7215`, `frontend/src/core/writer-v2/types.ts`. Synthesizes actual header rows only when legacy `hasHeaderRow` is not false, restores merge owners and converts points to CSS pixels (4/3). Legacy projection keeps explicit rows and avoids duplicating the synthetic header; mixed rich runs and repeat-header semantics are reported as projection limitations. IDs are generated on legacy migration; canonical native JSON identity remains stable. Not wired to the live PDF Hub app. Legacy table objects may be opened as JSON in the workbench.
- Content-only edits use a copied cell/index and single-cell undo patches instead of deep-cloning and diffing the entire table. Structural commands retain their existing behavior. Tables above 200 rows mount an 80-row window, expanded as needed to include complete vertical merges. Previous/Next and Go to row navigate the canonical grid; keyboard navigation and range merges work across windows. This is explicit row-window navigation, not continuous scroll virtualization, and columns are not virtualized. Full-table model, serialization and structural scans remain; very large merged groups can expand the window.

### Executed v0.5 verification

- `npm test`: 68/68 tests pass, including 62 previous tests and six new tests; the previous 2,000-operation random regression remains included.
- All five Chromium inline suites pass. New suite uses openpyxl, XlsxWriter and python-docx to generate independent input and inspect exported packages. Tests merges, headers, rich runs, leading zeros, formula literals, cached formula recovery, shared strings and alternate sheet/table selection. A 1,000 x 20 table mounts 1,600 cells initially; final-row edit/undo/redo and a merge crossing the window boundary pass. No uncaught JavaScript errors. Timing is a single environment-specific scenario, not p95 latency.
- Run `TABLE_PRO_INLINE=1 python tests/browser_v05.py` with Playwright, Chromium, openpyxl, XlsxWriter and python-docx installed. These are test dependencies only. See `test-results.txt` and `browser-results.txt`.

### Remaining

Structural boundary correction, actual PDF/image host extraction, real degraded-scan validation, continuous row/column virtualization, incremental persistence and layout, full Office fidelity and production Writer V2/OCR/Chart/MTO integration remain pending. True IndexedDB reload and desktop Excel/Word UI compatibility remain unverified. No repository has been modified or deployment performed. No runtime qualification, review, evidence or OCR confidence blockers have been introduced.

## v0.7 — PDF overlay and variable-region flow
- `region-flow.ts`: layout-coordinate pagination across unequal physical placement rectangles, repeated leading headers, uniform per-fragment width fitting, vector clipping and oversized text-band recovery. Continuation-region ownership is supplied by the host. Remaining content is explicitly reported rather than painted over unrelated PDF data.
- `pdf-vector.ts`: same measured layout to native PDF text/line/fill operations, font metrics port, per-edge styles, rotation/crop/UserUnit transforms and structural pdf-lib adapter.
- `writer-host.ts`: host-owned canonical snapshot and pending-cell draft handling (no evidence requirements or additional database).
- `integration/pdf-hub/`: actual host-specific adapter and Vitest integration test based on PDF Hub `50535d59`; legacy tables are not switched to canonical editing yet. Host font resolution is injected. The independent ReportLab/pypdf real-PDF benchmark is not an execution of this host adapter or pdf-lib.
- Known limitations: region width changes use uniform scaling rather than per-region text reflow; a very short region may shrink a complete text band; a host must provide continuation pages; fonts must have suitable glyph coverage. Actual live Writer UI/Save/Open, full PDF Hub typecheck, native annotation preservation and PDF/A are not verified in this batch.
