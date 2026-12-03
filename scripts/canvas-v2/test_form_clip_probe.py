"""Assertions authored from the literal fixture, not from extractor output."""
from copy import deepcopy
import hashlib
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from fixture import make_pdf
from form_clip_probe import Unqualified, read_scene, render_projection, xy


def project_anchors(paint):
    result = []
    for op, args in paint["path"]:
        if op not in ("m", "l", "c"):
            continue
        result.extend(xy(paint["matrix"], x, y) for x, y in zip(args[::2], args[1::2]))
    return result


def raster(data, dpi):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp, "input.pdf")
        path.write_bytes(data)
        image = subprocess.run(["pdftoppm", "-r", str(dpi), "-gray", "-singlefile", str(path)],
                               check=True, capture_output=True).stdout
    return image


class FormClipProbeTest(unittest.TestCase):
    def test_source_locator_paint_order_and_exact_geometry(self):
        pdf = make_pdf()
        scene = read_scene(pdf)
        self.assertEqual(scene["source"], hashlib.sha256(pdf).hexdigest())
        self.assertEqual(scene["page"], (3, 0))
        paints = scene["paint"]
        self.assertEqual([(p["stream"], p["ordinal"], p["invocations"]) for p in paints], [
            ((4, 0), 3, ()), ((4, 0), 6, ()), ((4, 0), 11, ()), ((4, 0), 18, ()),
            ((5, 0), 2, (((4, 0), 22, (5, 0)),)),
            ((5, 0), 2, (((4, 0), 26, (5, 0)),)),
        ])
        self.assertEqual(project_anchors(paints[1]), [(30, 40), (45, 95), (75, 95), (90, 40)])
        self.assertEqual(paints[2]["path"][-1], ("h", ()))
        self.assertEqual(project_anchors(paints[3]), [(105, 60), (185, 60)])
        self.assertEqual(paints[3]["clips"], (((130, 50), (160, 50), (160, 70), (130, 70)),))
        self.assertEqual(project_anchors(paints[4]), [(26, 113), (46, 113)])
        self.assertEqual(project_anchors(paints[5]), [(103, 114), (113, 114)])
        self.assertEqual(paints[4]["clips"], (((24, 111), (48, 111), (48, 115), (24, 115)),))
        self.assertEqual(paints[5]["clips"], (((102, 113), (114, 113), (114, 115), (102, 115)),))

    def test_nested_form_identity_transform_and_clips(self):
        pdf = make_pdf(b"q 2 0 0 2 20 105 cm /Stamp Do Q\n", form=b"/Inner Do\n",
                       extra_form=(b"0 0 m 3 0 l S\n", b"/Type /XObject /Subtype /Form "
                                   b"/BBox [-1 -1 4 1] /Matrix [1 0 0 1 2 0] /Resources << >>"))
        paint, = read_scene(pdf)["paint"]
        self.assertEqual(paint["stream"], (6, 0))
        self.assertEqual(paint["ordinal"], 2)
        self.assertEqual(paint["invocations"], (((4, 0), 2, (5, 0)), ((5, 0), 0, (6, 0))))
        self.assertEqual(project_anchors(paint), [(30, 113), (36, 113)])
        self.assertEqual(paint["clips"], (((24,111),(48,111),(48,115),(24,115)),
                                          ((28,111),(38,111),(38,115),(28,115))))

    def test_noncommuting_transform_and_clip_freeze(self):
        pdf = make_pdf(b"q 10 20 20 10 re W* n 0 1 -1 0 40 20 cm 0 10 m 5 10 l S Q\n")
        paint, = read_scene(pdf)["paint"]
        self.assertEqual(project_anchors(paint), [(30, 20), (30, 25)])
        self.assertEqual(paint["clips"], (((10,20),(30,20),(30,30),(10,30)),))

    def test_unsupported_fails_before_result_publication(self):
        cases = (
            (b"20 20 m 21 20 l S BT ET\n", "unsupported operator BT"),
            (b"0 0 m 20 20 l W n\n", "single rectangular clip"),
            (b"/Absent Do\n", "unresolved Form resource"),
            (b"Q\n", "unbalanced graphics-state restore"),
            (b"1 0 0 0 0 0 cm\n", "singular"),
            (b"20 20 m 21 20 l 2 w S\n", "within a path"),
        )
        for data, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(Unqualified, message):
                read_scene(make_pdf(data))
        recursive = make_pdf(b"/Stamp Do\n", form=b"/Inner Do\n", extra_form=(
            b"/Loop Do\n", b"/Type /XObject /Subtype /Form /BBox [0 0 5 5] "
            b"/Resources << /XObject << /Loop 5 0 R >> >>"))
        with self.assertRaisesRegex(Unqualified, "recursive"):
            read_scene(recursive)

    @unittest.skipUnless(shutil.which("pdftoppm"), "independent Poppler renderer unavailable")
    def test_editing_projection_does_not_replay_original_stream(self):
        pdf = make_pdf()
        scene = read_scene(pdf)
        scene["paint"][0]["path"] = (("m", (40, 35)), ("l", (80, 35)))
        modified = render_projection(scene)
        self.assertNotIn(b"/Stamp", modified)
        self.assertEqual(project_anchors(read_scene(pdf)["paint"][0]), [(20,20),(80,20)])
        original = raster(pdf, 288)
        expected = raster(make_pdf(pdf_bytes_with_line_edit()), 288)
        self.assertNotEqual(original, expected)
        self.assertEqual(raster(modified, 288), expected)

    @unittest.skipUnless(shutil.which("pdftoppm"), "independent Poppler renderer unavailable")
    def test_standalone_projection_matches_reference_pixels(self):
        pdf = make_pdf()
        scene = read_scene(pdf)
        projection = render_projection(scene)
        for dpi in (144, 288):
            self.assertEqual(raster(pdf, dpi), raster(projection, dpi))
        no_clip = deepcopy(scene)
        no_clip["paint"][3]["clips"] = ()
        self.assertNotEqual(raster(pdf, 288), raster(render_projection(no_clip), 288))


def pdf_bytes_with_line_edit():
    from fixture import PAGE
    return PAGE.replace(b"20 20 m 80 20 l S", b"40 35 m 80 35 l S", 1)


if __name__ == "__main__":
    unittest.main()
