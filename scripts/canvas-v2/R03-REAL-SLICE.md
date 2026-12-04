# Canvas V2 R03 A02: Windows drawing crop, measured first pass

**Disposition: reference-only for this crop; A03 remains on hold.** This is a read-only, implementation-team feasibility result, not a released browser fallback.

- Basis: the first bounded experiment in [R03-G0-G1.md](R03-G0-G1.md), reviewed head `c975f9d16e2d9692eb15fc5bb5acea05bb93cf29` / tree `79be1fc6549f599baf8307a1c52f3570af52f30f`. The carried-forward dataset is the denser of the two approved engineering sheets. The first crop was declared as the centered fifth by width and height before matching. It was not enlarged or moved after observing misses.
- Local Windows only. Python 3.12.14, pypdf 6.21.4 and independent MuPDF drawing records / raster reference. Annotation appearances excluded. Source SHA-256 confirmed locally before reading and bytes compared again afterward. No original changes, external PDF transfer or disk PDF output. Only aggregate results are published; no crop image, source digest, coordinates, identifier, or text is included.

## Geometry and scope

A narrow source walk used decoded content order and composed graphics transforms; unknown operators outside this trusted profile were not admitted. It recorded one rectangular clip and counted all vector paints against the fixed crop by projected path bounds; inclusive bounds count contact and zero-width bounds. The independent MuPDF vector inventory and painted-bounds log were inspected separately. The path join was one-to-one by unambiguous ordered line-segment endpoints within 0.01 canonical pt, with no order-only ties, reversed-path equivalence or count-based matches.

| Observation | Result |
| --- | ---: |
| Source vector paints on sheet | 49,534 |
| Source / MuPDF vector paints touching the crop | 5 / 5 |
| Source vectors wholly in / crossing crop | 1 / 4 |
| Unique directed geometry matches / ambiguous | 4 / 0 |
| Unmatched on source / reference side | 1 / 1 |
| Largest point error among matched records | 0.000273 pt |
| MuPDF text paint bounds touching crop | 3 |

The matching witness does not prove identical painted envelopes, glyphs, or stable source-to-preview occurrence IDs. The unmatched paint remains unaccounted, not silently discarded. A single rectangle is not proof a crop is suitable for vector-only editable import.

## Visual falsifiers

In memory only, rewrote a disposable copy with the same path and font resources. Compared the annotation-disabled crop against the untouched source, then repeated after removing the source text objects, and after independently suppressing the one interior vector paint. The rewrite control detects mutations from reserialization itself.

| MuPDF independent raster | Unmodified rewrite | Text omitted | One interior vector paint omitted |
| --- | ---: | ---: | ---: |
| 144 DPI | 0 changed RGB pixels | 1,162 | 39 |
| 288 DPI | 0 changed RGB pixels | 3,855 | 106 |

An identical detector count does not preserve paint. Even a small record omission changes finite local evidence; dropping text changes the visible drawing substantially. These are negative controls, not a reconstructed positive render.

## Cost and next qualifier

Three repeated full-page passes in the same process, independently timed: raw decode/structural walk 7.65–9.96 s; MuPDF vector recording plus crop classification 0.80–1.19 s. These Python feasibility diagnostics are not PDF.js extraction cost, app latency, or fresh-process/browser benchmarks.

**Not run:** PDF.js occurrence reconciliation on the real crop, end-to-end reference-only browser reopen / blocked CAD mutation and export, accepted edited projection, and independent review. The former Windows scratch dependency file was unavailable to this run and no new writable D: scratch was used. Next: trace the unmatched record without relaxing the envelope; run the same fixed crop through pinned PDF.js and qualify the explicit reference-only browser path. Keep source bytes on Windows. No production behavior, fallback policy, or release flags changed.
