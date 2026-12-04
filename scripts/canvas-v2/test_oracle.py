import copy
import unittest
from fixture import TRUTH
from oracle import compare

class OracleTest(unittest.TestCase):
    def test_positive(self):
        self.assertFalse(any(compare(TRUTH, copy.deepcopy(TRUTH)).values()))

    def test_dropped_line(self):
        self.assertEqual(compare(TRUTH, TRUTH[1:])["missing"], ["page-content:0"])

    def test_same_count_duplicate_displaces_second_form(self):
        actual = TRUTH[:-1] + [TRUTH[-2]]
        result = compare(TRUTH, actual)
        self.assertEqual(result["missing"], [TRUTH[-1]["key"]])
        self.assertEqual(result["duplicated"], [TRUTH[-2]["key"]])

    def test_equal_count_wrong_form_coordinate(self):
        actual = copy.deepcopy(TRUTH)
        actual[-1]["values"] = actual[-2]["values"]
        self.assertEqual(compare(TRUTH, actual)["substituted"], [actual[-1]["key"]])

    def test_replaced_curve_missing_closure_and_dropped_clip(self):
        actual = copy.deepcopy(TRUTH)
        actual[1]["kind"] = "line"
        actual[2]["kind"] = "open-path"
        actual[3]["kind"] = "line"
        self.assertEqual(compare(TRUTH, actual)["substituted"],
                         [r["key"] for r in actual[1:4]])

    def test_non_finite_geometry_rejected(self):
        actual = copy.deepcopy(TRUTH)
        actual[0]["values"][0] = float("nan")
        self.assertEqual(compare(TRUTH, actual)["substituted"], [actual[0]["key"]])

if __name__ == "__main__":
    unittest.main()
