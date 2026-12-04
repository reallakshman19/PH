"""Independent raster and numeric checks for the controlled group witness."""
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from fixture import encode_objects, stream
from form_clip_probe import Unqualified
from transparency_probe import read_scene, render_projection

PAGE = (b"0 1 0 rg 0 0 200 150 re f q /Half gs /Layer Do Q "
        b"0 0 0 rg 10 15 10 10 re f\n")


def fixture(*, isolated=b"true", knockout=b"false", extra_gs=b"", page=PAGE, group_extra=b""):
    return encode_objects([
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Contents 4 0 R "
        b"/Resources << /ExtGState << /Half 5 0 R >> /XObject << /Layer 6 0 R >> >> >>",
        stream(page),
        b"<< /Type /ExtGState /ca .5 " + extra_gs + b" >>",
        stream(b"1 0 0 rg 30 30 90 60 re f 0 0 1 rg 70 50 100 60 re f\n" + group_extra,
               b"/Type /XObject /Subtype /Form /Resources << >> /BBox [20 20 150 120] "
               b"/Group << /S /Transparency /CS /DeviceRGB /I " + isolated
               + b" /K " + knockout + b" >>"),
    ])


def raster(data, dpi):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp, "input.pdf")
        path.write_bytes(data)
        output = subprocess.run(["pdftoppm", "-r", str(dpi), "-singlefile", str(path)],
                                check=True, capture_output=True).stdout
    magic, dims, maximum, pixels = output.split(b"\n", 3)
    width, height = map(int, dims.split())
    assert magic == b"P6" and maximum == b"255" and len(pixels) == width*height*3
    return width, height, pixels


def sample(image, x, y, dpi):
    width, height, pixels = image
    i = 3 * ((height-1-int(y*dpi/72))*width + int(x*dpi/72))
    return tuple(pixels[i:i+3])


class TransparencyProbeTest(unittest.TestCase):
    def test_opacity_scope_order_and_source_identity(self):
        scene = read_scene(fixture())
        back, group, front = scene["paints"]
        self.assertEqual(scene["page"], (3,0))
        self.assertEqual([p["kind"] for p in scene["paints"]], ["rect","group","rect"])
        self.assertEqual([p["alpha"] for p in scene["paints"]], [1,.5,1])
        self.assertEqual((group["stream"], group["ordinal"], group["form"]), ((4,0),5,(6,0)))
        self.assertEqual(group["bbox"], (20,20,150,120))
        self.assertEqual(group["space"], "DeviceRGB")
        self.assertTrue(group["isolated"])
        self.assertFalse(group["knockout"])
        self.assertEqual([(p["stream"],p["ordinal"],p["alpha"]) for p in group["children"]],
                         [((6,0),2,1),((6,0),5,1)])
        self.assertEqual((back["color"], front["color"]), ((0,1,0),(0,0,0)))

    @unittest.skipUnless(shutil.which("pdftoppm"), "independent Poppler renderer unavailable")
    def test_distinguishes_group_alpha_from_individual_alpha(self):
        source = fixture()
        scene = read_scene(source)
        back, group, front = scene["paints"]
        red, blue = group["children"]
        # The wrong projection still clips the blue rectangle to x=150.
        # Only the scope of opacity differs from the source.
        flattened = {"paints":[back, dict(red, alpha=.5),
                               dict(blue, alpha=.5, rect=(70,50,80,60)), front]}
        projected = render_projection(scene)
        self.assertNotIn(b"/Layer", projected)
        for dpi in (144,288):
            reference = raster(source, dpi)
            self.assertEqual(reference, raster(projected, dpi))
            false_projection = raster(render_projection(flattened), dpi)
            self.assertNotEqual(reference, false_projection)
            top_blue = sample(reference, 135, 65, dpi)
            self.assertEqual(sample(reference, 95, 65, dpi), top_blue)
            self.assertLess(top_blue[1], 130)
            self.assertGreater(top_blue[2], 125)
            self.assertEqual(top_blue[0], 0)
            self.assertNotEqual(sample(false_projection, 95, 65, dpi), top_blue)
            self.assertEqual(sample(reference, 160, 65, dpi), (0,255,0))
            self.assertEqual(sample(false_projection, 160, 65, dpi), (0,255,0))
            self.assertEqual(sample(reference, 15, 20, dpi), (0,0,0))

    def test_refuses_effects_outside_profile(self):
        for data, reason in (
            (fixture(isolated=b"false"), "needs backdrop"),
            (fixture(knockout=b"true"), "knockout group"),
            (fixture(extra_gs=b"/SMask << /S /Luminosity >>"), "soft mask"),
            (fixture(extra_gs=b"/BM /Multiply"), "unsupported blend"),
            (fixture(group_extra=b"/Nested Do\n"), "unsupported paint operator Do"),
        ):
            with self.subTest(reason=reason), self.assertRaisesRegex(Unqualified, reason):
                read_scene(data)
