# Existing-text clearance benchmark

The first required pair tests whether a PDF editor can distinguish a wider draft
that fits from the same draft obstructed by drawing paint. The two source PDFs
have two pages, embedded Liberation Sans TrueType, an active even-odd clip, and
eight content entries on the affected page. Only the position of the blue
rectangle differs. Both use the edit `TAG.` → `TAGS.`.

| Case | Measured word widths | Obstruction distance from origin | Expected result |
| --- | --- | --- | --- |
| TXT-01 | 25.668 to 33.005 pt | 85.0 pt | Save the wider label at the original position. |
| TXT-02 | 25.668 to 33.005 pt | 26.5 pt | Refuse the expansion and preserve the active revision. |

The source and reference files are synthetic. ReportLab 4.4.9 authored both
drawings independently of the PDF Hub edit code. The font file SHA-256 was
`bade59d822652f76e6941aa87b40a87c13d1cc70db98ededb5011127efafd1d3`.
The stream partition preserves the concatenated PDF program. The manifest pins
all PDF bytes. TXT-02's wider-label reference is a counterfactual that verifies
the obstacle can detect damage. The original is the expected saved result.

On baseline `e4a1fdb2bb3ebfeea35abf9b4aa6fdfd4ceb0d28`, both editors refused
both files. The Inspector admitted a shorter-label control on both. The
counterfactual touched 210 protected pixels at 288 dpi in Poppler and 214 in
MuPDF. Those counts are observations using Poppler 26.05.0 and MuPDF 1.26.11.
The benchmark requires a measurable protected change in both renderers and zero
changes in approved saved output.

## Run

Install Poppler's `pdftotext` and `pdftoppm` executables, then run from the repo
root with the test dependencies installed in a Python environment.

```sh
python3 -m pip install -r validation/existing-text/requirements.txt
python3 validation/existing-text/verify.py
python3 validation/existing-text/verify.py --case TXT-01 --actual /path/to/saved.pdf
```

The first command that runs the verifier checks the frozen references and
injects a 0.25 pt neighboring text shift, a white patch, invisible old text,
and a one-pixel drawing defect. The saved-PDF verifier compares PDF stream
programs, font bytes, text coordinates, protected rectangle pixels, and whole
page renders at 144 and 288 dpi. Its expected difference mask comes from the
frozen input and expected reference. It accepts normal Save serialization
changes such as producer, timestamps, xref offsets and stream compression.

With the frontend installed and Chromium available, run the app journey from
the repo root. The frontend release workflow enables the independent verifier
and retains its results with the browser report.

```sh
PDF_HUB_VERIFY_EXISTING_TEXT=1 pnpm -C frontend exec playwright test e2e/existing-text-clearance.spec.ts
```

Use `PLAYWRIGHT_BASE_URL` to run against a local production preview. The browser
opens the pinned PDFs, uses both editing entry points, downloads each result
and reopens it. It verifies the application's active revision and history on
refusal. The Inspector switches from a previously approved shorter draft to
the new draft. The mutation test also changes the active clip after Check to
verify that Apply recomputes proof before writing.

## Scope

This benchmark starts with source-exact horizontal text in embedded simple
TrueType fonts. Expansion evaluates rectangular path clips using both fill
rules, intersects page bounds, and checks nearby paint using conservative ink
bounds. Geometry that cannot be resolved in the candidate area requires further
qualification. The original reported drawing, complex glyph configurations,
shared Form editing, and device latency budgets have separate acceptance gates.

## Protocol basis

```text
V3.1
Common@1b31aeb9c63bd075465ad696bb8c19cba471cfb6
TPG-2P-2026-09-28-R3
```
