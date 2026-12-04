from dataclasses import replace
import shutil
import unittest

from stroke_clip_probe import CLIP, OpenStroke, Unqualified, classify, paint_bounds, run_witness


class StrokeClipProbeTest(unittest.TestCase):
    def test_square_cap_bounds_include_tangent_and_normal(self):
        stroke = OpenStroke(((30, 25), (78.5, 25)), 6, cap="square")
        for v, expected in zip(paint_bounds(stroke), (27, 22, 81.5, 28)):
            self.assertAlmostEqual(v, expected)
        self.assertEqual(classify(stroke, CLIP), "retain_clip")
        self.assertEqual(classify(replace(stroke, cap="butt"), CLIP), "contained")

    def test_nonuniform_transform_applied_to_stroke_not_only_centerline(self):
        stroke = OpenStroke(((19, 15), (19, 30)), 6, matrix=(2, 0, .75, 1, 0, 0))
        for v, expected in zip(paint_bounds(stroke), (43.25, 15, 66.5, 30)):
            self.assertAlmostEqual(v, expected)
        self.assertEqual(classify(stroke, (20, 10, 64, 40)), "retain_clip")

    def test_edge_touch_and_small_clearance_are_withheld(self):
        for x in (79, 79.75, 80):
            self.assertEqual(classify(OpenStroke(((30, 25), (x, 25)), 2), CLIP), "retain_clip")

    def test_unknown_or_degenerate_cases_are_refused(self):
        stroke = OpenStroke(((30, 25), (70, 25)), 6)
        for bad in (replace(stroke, dashed=True), replace(stroke, width=0),
                    replace(stroke, points=((30, 25), (30, 25))),
                    replace(stroke, matrix=(1, 0, 0, 0, 0, 0)),
                    replace(stroke, cap="unknown"), replace(stroke, miter_limit=float("nan"))):
            with self.subTest(stroke=bad), self.assertRaises(Unqualified):
                classify(bad, CLIP)
        with self.assertRaises(Unqualified):
            classify(stroke, (20, 30, 80, 15))

    @unittest.skipUnless(shutil.which("pdftoppm"), "Independent Poppler renderer unavailable")
    def test_qualified_controls_and_distinct_unsafe_raster_controls(self):
        receipts = run_witness()["cases"]
        positive = [r for r in receipts if r["outcome"] == "contained"]
        changed = [r for r in receipts if all(r["clip_removal_changed_raster"].values())]
        self.assertEqual(len(receipts), 10)
        self.assertEqual(len(positive), 4)
        self.assertEqual(len(changed), 5)
        self.assertTrue(all(r["outcome"] == "retain_clip" for r in changed))


if __name__ == "__main__":
    unittest.main()
