"""Isolated Canvas V2 feasibility witness. Not a production receipt or persistence format."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

from form_clip_probe import Unqualified
from transparency_probe import read_scene

RECEIPT_LIMIT = 2048
SOURCE_LIMIT = 256_000
PROFILE = "synthetic-reference-replay"
REASONS = {
    "non-isolated group needs backdrop; reference only": "backdrop-dependent",
    "knockout group requires reference-only handling": "knockout-group",
}
FIELDS = {"profile", "source_sha256", "revision", "page", "mode", "reason"}


def digest(data):
    return sha256(data).hexdigest()


def read_bounded(path, limit):
    with Path(path).open("rb") as handle:
        data = handle.read(limit + 1)
    if not 0 < len(data) <= limit:
        raise Unqualified("Input size outside fixture profile")
    return data


def unique_object(pairs):
    fields = {}
    for key, value in pairs:
        if key in fields:
            raise Unqualified("Duplicate receipt field")
        fields[key] = value
    return fields


def issue_reference(source, revision):
    """Only defined unsupported effects may enter this bounded reference witness."""
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", revision) or not 0 < len(source) <= SOURCE_LIMIT:
        raise Unqualified("Source or revision outside fixture profile")
    try:
        read_scene(source)
    except Unqualified as err:
        reason = REASONS.get(str(err))
        if reason is None:
            raise
    else:
        raise Unqualified("Fixture paint did not need the reference-only route")
    # No cache pixels, source filename, editable paths, or export payload.
    return (json.dumps({"profile": PROFILE, "source_sha256": digest(source), "revision": revision,
                        "page": 1, "mode": "reference-only", "reason": reason},
                       sort_keys=True, separators=(",", ":")) + "\n").encode("ascii")


def verify_reference(receipt, expected_receipt_sha, source, revision):
    # The expected receipt digest and current revision are provided separately by
    # the fixture's caller, not recovered from the receipt being checked.
    if not 0 < len(receipt) <= RECEIPT_LIMIT or digest(receipt) != expected_receipt_sha:
        raise Unqualified("Receipt identity mismatch")
    record = json.loads(receipt, object_pairs_hook=unique_object)
    if (not isinstance(record, dict) or set(record) != FIELDS or
            record["profile"] != PROFILE or record["mode"] != "reference-only" or
            type(record["page"]) is not int or record["page"] != 1 or record["reason"] not in REASONS.values()):
        raise Unqualified("Receipt outside reference-only profile")
    if record["revision"] != revision or not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", revision):
        raise Unqualified("Stale revision")
    if not 0 < len(source) <= SOURCE_LIMIT or digest(source) != record["source_sha256"]:
        raise Unqualified("Source identity mismatch")
    # The digest check alone is not a paint admission decision. Reissue using
    # the bounded extractor to reject a handoff of an unrelated or altered class.
    if issue_reference(source, revision) != receipt:
        raise Unqualified("Receipt does not match the admitted fixture and reason")
    return record


def render_reference(source, dpi):
    if dpi not in (144, 288):
        raise Unqualified("DPI outside fixture profile")
    rendered = subprocess.run(
        ["pdftoppm", "-f", "1", "-l", "1", "-r", str(dpi), "-singlefile", "-"],
        input=source, capture_output=True, check=True, timeout=20,
    ).stdout
    w, h = 200*dpi//72, 150*dpi//72
    header = f"P6\n{w} {h}\n255\n".encode("ascii")
    if not rendered.startswith(header) or len(rendered) != len(header) + 3*w*h:
        raise Unqualified("Incomplete reference raster")
    return rendered


def replay(receipt, expected_receipt_sha, source, revision, action):
    record = verify_reference(receipt, expected_receipt_sha, source, revision)
    if action != "render-reference":
        raise Unqualified("Reference-only does not grant an editable CAD action")
    return {"mode": record["mode"], "reason": record["reason"], "editable_entities": 0,
            "reference_pixel_digests": {dpi: digest(render_reference(source, dpi)) for dpi in (144, 288)}}


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("source")
    cli.add_argument("receipt")
    cli.add_argument("expected_receipt_sha")
    cli.add_argument("revision")
    cli.add_argument("action", choices=("render-reference", "import-cad", "edit-cad", "export-cad"))
    args = cli.parse_args()
    try:
        source = read_bounded(args.source, SOURCE_LIMIT)
        receipt = read_bounded(args.receipt, RECEIPT_LIMIT)
        result = replay(receipt, args.expected_receipt_sha, source, args.revision, args.action)
        if source != read_bounded(args.source, SOURCE_LIMIT):
            raise Unqualified("Input changed during reference rendering")
    except (Unqualified, ValueError, OSError, subprocess.SubprocessError):
        cli.exit(1, "Reference replay refused. No editable output was written.\n")
    print(json.dumps({**result, "source_unchanged": True}, sort_keys=True))


if __name__ == "__main__":
    main()
