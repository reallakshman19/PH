# R03 A02 | Standalone browser reference witness

**Disposition:** Bounded browser reopen and command-refusal proof on two
authored B06 fixtures. **G1 remains blocked.** No application branch behavior,
production schema, CAD export path, or A03 decision is changed.

After the unresolved Windows crop in `R03-REAL-SLICE.md`, this test checks the
alternative: show the whole original page through the existing PDF renderer,
not an incomplete editable conversion and not a screenshot reconstructed from
CAD. The harness is not the application. It has no customer-file inputs.

## Reproduce

Install frozen frontend workspace dependencies. With the existing Chromium
runtime installed, run from the repository root:

```sh
CV2_BROWSER_EXECUTABLE=/path/to/chromium node scripts/canvas-v2/reference_browser.mjs
PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s scripts/canvas-v2 -q
```

The executable override is optional if Playwright's pinned browser is
installed. The shell permits a separate dependency installation with
`CV2_MODULE_BASE` pointing to the scratch package with the exact versions.
Observed: Node 24.22.3, PDF.js 5.6.205, Playwright 1.60.0, Linux Chromium
158.0.8127.0, Python pypdf 6.21.4 and independent Poppler 26.05.0.
43 existing Python tests passed.

## Browser outcomes

- The fixture compiler reused Python's actual paint refusal and reverified the
  receipt. The browser received its expected receipt digest and revision
  separately, checked original source bytes, and rendered page 1 using the
  unmodified PDF.js worker. No PDF geometry extraction or V1 fallback.
- Non-isolated and knockout fixtures each opened in two fresh browser contexts.
  Full RGBA output was byte-identical between contexts at both 144 and 288 DPI.
  The harness refused 12 explicit import/edit/export dispatches, made no extra
  source reads for denied actions, and emitted no downloads.
- Six negative attempts (changed receipt, stale revision, wrong source for
  each fixture) showed no visible output. No source bytes were changed.
- Independent Poppler comparison is **not pixel-exact**. Both fixtures had
  the same counts: 33,201 / 120,000 pixels differed at 144 DPI (501 above one
  RGB level), and 132,001 / 480,000 at 288 DPI (1,001 above one level).
  All six fixed interior samples per fixture and scale were within one RGB
  level. The removed black square control changed 400 and 1,600 browser
  pixels per fixture, respectively. The opaque children make these fixtures
  unsuitable for isolating general knockout versus non-knockout semantics.

This supports a browser reference-only design, not certified equivalence
across renderers. It neither identifies the real crop's unmatched stroke
nor proves a Windows app fallback, store/reopen transaction, UI integration,
mixed reference/editable crop, or real PDF.js paint accounting. On the next
eligible Windows run keep the same predeclared crop, reconcile the unmatched
shape without widening tolerance, and use the exact frozen PDF.js dependency
only in verified writable D: scratch. No customer data was used in this run.
