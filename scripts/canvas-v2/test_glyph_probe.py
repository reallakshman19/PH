"""Controlled glyph truth independent of the extractor and renderer."""
import hashlib
import shutil
import unittest

from fixture import encode_objects, stream
from form_clip_probe import Unqualified
from glyph_probe import read_scene, render_projection
from test_form_clip_probe import raster

TEXT = (b"BT /F 20 Tf 2 Tc 1 0 0 1 20 45 Tm [<4142> -200 <42> -50 <41>] TJ "
        b"50 Tz 0 1 -1 0 160 20 Tm (AB) Tj ET\n")


def glyph_fixture(content=TEXT, *, widths=b"600 450", glyph_a=b"600 0 d0 0 0 500 700 re f\n"):
    return encode_objects([
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Contents 4 0 R "
        b"/Resources << /Font << /F 5 0 R >> >> >>",
        stream(content),
        b"<< /Type /Font /Subtype /Type3 /FontBBox [0 0 500 700] "
        b"/FontMatrix [.001 0 0 .001 0 0] /CharProcs << /Block 6 0 R /Stem 7 0 R >> "
        b"/Encoding << /Type /Encoding /Differences [65 /Block /Stem] >> "
        b"/FirstChar 65 /LastChar 66 /Widths [" + widths + b"] /Resources << >> >>",
        stream(glyph_a),
        stream(b"450 0 d0 0 100 300 400 re f\n"),
    ])


class GlyphProbeTest(unittest.TestCase):
    def test_exact_codes_names_occurrences_and_positions(self):
        pdf = glyph_fixture()
        scene = read_scene(pdf)
        self.assertEqual((scene["source"], scene["page"]), (hashlib.sha256(pdf).hexdigest(), (3,0)))
        glyphs = scene["glyphs"]
        self.assertEqual([g["code"] for g in glyphs], [65,66,66,65,65,66])
        self.assertEqual([g["glyph"] for g in glyphs], ["/Block","/Stem","/Stem","/Block","/Block","/Stem"])
        self.assertEqual([g["font"] for g in glyphs], [(5,0)]*6)
        self.assertEqual([g["charproc"] for g in glyphs], [(6,0),(7,0),(7,0),(6,0),(6,0),(7,0)])
        self.assertTrue(all(g["stream"] == (4,0) and g["unicode"] is None for g in glyphs))
        self.assertEqual([(g["show"],g["item"],g["index"]) for g in glyphs],
                         [(4,0,0),(4,0,1),(4,2,0),(4,4,0),(7,0,0),(7,0,1)])
        self.assertEqual([g["origin"] for g in glyphs], [(20,45),(34,45),(49,45),(61,45),(160,20),(160,27)])
        self.assertEqual([g["advance"] for g in glyphs], [14,11,11,14,7,5.5])
        self.assertEqual(glyphs[-2]["corners"], ((160,20),(160,25),(146,25),(146,20)))

    @unittest.skipUnless(shutil.which("pdftoppm"), "independent Poppler renderer unavailable")
    def test_projection_and_dropped_kerning_control(self):
        pdf = glyph_fixture()
        scene = read_scene(pdf)
        projected = render_projection(scene)
        self.assertNotIn(b"/Font", projected)
        wrong = render_projection(read_scene(glyph_fixture(TEXT.replace(b" -200 ", b" 0 "))))
        for dpi in (144,288):
            reference = raster(pdf, dpi)
            self.assertEqual(reference, raster(projected, dpi))
            self.assertNotEqual(reference, raster(wrong, dpi))

    def test_refuses_unknown_codes_and_unsupported_paint(self):
        for pdf, reason in (
            (glyph_fixture(TEXT.replace(b"<4142>", b"<4143>")), "unmapped glyph"),
            (glyph_fixture(widths=b"590 450"), "inconsistent width"),
            (glyph_fixture(glyph_a=b"600 0 d0 0 0 m 1 2 l S\n"), "unsupported glyph"),
            (glyph_fixture(TEXT.replace(b"2 Tc", b"2 Tr")), "unsupported text operator Tr"),
            (glyph_fixture(TEXT.replace(b" ET", b"")), "incomplete"),
        ):
            with self.subTest(reason=reason), self.assertRaisesRegex(Unqualified, reason):
                read_scene(pdf)
