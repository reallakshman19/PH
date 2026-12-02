# PDF source CAD preview

In Takeoff → PDF Vector Port → CAD Shapes, Port Page and Port Region now open a review-only 2D scene. The default view is the PDF page-content reference (excluding PDF annotations). Overlay and Paths only show the independent path extraction. Use Fit / 2× / 4× and scroll to inspect. Where marked layers are identifiable, filtering applies to the paths, not to the reference. A path can be selected, nudged, hidden, or restored with Undo preview edit. These session-local edits are not saved or exported. The checkbox **Import PDF annotations (legacy)** retains the former annotation-writing workflow separately.

## Boundaries

- The source snapshot is anchored to the active document, revision, and page; a changed document or page cannot receive a late preview result.
- PDF.js supplies the page operator list and renders the independent reference. A separate worker retains interpreted painted paths in page coordinates, without stitching, snapping, curve flattening, or a 2,500-annotation cap. Region membership uses conservative path bounds, with a visible viewport crop. The renderer draws only intersecting paths to one viewport-sized canvas.
- The path preview is not a pixel-equivalent CAD rendition. The separate reference shows page text, images, PDF clipping and other content the editable paths do not reproduce. Path rendering can differ for clipping, stroke transforms, graphics state, fonts, and optional-content visibility. Underlay-only content does not get promoted to geometry. Layer IDs may be shown when human-readable names are not available.
- This path does not write PDF annotations, introduce takeoff rows, change Pipe Runs, or produce engineering dimensions, routes, or exports. CAD project persistence and schematic/scaled-plan interpretation are subsequent work.

## Verification

The synthetic browser checks compare reference and path output, hide/undo a real path, and limit a region without adding annotations. Unit checks assert original curves, stable path identity, exclusions, and a >2,500-path input. The existing CAD benchmark still tests editable PDF annotation output through the explicit legacy option.

In a local compiled Chromium replay on the same BUD-16 input as the audit, page 9 opened with 2,079 raw source paths and the previously missing continuous main route, and page 131 opened with 25,015 raw source paths including the large elbow. These path counts are not comparable to previous stitched annotation counts. The input bytes were unchanged. This replay was not run on Windows or production.
