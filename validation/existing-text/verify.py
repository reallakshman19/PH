"""Independent checks on the synthetic PDF Hub existing-text fixtures and exported files."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from math import ceil, floor
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET

from PIL import Image, ImageChops, ImageFilter
import pymupdf

MANIFEST_PATH = Path(__file__).with_name("fixtures") / "manifest.json"
MANIFEST = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
TARGET = MANIFEST["target"]
NAMESPACE = {"x": "http://www.w3.org/1999/xhtml"}


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def fixture(entry):
    path = MANIFEST_PATH.parent / entry["file"]
    if digest(path) != entry["sha256"]:
        raise ValueError(f"Fixture checksum mismatch: {path.name}")
    return path


def page_words(path):
    output = subprocess.check_output(["pdftotext", "-bbox", str(path), "-"])
    return [
        [(word.text, tuple(float(word.get(key)) for key in ("xMin", "yMin", "xMax", "yMax")))
         for word in page.findall("x:word", NAMESPACE)]
        for page in ET.fromstring(output).findall(".//x:page", NAMESPACE)
    ]


def compare_words(expected, actual, tolerance):
    if len(expected) != len(actual):
        return ["word-page-count"]
    failures = []
    for index, (before, after) in enumerate(zip(expected, actual)):
        if [text for text, _ in before] != [text for text, _ in after]:
            failures.append(f"page-{index + 1}-text")
            continue
        if any(abs(a - b) > tolerance for (_, lhs), (_, rhs) in zip(before, after)
               for a, b in zip(lhs, rhs)):
            failures.append(f"page-{index + 1}-word-positions")
    return failures


def raster(engine, path, page_index, dpi):
    if engine == "Poppler":
        page_number = str(page_index + 1)
        output = subprocess.check_output([
            "pdftoppm", "-f", page_number, "-l", page_number, "-r", str(dpi),
            "-png", "-singlefile", str(path),
        ])
        return Image.open(BytesIO(output)).convert("RGB")
    with pymupdf.open(path) as pdf:
        image = pdf[page_index].get_pixmap(dpi=dpi, alpha=False)
        return Image.frombytes("RGB", (image.width, image.height), image.samples)


def different_pixels(difference):
    # Combine the three channel masks so a single changed pixel is counted once.
    red, green, blue = difference.split()
    return difference.width * difference.height - ImageChops.lighter(
        ImageChops.lighter(red, green), blue
    ).histogram()[0]


def pixel_rect(bounds, height, dpi):
    left, bottom, right, top = bounds
    scale = dpi / 72
    return floor(left * scale), floor((height - top) * scale), ceil(right * scale), ceil((height - bottom) * scale)


def render_report(case, source, expected, result):
    reports = []
    with pymupdf.open(source) as pdf:
        page_heights = [page.mediabox.height for page in pdf]
    for engine in ("Poppler", "MuPDF"):
        for dpi in MANIFEST["resolutionsDpi"]:
            for index, height in enumerate(page_heights):
                original = raster(engine, source, index, dpi)
                reference = raster(engine, expected, index, dpi)
                actual = raster(engine, result, index, dpi)
                reference_delta = ImageChops.difference(original, reference)
                actual_delta = ImageChops.difference(original, actual)
                # Determine the one-pixel allowance from the frozen reference, before considering the result.
                mask = ImageChops.lighter(
                    ImageChops.lighter(*reference_delta.split()[:2]), reference_delta.split()[2]
                ).point(lambda channel: 255 if channel else 0).filter(ImageFilter.MaxFilter(3))
                outside_mask = ImageChops.composite(Image.new("RGB", original.size), actual_delta, mask)
                rects = case["protectedRectsPt"] if index == TARGET["pageIndex"] else []
                protected = sum(different_pixels(actual_delta.crop(pixel_rect(rect, height, dpi))) for rect in rects)
                reports.append({
                    "renderer": engine, "dpi": dpi, "page": index + 1,
                    "outsideMask": different_pixels(outside_mask),
                    "protectedPixels": protected,
                    "differentFromReference": different_pixels(ImageChops.difference(reference, actual)),
                })
    return reports


def font_signature(pdf, page):
    return [(font[1:6], sha256(pdf.extract_font(font[0])[3]).hexdigest())
            for font in page.get_fonts()]


def compare_program(source_path, result_path, expected_text, *, move=False):
    failures = []
    with pymupdf.open(source_path) as source, pymupdf.open(result_path) as result:
        if result.is_repaired or len(source) != len(result):
            return ["pdf-structure"]
        for index, (before, after) in enumerate(zip(source, result)):
            if (before.mediabox != after.mediabox or before.cropbox != after.cropbox
                    or before.rotation != after.rotation or font_signature(source, before) != font_signature(result, after)
                    or before.get_links() != after.get_links()
                    or len(list(before.annots())) != len(list(after.annots()))):
                failures.append(f"page-{index + 1}-resources")
            source_streams = [source.xref_stream(ref) for ref in before.get_contents()]
            result_streams = [result.xref_stream(ref) for ref in after.get_contents()]
            if index == TARGET["pageIndex"] and move and len(source_streams) == len(result_streams):
                stream = TARGET["streamIndex"]
                source_streams[stream] = source_streams[stream].replace(b"60 600 Tm", b"72 600 Tm", 1)
                # Permit the exact equivalent writer form: a second Tm only
                # for the targeted source show. Do not normalize other bytes.
                result_streams[stream] = re.sub(
                    rb"60 600 Tm (/F2\+0 11 Tf 13\.2 TL )\s*1 0 0 1 72 600 Tm\s*"
                    rb"(\(TAG\.\) Tj)\s*(?:1 0 0 1 60 600 Tm\s*)?(T\*)",
                    rb"72 600 Tm \1\2 \3",
                    result_streams[stream],
                )
            elif index == TARGET["pageIndex"] and expected_text != TARGET["sourceText"]:
                stream = TARGET["streamIndex"]
                literal = f'({TARGET["sourceText"]}) Tj'.encode()
                hex_run = f'<{expected_text.encode().hex()}> Tj'.encode()
                expected_literal = f'({expected_text}) Tj'.encode()
                if source_streams[stream].count(literal) != 1 or len(result_streams) != len(source_streams):
                    failures.append(f"page-{index + 1}-source-operator")
                else:
                    source_streams[stream] = source_streams[stream].replace(literal, hex_run, 1)
                    result_streams[stream] = re.sub(
                        rb"<[0-9a-fA-F]+> Tj",
                        lambda match: match.group(0).lower().replace(b" tj", b" Tj"),
                        result_streams[stream],
                    ).replace(expected_literal, hex_run, 1)
            if source_streams != result_streams:
                failures.append(f"page-{index + 1}-decoded-streams")
    return failures


def condition(condition_holds, description):
    if not condition_holds:
        raise ValueError(description)


def verify(case, result):
    source = fixture(case["input"])
    reference = fixture(case["reference"])
    expected_words = page_words(reference)
    actual_words = page_words(result)
    passed_text = TARGET["replacementText"] if case["outcome"] == "accept" else TARGET["sourceText"]
    condition(len(expected_words) == TARGET["pageCount"], "Unexpected reference page count")
    condition(sum(text == passed_text for text, _ in expected_words[TARGET["pageIndex"]]) == 1,
              "Unexpected reference target")
    failures = compare_words(expected_words, actual_words, MANIFEST["positionTolerancePt"])
    failures.extend(compare_program(source, result, passed_text))
    renders = render_report(case, source, reference, result)
    for check, label in (("outsideMask", "unrelated-pixels"), ("protectedPixels", "protected-pixels"),
                         ("differentFromReference", "reference-pixels")):
        if any(report[check] for report in renders):
            failures.append(label)
    return {"case": case["id"], "sha256": digest(result), "issues": failures, "renders": renders}


def inject_fault(original, destination, *, find=None, replace=None, append=b""):
    with pymupdf.open(original) as pdf:
        stream = pdf[TARGET["pageIndex"]].get_contents()[TARGET["streamIndex"]]
        data = pdf.xref_stream(stream)
        if find is not None:
            condition(data.count(find) == 1, "Fault target must be unique")
            data = data.replace(find, replace, 1)
        pdf.update_stream(stream, data + append)
        pdf.save(destination)


def preflight():
    conditions = []
    for case in MANIFEST["cases"]:
        source = fixture(case["input"])
        reference = fixture(case["reference"])
        with pymupdf.open(source) as document:
            chunks = document[TARGET["pageIndex"]].get_contents()
            condition(len(chunks) == TARGET["streamCount"], "Unexpected content-stream topology")
            condition(b"re W* n" in b"".join(document.xref_stream(ref) for ref in chunks),
                      "The even-odd clip is missing")
        report = verify(case, reference)
        condition(not report["issues"], f"Reference failed: {report}")
        if "counterfactual" in case:
            differences = render_report(case, source, source, fixture(case["counterfactual"]))
            condition(all(report["protectedPixels"] > 0 for report in differences
                          if report["page"] == TARGET["pageIndex"] + 1), "Obstruction was not observable")
        conditions.append(report)
    return conditions


def fault_controls():
    case = MANIFEST["cases"][0]
    reference = fixture(case["reference"])
    injected = [
        ("neighbor moved 0.25 pt", "page-2-word-positions", {
            "find": b"60 620 Tm", "replace": b"60.25 620 Tm",
        }),
        ("white patch over a protected mark", "protected-pixels", {
            "append": b"\nq 1 1 1 rg 145 598 10 13 re f Q\n",
        }),
        ("hidden copy of the original target", "page-2-text", {
            "append": b"\nBT /F2+0 11 Tf 1 0 0 1 60 600 Tm 3 Tr (TAG.) Tj ET\n",
        }),
        ("one-pixel loss of drawing ink at 288 dpi", "protected-pixels", {
            "append": b"\nq .95 .97 1 rg 120 596 .25 .25 re f Q\n",
        }),
    ]
    reports = []
    with TemporaryDirectory() as directory:
        for name, expected_issue, patch in injected:
            altered = Path(directory) / "fault.pdf"
            inject_fault(reference, altered, **patch)
            result = verify(case, altered)
            condition(expected_issue in result["issues"], f"Missed fault {name}: {result}")
            reports.append({"fault": name, "detected": expected_issue, "allIssues": result["issues"]})
    return reports


def verify_row_operation(case, result, operation):
    source = fixture(case["input"])
    with TemporaryDirectory() as directory:
        reference = Path(directory) / "independent-row-reference.pdf"
        # Independent counterfactual derived only from the pinned fixture,
        # never from the candidate implementation or resulting PDF.
        if operation == "edit":
            inject_fault(source, reference, find=b"(TAG.) Tj", replace=b"(TAG) Tj")
        elif operation == "move":
            inject_fault(source, reference, find=b"60 600 Tm", replace=b"72 600 Tm")
        else:
            reference = source
        failures = compare_words(page_words(reference), page_words(result), MANIFEST["positionTolerancePt"])
        failures.extend(compare_program(source, result, "TAG" if operation == "edit" else TARGET["sourceText"],
                                        move=operation == "move"))
        renders = render_report(case, source, reference, result)
        for check, label in (("outsideMask", "unrelated-pixels"), ("protectedPixels", "protected-pixels"),
                             ("differentFromReference", "reference-pixels")):
            if any(report[check] for report in renders):
                failures.append(label)
        return {"case": case["id"], "operation": operation, "sha256": digest(result),
                "issues": failures, "renders": renders}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", choices=[case["id"] for case in MANIFEST["cases"]])
    parser.add_argument("--actual", type=Path)
    parser.add_argument("--operation", choices=("edit", "move", "blocked-move"))
    args = parser.parse_args()
    if bool(args.case) != bool(args.actual):
        parser.error("--case and --actual must be supplied together")
    if args.operation and args.case != "TXT-01":
        parser.error("--operation requires the known clear TXT-01 fixture")
    if args.case:
        case = next(case for case in MANIFEST["cases"] if case["id"] == args.case)
        result = (verify_row_operation(case, args.actual, args.operation) if args.operation
                  else verify(case, args.actual))
        print(json.dumps(result, indent=2))
        return int(bool(result["issues"]))
    print(json.dumps({"fixtures": preflight(), "faultControls": fault_controls()}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
