# CAD Canvas benchmark

Run from `frontend` with Chromium installed through Playwright.

```sh
pnpm run benchmark:cad-canvas
```

The command builds the production artifact and opens it in Chromium on port 4173. It writes the browser report and individual recorded comparisons to `test-results/cad-canvas/results.json` and `test-results/cad-canvas/checks.csv`. A failed scenario exits nonzero. Set `CAD_CANVAS_REPEATS` to run multiple fresh browser sessions on a pinned runner. The report includes sample counts, browser, platform, and observed p50/p95 timings. Latency budgets require a repeatable baseline.

## R01 reference

The three-sheet PDF is the original synthetic R01 drawing with SHA-256 `09abbe77cf24015c4ca92e23c6815d1f2519b236b6bb9da87fbfc1f610db5abe`. Its hand-calculated reference values are recorded on the drawing and as literal expectations in the benchmark.

| Fixture case | Independent expectation |
| --- | --- |
| Sheet 01, region porting | One editable L-shaped polyline and one rectangle in separate regions. The pipe uses canvas points (60,150), (132,150), (132,186). |
| Sheet 01, takeoff and native save | 3,810 mm of centreline and 3,225,800 mm² of area at 1:100. Saved PDF annotation coordinates match the source PDF points. |
| Sheets 02 and 03, mixed units | Individual rows of 2,540 mm and 100 in. Total of 5,080 mm. Recalibrate Sheet 03 after importing to check the live summary. |
| Rotated and cropped derivative | Rotation 90° with CropBox origin (40,200) maps the pipe to (50,20), (50,92), (14,92) in canvas points. The centreline stays 3,810 mm. |
| Viewer lifecycle | Zero 3D module downloads and WebGL context attempts while closed. Explicit toolbar activation loads the viewer. The test forces Canvas2D fallback, returns to the same PDF page, and checks that the 3D state clears on a document reopen. |

The ordinary browser suite also exercises native U3D export, polyline splitting and raster tracing. R01 qualifies the synthetic geometry above. CAD drawings from source exporters, engineering material schedules, dense workloads, and numerical solid or clearance qualification need their own reference cases.
