"""Prepare pinned public recognizer for the opt-in Check number preview."""
import argparse
import hashlib
import importlib.metadata
import json
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

import yaml

REVISION = "267c36e24c331595590fe7bd72bde2436fd286f2"
BASE = f"https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec/resolve/{REVISION}/"
SOURCES = {
    "inference.json": "fd1b6ec722ea841a72d3ba43e527df1d1066d5d7808e0503ee3eec7265188753",
    "inference.pdiparams": "3ec8a97ed6cefe8568d3e2ee90bb193299b566a7661aa4fd52d224b96b59f66b",
    "inference.yml": "27e91d0582f40168aa218303c76e184bc78fa7a5d105aad0cfbad8458b441067",
}
OUTPUT = "a3a00067ddacc6e785d3282f0c858ddd284591d2d79bc5aa6cd514e8f6e491bc"
CONVERT_VERSIONS = {"paddle2onnx": "2.1.0", "paddlepaddle": "3.2.2", "onnx": "1.17.0"}


def checked(data, expected):
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("Recognizer bytes did not match the pinned SHA-256")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--source-dir", type=Path, help="Use previously downloaded public model inputs without network")
    args = parser.parse_args()
    for name, version in CONVERT_VERSIONS.items():
        if importlib.metadata.version(name) != version:
            raise ValueError(f"Expected {name}=={version}")
    dest = args.output.resolve()
    vocab_path = Path(__file__).resolve().parent.parent / "src/core/ocr/numeric/numericVocabulary.json"
    with tempfile.TemporaryDirectory() as temporary:
        directory = Path(temporary)
        for name, digest in SOURCES.items():
            if args.source_dir is not None:
                data = (args.source_dir / name).read_bytes()
            else:
                with urllib.request.urlopen(BASE + name, timeout=45) as response:
                    data = response.read(10_000_001)
            (directory / name).write_bytes(checked(data, digest))
        config = yaml.safe_load((directory / "inference.yml").read_text(encoding="utf-8"))
        if config["PostProcess"]["character_dict"] != json.loads(vocab_path.read_text(encoding="utf-8")):
            raise ValueError("Recognizer vocabulary does not match pinned inputs")
        model = directory / "model.onnx"
        subprocess.run([
            sys.executable, "-c", "from paddle2onnx.command import main; main()",
            "--model_dir", str(directory), "--model_filename", "inference.json",
            "--params_filename", "inference.pdiparams", "--save_file", str(model),
            "--opset_version", "14", "--optimize_tool", "None",
        ], check=True)
        content = checked(model.read_bytes(), OUTPUT)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(content)
    print(f"Verified numeric preview model ({len(content)} bytes, SHA-256 {OUTPUT})")


if __name__ == "__main__":
    main()
