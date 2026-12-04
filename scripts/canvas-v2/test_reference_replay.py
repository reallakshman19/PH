import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from form_clip_probe import Unqualified
from reference_replay import digest, issue_reference, replay, verify_reference
from transparency_fixture import fixture

REVISION = "source-revision-1"


class ReferenceReplayTest(unittest.TestCase):
    def setUp(self):
        self.source = fixture(isolated=b"false")
        self.receipt = issue_reference(self.source, REVISION)
        self.pin = digest(self.receipt)

    def test_only_known_unsupported_effects_admit_reference(self):
        for source in (fixture(), fixture(extra_gs=b"/SMask << /S /Luminosity >>")):
            with self.assertRaises(Unqualified):
                issue_reference(source, REVISION)
        record = verify_reference(self.receipt, self.pin, self.source, REVISION)
        self.assertEqual(record["reason"], "backdrop-dependent")
        other = issue_reference(fixture(knockout=b"true"), REVISION)
        self.assertEqual(json.loads(other)["reason"], "knockout-group")

    def test_stale_source_or_revision_never_reaches_renderer(self):
        with patch("reference_replay.render_reference") as renderer:
            with self.assertRaisesRegex(Unqualified, "Source identity mismatch"):
                replay(self.receipt, self.pin, self.source + b"\n", REVISION, "render-reference")
            with self.assertRaisesRegex(Unqualified, "Stale revision"):
                replay(self.receipt, self.pin, self.source, "source-revision-2", "render-reference")
            renderer.assert_not_called()

    def test_modified_receipts_cannot_promote_or_smuggle_geometry(self):
        record = json.loads(self.receipt)
        for modified in ({**record, "mode": "editable"}, {**record, "geometry": [{"kind": "path"}]}):
            attempt = json.dumps(modified).encode()
            with self.assertRaisesRegex(Unqualified, "Receipt identity mismatch"):
                verify_reference(attempt, self.pin, self.source, REVISION)
            with self.assertRaisesRegex(Unqualified, "Receipt outside reference-only profile"):
                verify_reference(attempt, digest(attempt), self.source, REVISION)
        duplicate = self.receipt.replace(b'{', b'{"mode":"editable",', 1)
        with self.assertRaisesRegex(Unqualified, "Duplicate receipt field"):
            verify_reference(duplicate, digest(duplicate), self.source, REVISION)

    def test_no_cad_dispatch_even_with_a_valid_reference_receipt(self):
        with patch("reference_replay.render_reference") as renderer:
            for action in ("import-cad", "edit-cad", "export-cad"):
                with self.subTest(action=action), self.assertRaisesRegex(Unqualified, "editable CAD action"):
                    replay(self.receipt, self.pin, self.source, REVISION, action)
            renderer.assert_not_called()

    @unittest.skipUnless(shutil.which("pdftoppm"), "independent Poppler renderer unavailable")
    def test_reopen_in_fresh_process_preserves_original_full_page_reference(self):
        tool = Path(__file__).with_name("reference_replay.py")
        for data in (self.source, fixture(knockout=b"true")):
            record = issue_reference(data, REVISION)
            with tempfile.TemporaryDirectory() as tmp:
                source = Path(tmp, "fixture.pdf")
                source.write_bytes(data)
                receipt = Path(tmp, "receipt.json")
                receipt.write_bytes(record)
                argv = (sys.executable, str(tool), str(source), str(receipt), digest(record), REVISION)
                expected = {
                    str(dpi): digest(subprocess.run(
                        ["pdftoppm", "-r", str(dpi), "-singlefile", str(source)],
                        capture_output=True, check=True, timeout=20,
                    ).stdout) for dpi in (144, 288)
                }
                first = subprocess.run([*argv, "render-reference"], check=True, capture_output=True)
                second = subprocess.run([*argv, "render-reference"], check=True, capture_output=True)
                self.assertEqual(first.stdout, second.stdout)
                result = json.loads(second.stdout)
                self.assertEqual(result["reference_pixel_digests"], expected)
                self.assertEqual(result["editable_entities"], 0)
                self.assertTrue(result["source_unchanged"])
                for action in ("import-cad", "edit-cad", "export-cad"):
                    denied = subprocess.run([*argv, action], capture_output=True)
                    self.assertEqual(denied.returncode, 1)
                    self.assertEqual(denied.stdout, b"")
                self.assertEqual({p.name for p in Path(tmp).iterdir()}, {"fixture.pdf", "receipt.json"})
                self.assertEqual(source.read_bytes(), data)
                self.assertEqual(receipt.read_bytes(), record)


if __name__ == "__main__":
    unittest.main()
