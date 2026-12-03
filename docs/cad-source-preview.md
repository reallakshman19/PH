# PDF source CAD preview

In Takeoff → PDF Vector Port → CAD Shapes, Port Page and Port Region now open a review-only 2D scene. The default view is the PDF page-content reference (excluding PDF annotations). Overlay and Paths only show the independent path extraction. Use Fit / 2× / 4× and scroll to inspect. Where marked layers are identifiable, filtering applies to the paths, not to the reference. Use **Edit paths** for numeric moves, visibility and undo/redo. Keep edits with the existing **Write → Save Project** command. After opening the ZIP, open CAD Shapes on the same page again. No CAD changes are written into the PDF or exported to Pipe Runs. The checkbox **Import PDF annotations (legacy)** retains the former annotation-writing workflow separately.

## Boundaries

- The source snapshot is anchored to the active document, revision, and page; a changed document or page cannot receive a late preview result.
- PDF.js supplies the page operator list and renders the independent reference. A separate worker retains interpreted painted paths in page coordinates, without stitching, snapping, curve flattening, or a 2,500-annotation cap. Region membership uses conservative path bounds, with a visible viewport crop. The renderer draws only intersecting paths to one viewport-sized canvas.
- The path preview is not a pixel-equivalent CAD rendition. The separate reference shows page text, images, PDF clipping and other content the editable paths do not reproduce. Path rendering can differ for clipping, stroke transforms, graphics state, fonts, and optional-content visibility. Underlay-only content does not get promoted to geometry. Layer IDs may be shown when human-readable names are not available.
- This path does not write PDF annotations, introduce takeoff rows, change Pipe Runs, or produce engineering dimensions, routes, or exports. Schematic and scaled-plan interpretation remain subsequent work.

## Verification

The synthetic browser checks compare reference and path output, hide/undo a real path, and limit a region without adding annotations. Unit checks assert original curves, stable path identity, exclusions, and a >2,500-path input. The existing CAD benchmark still tests editable PDF annotation output through the explicit legacy option.

In a local compiled Chromium replay on the same BUD-16 input as the audit, page 9 opened with 2,079 raw source paths and the previously missing continuous main route, and page 131 opened with 25,015 raw source paths including the large elbow. These path counts are not comparable to previous stitched annotation counts. The input bytes were unchanged. This replay was not run on Windows or production.

## Project ZIP custody

A bounded optional `cadProject` manifest field stores only edited path references, represented-geometry hashes, offsets and visibility flags. It does not duplicate the source PDF, its pixels, or CAD path data. The field is bound to the exact embedded PDF SHA-256 and checked before project publication. On reopening CAD Shapes, each path must also match its captured geometry and style hash. A non-matching path remains visible as source and the edit is withheld with a warning; it is not silently rebased. If the PDF changes while editing, Save Project still succeeds for the current document, with an explicit warning that the older CAD edits were not included. Prior ZIPs remain readable without CAD data; older app builds do not understand the extension. The local undo history is not saved.

Browser verification downloads and reopens the ZIP in a fresh browser context. It independently checks the PDF hash, confirms no annotation was created, checks the hidden path and untouched control on the restored canvas, and verifies that changing a path hash does not hide the replacement path. Named private drawings are local-only test inputs, not included in the repository.

## Schematic connectivity review

After opening **CAD Shapes → Port Page** or **Port Region**, choose **Schematic**. This is a manual preview, not a recognizer or a piping model.

1. Choose a symbol type, enter its label, and click **Place symbol** and its location in the PDF reference. Symbols are bound to this page/region preview.
2. Choose the two confirmed symbols and **Process line** or **Signal line**. For a bent route, choose **Trace bends** and click the intervening corners. Confirm the link when you have reviewed it against the reference.
3. Review the symbols, link list, and separate process/signal groups. Only an explicitly marked junction can join links of the same kind. A visual crossing, a shared device symbol, or matching off-page labels do not establish an electrical, process, or cross-sheet connection. Off-page destinations are unresolved. Flow direction, device port semantics, mileage, dimensions, and 3D geometry are not inferred.

Return to 2D and choose **Write → Save Project** to keep the confirmed schematic graph along with ordinary CAD path edits. After opening that ZIP, select the same page and open **CAD Shapes → Port Page → Schematic** again. Pending clicks and undo history are not saved. Region views show only complete links wholly within the box and report hidden objects without dropping them from the project. The source PDF, annotation list and Takeoff/Pipe Runs do not receive any schematic objects.

The optional schematic manifest section stores confirmed page-space symbols and typed logical links with their waypoints, bound to the exact source PDF SHA-256. Page indices, reference bounds, symbol IDs and endpoints are validated. A view with mismatched page geometry withholds the graph; a changed PDF revision can still be saved as a project, with a warning that its earlier schematic was not included. Old ZIPs without schematic data still open.

Synthetic tests exercise a visual crossing, explicit junction, shared equipment with separate signal links, unresolved off-page symbols, undo and isolation from PDF annotations. A private BUD-16 page 9 local replay marked a disposal-water link and two safeguarding signals to the same logic block; both signals remained separate and all three off-page connectors stayed unresolved. This validates the reviewed sample only, not full-page automatic conversion.

A compiled Chromium round-trip on BUD-16 page 9 reopened the review in a fresh browser context: one process link, two independently grouped signal links, three unresolved off-page connectors. The original PDF inside the project ZIP matched the original input byte-for-byte.

## Scaled Plan calibration

Open **CAD Shapes → Port Page → Scaled Plan**. Confirm that the selected area is one scaled plan view, not a not-to-scale drawing, inset, or schematic. This confirmation is manual; no title-block or drawing-type detection is implied.

Select the plan area, then capture the witness marks of two separate printed dimensions, entering the printed values in millimetres. The two directions must be at least 75° apart, both click spans at least 10 PDF points, and the two derived scale factors must agree within 2%. The preview reports both factors and the angle. Replacing either witness or redrawing the area invalidates the measurement until it is checked again. Measurements are review-only 2D page-distance previews confined to that area; the tool generates no CAD edges, elevations, centerlines, Takeoff quantities, engineering exports, or persistent calibration.

Private verification on BUD-16 page 131: the **6,485 mm** horizontal dimension and **6,932 mm** vertical dimension each gave about **18.719 mm/PDF pt** from independently inspected source marks. That is about **1:53.06 equivalent in the PDF**, not the printed nominal **1:50**. A third **8,000 mm** dimension not used in the scale fit measured **8,001.2 mm** from the source marks. The Chromium click replay includes pointer placement uncertainty and was checked separately. No private drawing was added to the repository.

### Review a straight centerline

After a Scaled Plan region is calibrated, choose **Propose straight centerline**, then select the two opposite drawn edges. Only eligible native solid straight strokes are considered. Near-coincident same-layer strokes may represent one visible edge band; the source evidence lists the pieces retained. Ambiguous picks, incompatible layers, repeated selection of the same outline, crossings, tapers, and insufficient overlap are rejected. The proposal lies midway between the selected outlines over their common interval, clipped to the calibrated area. Review both highlighted outlines and use **Keep centerline preview** only if they are the intended boundaries.

On BUD-16 page 131, the straight leg between two fittings supports an independently checked PDF-axis midpoint at approximately x = 721.70 pt, between y = 413.44 and 706.84 pt. This is a local 2D centerline candidate, not a pipe diameter, elbow, branch, or validated engineering model. The preview is not saved or exported; a changed plan/calibration invalidates it.

### Review an elbow without bridging a fitting gap

Within a calibrated Scaled Plan, choose **Review elbow** and pick the two curved outlines. The preview accepts a bounded native Bézier arc or a sufficiently sampled thin faceted outline; it checks radial residual, angular coverage, common center, and matching end directions. It then asks for both adjoining straight outlines on each side of the bend. A centerline is offered only for one unambiguous assignment of four native straight edges that extend outward, are within 5° of their predicted tangent, and come within 1.5 PDF points of the corresponding arc ends. This is a review threshold, not an engineering tolerance.

The upper elbow on BUD-16 page 131 is drawn as two faceted bands. The fitted centers differ by approximately 0.28 PDF pt and the directions are consistent, but the four visible tangent gaps across the drawn flange details are about 18.84–21.12 PDF pt. The Chromium review keeps this elbow unresolved and does not draw a centerline or invent joining pieces. A synthetic continuous elbow passes; another with aligned gaps is refused. These previews do not infer a fitting radius for engineering use, and are not written to the PDF, the project, or exports.

### Review edge-on flange faces

If an elbow has aligned but separated walls, open **Review drawn flanges** and check the blue or violet end marker. The bounded review accepts only a unique pair of drawn edge-on rims: two opposed mating faces from distinct native paths, closed end caps and back rims, and two actual shoulder strokes on each side reaching the corresponding curved or straight wall terminals. Parallel leaders, a single transverse line, a blank gap, and multiple plausible pairs do not suffice. Near-coincident faceting for a single source rim is grouped; distinct source paths are not merged.

Select the highlighted blue elbow-side face and then the orange straight-side face to confirm that one connector. Zoom in if the strokes are too close to select reliably. The preview exposes the source IDs and page-space separation between the two drawn faces. This evidence is local to the current review/calibration. It creates no centerline across the gap, route, fitting dimension, elevation, annotation, or file write. Curved/projected, incomplete, and unsupported faces remain unresolved.

Private BUD-16 page 131 replay: the west edge-on pair was confirmed with two browser clicks at 2× zoom. Independent source-vector inspection puts the mating faces at x = 664.64 and 662.00 PDF pt (2.64 pt apart); the preview agreed. The projected faces at the other end did not qualify and the elbow centerline remained disabled. This verifies one drawing detail, not a general flange detector.

### Inspect projected outlines without confirming a connector

If the edge-on check is unresolved, select **Check projected outlines** for that end. It highlights local native cubic traces and lists the source paths and their offsets at common transverse stations. Narrow neck curves, nearly flat strokes, closed/folded traces, and curves outside the calibrated region are not accepted as rim evidence. A repeated stroke is not a second face. Separate native paths stay separate even when their silhouettes are very close. The analysis does not identify which surfaces mate or attach to the pipe. Even one consistent pair is evidence only, not permission to draw a connector, centerline, or 3D part.

On the south end of the page 131 elbow, three source traces yield two consistent projected pairings. Independent sampling of the original cubic commands also finds two plausible offsets, about 5.6 and 6.4 PDF points. The app lists both alternatives and withholds the connector. These are projected spacings on the page, not physical flange dimensions. The west edge-on connector still passes.

### Navigate the 2D source viewport

The Canvas header shows the current view. **Back** returns to the previous Canvas tab without discarding the current source. **Return to 2D** leaves the PDF page and scroll in place; reopening the same source Canvas view restores its display, layer and zoom/pan position. New port operations, source revisions or document sessions do not reuse another source's viewport.

In a ported CAD Shapes view, use **Select** for object and tool clicks, **Pan** to drag the view, and **Zoom in/out** or a two-finger pinch to zoom. **Fit Page** reveals the reference outside a ported region with the region marked; source selection and review are still confined to the ported region. **Fit Region** returns to the ported area. Escape cancels the active capture/gesture before going Back. Camera changes are not edits and are not written into the project. Existing annotation-only CAD outlines and 3D camera tools are unchanged.

### Edit paths and save a project

Choose **Edit paths** and select an outline. Apply signed X/Y offsets in PDF points or nudge by 4 points. Right and down are positive. **Hide path** retains the offsets; **Restore visibility** reveals it at the moved location. Use the **Edited paths** list to reselect hidden or off-screen paths. **Reset to source** removes the offset and hidden flag together. Undo/Redo tracks path edits, not camera moves, and remains available while revisiting the same live preview; the stack is not serialized in the ZIP.

**Canvas project backup** shows CAD path changes and schematic pages not yet included in a project ZIP. **Go to Save Project** returns to the Write toolbar. Use its existing **Save Project** command to write the ZIP. When the ZIP is sent to your browser, the panel compares against what that ZIP actually contains; check Downloads before closing. To restore it, use Write → More → Open Project, then select the same CAD Shapes source and open Edit paths again. The original PDF and Pipe Runs remain unchanged, and only source-matched edits are restored.

For a direct move, select a visible path, turn on **Move path**, and drag that path. The blue ghost shows the pending displacement; only releasing inside the permitted viewport creates one undoable offset. Escape, losing the pointer, releasing outside the region, or starting on a different path does not commit. Use Select or Pan to leave the move tool. Numeric offsets remain available for precise entry.

**Fit Selection** frames the visible portion of the selected path, including any Canvas offset, within the current Page or Region view. It does not add an undo step. A hidden path or a path moved entirely outside the ported region cannot be fitted. **Locate on PDF** returns to the PDF and briefly outlines the original source area, even if the Canvas path has moved or is hidden. The outline is only a viewing aid, never a PDF annotation or a saved change.

For precision moves, **Move axis** constrains drag and nudge to X or Y. Choose a **Nudge step** in PDF points (default 4 pt), and turn on **Snap drag** to round the distance moved to that step, measured from where the drag began. A locked coordinate keeps its exact value. **Apply offsets** always uses the exact signed X and Y entered, regardless of axis lock or snap. These are view controls, not features of the PDF or project ZIP format.

### NTS Auto Join in Pipe Runs

Open **Auto Join** in Pipe Runs. Pick a sheet tolerance greater than 0 and at most **6 mm** (default 6 mm); it is measured on the PDF sheet, independently of viewport zoom, CAD scale and model XYZ/elevation. Preview scans the active page, scoped to the loaded geometry when applicable. Near matches outside that selection can still block an ambiguous pair. Only unique open ends with aligned outward directions and matching recorded line tag and bore can be checked. Coincident ends, components, competing endpoints and incomplete metadata are not applied.

**Apply checked** writes dashed review links to the Stick view. **Undo join batch** reverts the last batch. Links never move geometry, create pipe segments, change measured lengths, or feed CAD/engineering export. The ZIP stores review links against the exact source PDF hash; **Write → Save Project** keeps them and **Write → More → Open Project** restores their sheet detail even if no Pipe Runs are loaded. An overlay is drawn in Stick only where matching pipe endpoints are available; the ZIP does not manufacture any Pipe Runs. A different source revision is not eligible for those marks. Measured XYZ auto-joining is not enabled by this NTS tool.

For new NTS joins, port or trace **Pipe Runs** into Canvas/MTO first. Give both runs the same verified line tag and bore in the MTO branch table. PDF annotations are not scanned for new joins. Canvas geometry edits invalidate previous proposals and withhold applied review marks until a new preview. Save Project reopens the separate Canvas objects and their matching NTS review; older detached sheet receipts remain detail-only. The measured 25 mm XYZ review is a separate input and does not use PDF or Canvas coordinates.
