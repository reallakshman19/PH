from importlib.util import spec_from_file_location, module_from_spec
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import tarfile
import unittest

spec = spec_from_file_location('release_assets', Path(__file__).with_name('retain-pages-release-assets.py'))
release = module_from_spec(spec)
spec.loader.exec_module(release)
A = 'assets/Cad3DWorkspace-AAAAAAAA.js'
B = 'assets/Cad3DWorkspace-BBBBBBBB.js'
C = 'assets/vendor-CCCCCCCC.js'


def put(archive, path, data):
    member = tarfile.TarInfo('./' + path)
    member.size = len(data)
    archive.addfile(member, BytesIO(data))


class ReleaseAssetsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dest = Path(self.tmp.name) / 'next'
        (self.dest / 'assets').mkdir(parents=True)
        (self.dest / B).write_bytes(b'new')
        (self.dest / 'index.html').write_text('new index')
        self.old = Path(self.tmp.name) / 'old.tar'

    def archive(self, entries):
        with tarfile.open(self.old, 'w') as archive:
            for path, data in entries:
                put(archive, path, data)

    def test_keeps_previous_lazy_bundle_and_its_hashed_dependencies_without_replacing_current_files(self):
        self.archive([(A, b'old lazy'), (B, b'new'), (C, b'old vendor'),
                      ('index.html', b'old index'), ('assets/manifest.js', b'not hashed'),
                      ('assets/../outside-XXXXXXXX.js', b'outside')])
        self.assertEqual(release.retain(self.dest, self.old), 2)
        self.assertEqual((self.dest / A).read_bytes(), b'old lazy')
        self.assertEqual((self.dest / C).read_bytes(), b'old vendor')
        self.assertEqual((self.dest / B).read_bytes(), b'new')
        self.assertEqual((self.dest / 'index.html').read_text(), 'new index')
        self.assertFalse((self.dest / 'outside-XXXXXXXX.js').exists())
        self.assertFalse((self.dest / 'assets/manifest.js').exists())
        self.assertEqual(json.loads((self.dest / release.MANIFEST).read_text())['assets'], [B])

    def test_does_not_carry_forward_two_releases_ago(self):
        self.archive([(A, b'last current'), (C, b'previously retained'), (release.MANIFEST,
                      json.dumps({'schemaVersion': 1, 'assets': [A]}).encode())])
        self.assertEqual(release.retain(self.dest, self.old), 1)
        self.assertFalse((self.dest / C).exists())

    def test_reads_legacy_manifest_without_republishing_its_name_or_older_assets(self):
        self.archive([(A, b'last current'), (C, b'previously retained'), (release.LEGACY_MANIFEST,
                      json.dumps({'schemaVersion': 1, 'assets': [A]}).encode())])
        self.assertEqual(release.retain(self.dest, self.old), 1)
        self.assertTrue((self.dest / A).exists())
        self.assertFalse((self.dest / C).exists())
        self.assertFalse((self.dest / release.LEGACY_MANIFEST).exists())

    def test_rejects_collision_and_missing_manifest_asset(self):
        for entries in [
            [(B, b'different bytes under same hash name')],
            [(release.MANIFEST, json.dumps({'schemaVersion': 1, 'assets': [C]}).encode())],
        ]:
            with self.subTest(entries=entries):
                self.archive(entries)
                with self.assertRaises(ValueError):
                    release.retain(self.dest, self.old)
                self.assertEqual((self.dest / B).read_bytes(), b'new')

    def test_first_deployment_has_no_prior_to_retain(self):
        self.assertEqual(release.retain(self.dest), 0)
        self.assertEqual(json.loads((self.dest / release.MANIFEST).read_text())['assets'], [B])


if __name__ == '__main__':
    unittest.main()
