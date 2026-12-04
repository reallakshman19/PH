"""Shared literal source fixture for the controlled transparency witnesses."""
from fixture import encode_objects, stream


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
