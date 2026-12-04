# Canvas feature continuity

The V3 workspace contains Engineering routes, Native CAD, MTO and 3D. Native CAD is the existing production SourceCadPreview, not a replacement implementation. Existing entry points and file formats remain. No existing CAD source files are deleted by this workstream.

| Existing capability | Current V3 access / implementation |
| --- | --- |
| Source, overlay, paths, layers, locate source, fit page/region/selection | Native CAD; original entry points retained |
| Draw line/polyline/rectangle/circle/ellipse/arc, edit vertices | Native CAD; engineering line authoring in Engineering routes |
| Object snap including curve intersections, tangent, perpendicular, midpoint, center | Shared native snap kernel; also used by Engineering routes |
| Move, exact offsets, nudge, axis controls, visibility, copy, delete, undo/redo | Native CAD; engineering move, offsets, copy/delete and atomic connected undo |
| Rotate, scale, mirror | Shared transform kernel in both modes |
| Split, trim/extend, offset, chamfer, fillet, join | Native CAD; route construction uses the existing native mathematical functions |
| OCR text/table and reference image import, editable text | Native CAD; existing OCR unchanged |
| Schematic editing and connectivity | Native CAD |
| Calibrated measurements, plan witnesses, manual straight centerline, elbow/flange review | Native CAD and existing guided plan workflow |
| Existing engineering transfers and MTO | Native CAD and existing MTO retained |
| Existing Pipe Runs and NTS preview | Existing operations retained; Pipe Runs region defaults to V3; legacy scaled port remains accessible |
| Profile extrusion and existing 3D tools | Native CAD, existing 3D workspace retained; V3 adds physical and drawing-space pipe previews |
| Standalone blank CAD and existing CAD drawing open/save | Existing StandaloneCadWorkspace retained |
| Existing application project ZIP and CAD edits | Existing save/open retained; V3 currently has its own portable ZIP and IndexedDB |
| Engineering region recognition, parametric connections, partial dimensions, cross-view core, MTO | V3 additions |

Current separation: Native CAD edits and reconstructed route edits are separate authoring stores. Native CAD saves through the existing application project workflow; V3 engineering routes save through V3 ZIP. Full cross-store editing, unified project archive, standalone V3 authoring, physical fitting meshes and runtime regression execution remain work to do. Do not remove the existing tools or entry points before equivalent functionality is available. This is a development inventory, not runtime restrictions or approval infrastructure.
