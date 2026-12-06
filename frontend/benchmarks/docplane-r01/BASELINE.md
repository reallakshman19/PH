# R01 baseline on the initial benchmark build

Local production preview, Linux Chromium. Source: the checked-in synthetic R01 PDF. These observations are **not** a release qualification or recognition guarantee.

| Region | Observed | Not proven / difference |
|---|---|---|
| 1A, clean scan, Text | Read the tag, ordinary prose and the clearance | A true minus sign in `−0.35` came back as an em dash. The exact transcription does not pass. |
| 2B, skewed scan, Low contrast | Returned editable candidate text and kept `0.035 kPa` | `ΔP` became `AP`; `⌀21.30` became `221.30`; the exponent in `GM/r²` was not recovered. |
| 3A, schematic | The schematic engine retained the vector paths | A fully classified netlist was not established. The exported base paths alone do not prove the positive and negative junction assertions. |
| 3B, plan, Centerlines | Returned all three intended plan segments | The four drafting strokes in the crop were also returned as route candidates. This was an uncalibrated check, not the 600 mm holdout test. |
| 4, ISO, Thick strokes | Exactly three intended segments in the base route export, without the unrelated dashed drafting line | No claim of printed-dimension assignment or resolved XYZ. |
| 5A, rack | Opened in the assembly-section engine as editable 2D linework with no physical quantities inferred | Individual symbol recognition was not scored. |
| 5B, pipe cut | Source Regions with explicit pipe-cut confirmation produced 48.000 and 39.000 pt radii | The millimetre answers in the oracle are calculated using the printed control, not reported as app output. |
| 6, native wide grid | Download CSV matched the expected 6 × 12 cell matrix exactly | This is native text and vector evidence, not scanned OCR accuracy. |
| 7, raster wide grid | Recovered 6 × 12 cells and the merged title. 56 of 59 populated entries exact | `B-01` and a printed `0` exported blank; `C-07` exported as `c-07`. Blank can therefore mean unread, not merely empty. |
| 8, mixed | Canvas route opened, scanned tag and hold time read, table inserted as editable Writer data. A fresh browser reopened Canvas and Writer data and retained original PDF bytes | This exercises workflow isolation and a representative result, not high-coverage engine accuracy. |

Keep the R01 input and expected outputs fixed when improving an engine. Add difficult new cases as a separate revision rather than changing the answer to match the current output.
