# DocPlane Benchmark R01

Open DocPlane with no document loaded and choose **Open benchmark PDF** (test tube icon). It opens a normal, editable workspace: no scores, background uploads, new processing engine, or restrictions. You can also open `frontend/public/benchmarks/docplane-benchmark-r01.pdf` as an ordinary file.

This **synthetic** eight-page sample recreates failure modes from scanned instructional pages, engineering drawings and wide line lists. The public sample contains no original owner pages or owner data. Original-file verification is separate. A rack symbol does not identify a pipe's wall thickness, and a printed isometric dimension is not a scale reference.

| Page | Procedure | What to check |
|---|---|---|
| 1 | Engg → Region based OCR → Text; select each column | Exact tags, signs, decimal strings, units, lines and column ordering |
| 2 | Compare Text and Low contrast on identical crops | Wrong vs unreadable numbers and symbols; score the formula as a separate case, not as exact prose recovered |
| 3 | Convert to Canvas → Schematic on A; Piping → Plan → Centerline on B | One three-way process node at the filled dot, none at the dashed crossing. Plan calibration 200 pt = 1000 mm; use its independent perpendicular 120 pt span to check 600 mm |
| 4 | Convert to Canvas → Piping → Isometric | Check which 337 / 810 / 240 mm dimensions are supported by actual span matches. No measured length from scale; never treat the unrelated dashed line as a run |
| 5 | Try the rack and confirmed pipe cut separately; follow the instructions below | Score symbol locations only on the rack. For the confirmed cut, expect 48 pt outer and 39 pt inner radius. With 96 pt = 120 mm the independent OD, ID and wall answers are 120, 97.5 and 11.25 mm |
| 6–7 | Region based OCR → Ruled table; select grid border through last row | 12 × 6 grid, merged title printed once, blank stays blank, no dropped leading or trailing zeros in serialization. Score native vs scanned recognition separately |
| 8 | Convert to Canvas in A; read OCR in B; insert C into Writer | Source stays visible and each region independently editable. Save Project, reopen, change one Writer cell, and check the other regions plus the original PDF bytes |

For page 5B, use **Engg → Workspace tools → Canvas & MTO → Source Regions**. Go to source page 5, choose **Draw new region**, and crop the two labeled rings. Set **View → Pipe Cross-Section** and check **The drawing identifies this region as a pipe cross-section**. Use **Save & open in Canvas V3**. Confirm the two radii in sheet points; do not expect the app to infer any physical sizes. Do not check that box for the rack symbols.

`expected.json` pins the PDF hash and all rectangles in PDF points from the upper left. The CSV files specify default output as a matrix, independent of extraction. Separate structural differences, exact field errors, missing values, and wrong assignments. Do not turn difficult or unsupported results into a successful score. Do not claim coverage of all app engines or of an actual drawing based on these synthetic checks.

## Reproduction

From the repository root, `python frontend/benchmarks/docplane-r01/generate.py` builds the PDF and oracle files from invented source values. R01 was built with Pillow 13.0.0 / ReportLab 4.4.9 using DejaVu Sans normal and bold. Set `DEJAVU_FONT_DIR` if your fonts are not installed in the usual Linux location. Different font or library versions can change the PDF bytes; record that as a distinct fixture revision rather than changing the checked-in hash silently.

`frontend/e2e/docplane-benchmark-lab.spec.ts` tests the installed sample and representative workflows against the built app. The manual matrix above covers more accuracy cases than that smoke suite.
