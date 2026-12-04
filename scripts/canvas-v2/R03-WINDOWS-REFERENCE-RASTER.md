# R03 A02: Windows original-reference raster witness

Same predeclared real crop as the earlier Windows geometry and paint checks. Original bytes verified unchanged before and after. The private PDF, its digest, coordinates and raster buffers stayed on Windows. No app, schema or fallback change.

PDF.js 5.6.205 legacy on Node 22.23.2 used its existing local canvas backend. MuPDF 1.26.7 was the independent witness. Annotations were disabled in both; opaque white, same viewport and integer pixel crop origin, no resizing. PDF.js restarted the document between repeats. Result counts compare maximum absolute RGB channel differences, not decoded object identity.

| DPI | Pixels | MuPDF repeat changed | PDF.js repeat changed | Cross-renderer any / >1 / >32 / >127 | PDF.js 11-pixel pad vs direct crop |
| --- | ---: | ---: | ---: | ---: | ---: |
| 144 | 642,996 | 0 | 0 | 1,846 / 1,814 / 1,238 / 41 | 53 |
| 288 | 2,571,984 | 0 | 0 | 3,638 / 3,578 / 1,305 / 34 | 168 |

With a common two-pixel border excluded, zero shift gave the fewest >1 differences in the nine integer offsets from -1 through +1 (1,765 and 3,536; next-best offsets 2,019 and 4,496). This checks for a simple one-pixel origin error, not for all subpixel registration effects. The padding differences had zero pixels >32; excluding 32 pixels at each edge left 0 at 144 DPI and 1 at 288 DPI.

A separate 144 DPI PDF.js full-viewport render, cropped only after rendering, differed from both direct crop (388 pixels) and padded crop (377 pixels). No full-viewport 288 DPI claim. A deterministic tight crop is therefore **not** an exact substitute for the corresponding pixels of the full-page reference in this test. Cross-renderer differences cannot safely be dismissed as antialiasing alone; this comparison does not establish native glyph equivalence.

Use whole-original-page rendering as the proposed reference path, not a tight offscreen crop as an exact oracle. Retain the crop as reference-only; actual Windows browser/app reopen, mixed geometry/paint, and editable reconstruction remain unproven. No advancement to A03 or change to production.
