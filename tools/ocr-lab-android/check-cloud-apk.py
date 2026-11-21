"""Check the standalone cloud APK for accidental offline assets/credentials."""
import re
import sys
from pathlib import Path
from zipfile import ZipFile


def check(path: Path) -> None:
    if not path.is_file() or path.stat().st_size > 25 * 1024 * 1024:
        raise ValueError("Cloud APK missing or unexpectedly larger than 25 MiB")
    with ZipFile(path) as archive:
        for item in archive.infolist():
            name = item.filename
            lowered = name.lower()
            if (lowered.endswith((".mnn", ".weight", ".onnx", ".tflite"))
                    or "libmnn" in lowered or "liblabel_vision" in lowered
                    or lowered.startswith(("assets/qwen", "assets/ppocr", "assets/mlkit"))):
                raise ValueError("Offline runtime/model asset remains in APK")
            if item.file_size > 25 * 1024 * 1024:
                raise ValueError("Unexpectedly large APK entry")
            if name.endswith((".dex", ".json", ".properties")) or name.startswith("assets/"):
                contents = archive.read(name)
                if re.search(rb"sk-(?:ws-)?[A-Za-z0-9._-]{30,}", contents):
                    raise ValueError("Possible embedded API credential in APK")
                if name.endswith(".dex") and any(token in contents for token in (
                    b"Lcom/chipmunks/ocrlab/VisionEngine;",
                    b"Lcom/chipmunks/ocrlab/OcrEngine;",
                    b"Lcom/chipmunks/ocrlab/OcrResult;",
                )):
                    raise ValueError("Retired engine class remains in APK")
    print("Cloud APK: size, retired model/runtime assets and credential checks passed")


if __name__ == "__main__":
    try:
        check(Path(sys.argv[1]))
    except (ValueError, OSError, IndexError):
        print("Cloud APK validation failed; check offline assets and credential handling", file=sys.stderr)
        raise SystemExit(1)
