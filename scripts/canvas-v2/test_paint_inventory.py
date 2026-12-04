import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from fixture import encode_objects, make_pdf, stream
from paint_inventory import inventory


class PaintInventoryTest(unittest.TestCase):
    def test_counts_explicit_clip_until_graphics_state_restore(self):
        doc = make_pdf(b"q 0 0 60 60 re W* n 8 8 m 70 8 l S Q 8 9 m 70 9 l S\n")
        sheet, = inventory(doc)["sheets"]
        self.assertEqual(sheet["even_odd_clip_ops"], 1)
        self.assertEqual(sheet["vector_paints"], 2)
        self.assertEqual(sheet["vector_paints_with_explicit_clip"], 1)

    def test_repeated_form_inherits_clip_without_leaking_to_sibling(self):
        doc = make_pdf(b"q 0 0 60 60 re W n /Stamp Do Q /Stamp Do\n")
        sheet, = inventory(doc)["sheets"]
        self.assertEqual(sheet["form_invocations"], 2)
        self.assertEqual(sheet["nonidentity_form_invocations"], 2)
        self.assertEqual(sheet["vector_paints_in_form"], 2)
        self.assertEqual(sheet["vector_paints_with_explicit_clip"], 1)

    def test_inventory_flags_used_resources_without_printing_content(self):
        objects = [
            b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Contents [4 0 R 5 0 R]"
            b" /Group << /S /Transparency >> /Resources <<"
            b" /Font << /LocalOnlyAlpha << /Subtype /TrueType >> /LocalOnlyBeta << /Subtype /Type0 /ToUnicode 6 0 R >> >>"
            b" /ExtGState << /LocalOnlyGS << /CA 0.5 /BM /Multiply /SMask <<>> >> >> >> >>",
            stream(b"q 0 0 60 60 re W n /LocalOnlyGS gs BT /LocalOnlyAlpha 10 Tf (private-text) Tj ET\n"),
            stream(b"BT /LocalOnlyBeta 8 Tf (private-text) Tj ET Q\n"),
            stream(b"% mock cmap dictionary presence only\n"),
        ]
        result = inventory(encode_objects(objects))
        sheet, = result["sheets"]
        for key in ("page_transparency_group", "text_show_font_TrueType", "text_show_font_Type0",
                    "text_show_without_ToUnicode", "soft_mask_activations", "non_normal_blend_activations",
                    "nonopaque_alpha_activations"):
            self.assertEqual(sheet[key], 1)
        self.assertEqual(sheet["text_show_with_explicit_clip"], 2)
        self.assertEqual(sheet["content_streams"], 2)
        self.assertFalse(result["identity_reconciliation_performed"])
        self.assertFalse(result["reference_only_fallback_qualified"])
        encoded = json.dumps(result)
        for private in ("LocalOnly", "private-text"):
            self.assertNotIn(private, encoded)

    def test_cli_pins_bytes_and_refuses_without_partial_output(self):
        tool = Path(__file__).with_name("paint_inventory.py")
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp, "private-fixture.pdf")
            data = make_pdf(b"20 20 m 40 20 l S\n")
            source.write_bytes(data)
            def run(digest):
                return subprocess.run([sys.executable, str(tool), str(source), digest], capture_output=True)
            bad = run("0" * 64)
            self.assertNotEqual(bad.returncode, 0)
            self.assertEqual(bad.stdout, b"")
            self.assertNotIn(b"private-fixture", bad.stderr)
            good = run(hashlib.sha256(data).hexdigest())
            self.assertEqual(good.returncode, 0, good.stderr)
            self.assertTrue(json.loads(good.stdout)["source_unchanged"])
            broken = make_pdf(b"Q\n")
            source.write_bytes(broken)
            invalid = run(hashlib.sha256(broken).hexdigest())
            self.assertNotEqual(invalid.returncode, 0)
            self.assertEqual(invalid.stdout, b"")


if __name__ == "__main__":
    unittest.main()
