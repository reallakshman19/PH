import unittest

from fixture import make_pdf
from form_clip_probe import Unqualified, read_scene
from occurrence_ledger import CONTENTS, compare, directed_line, source_rows


def row(key, end, *, clip=False, start=0):
    return {"id": key, "paint": "stroke", "requires_clip": clip,
            "path": directed_line(start, 10, end, 10)}


class OccurrenceLedgerTest(unittest.TestCase):
    def test_independent_truth_and_form_invocations(self):
        source = source_rows(read_scene(make_pdf(CONTENTS)))
        self.assertEqual(len({r["id"] for r in source}), 7)
        self.assertEqual(source[2]["path"], source[3]["path"])
        self.assertNotEqual(source[5]["id"], source[6]["id"])
        self.assertEqual(sum(r["requires_clip"] for r in source), 3)

    def test_equal_count_does_not_hide_replacement(self):
        r = compare([row("a", 2), row("b", 3)], [row("A", 2), row("C", 4)])
        self.assertEqual(r["source_count"], r["preview_count"])
        self.assertEqual(r["states"], {"geometry_only": 1, "unmatched": 1})
        self.assertEqual(r["unmatched_preview"], ["C"])

    def test_coincident_geometry_is_ambiguous_not_assigned_by_order(self):
        r = compare([row("a", 2), row("b", 2)], [row("A", 2), row("B", 2)])
        self.assertEqual(r["states"], {"ambiguous": 2})
        self.assertEqual([x["group"] for x in r["rows"]], [1, 1])
        self.assertEqual(r["ambiguous_groups"], [
            {"group": 1, "sources": ["a", "b"], "candidates": ["A", "B"]},
        ])
        r = compare([row("a", 2)], [row("A", 2), row("B", 2)])
        self.assertEqual(r["states"], {"ambiguous": 1})
        r = compare([row("a", 2), row("b", 2)], [row("A", 2)])
        self.assertEqual(r["states"], {"ambiguous": 2})

    def test_dense_coincident_geometry_is_recorded_once(self):
        r = compare([row(f"s{i}", 2) for i in range(2505)],
                    [row(f"p{i}", 2) for i in range(2505)])
        self.assertEqual(r["states"], {"ambiguous": 2505})
        self.assertEqual(len(r["ambiguous_groups"]), 1)
        self.assertEqual(len(r["ambiguous_groups"][0]["candidates"]), 2505)
        self.assertTrue(all("candidate" not in entry for entry in r["rows"]))

    def test_clip_and_reordered_paint_do_not_qualify(self):
        r = compare([row("a", 2, clip=True), row("b", 3)], [row("B", 3), row("A", 2)])
        self.assertEqual(r["states"], {"clip_unverified": 1, "geometry_only": 1})
        self.assertFalse(r["unique_candidate_subset_order_matches"])
        self.assertFalse(r["editable_paint_qualified"])

    def test_sub_point_stroke_and_direction_are_not_rounded(self):
        r = compare([row("a", 0.375)], [row("A", 0.25), row("B", 0, start=0.375)])
        self.assertEqual(r["states"], {"unmatched": 1})
        self.assertEqual(r["unmatched_preview"], ["A", "B"])

    def test_invalid_identifiers_coordinates_or_effects_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "Duplicate occurrence identifier"):
            compare([row("a", 2), row("a", 3)], [])
        with self.assertRaisesRegex(ValueError, "Invalid or unsupported path command"):
            compare([row("a", float("nan"))], [])
        with self.assertRaisesRegex(Unqualified, "unsupported operator gs"):
            read_scene(make_pdf(CONTENTS + b"/Unverified gs\n"))


if __name__ == "__main__":
    unittest.main()
