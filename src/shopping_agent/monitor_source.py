"""Provenance and integrity checks for the collection source shipped by SecondPick."""

import hashlib
import json
from pathlib import Path
import re

SUPPORTED_REVISION = "f85d140b6b45029d9a0925feb96dad733b41396d"
BUNDLED_SOURCE = Path(__file__).with_name("_goofish_runtime")
SOURCE_MANIFEST = "secondpick-source.json"


def bundled_hashes():
    manifest = json.loads((BUNDLED_SOURCE / SOURCE_MANIFEST).read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or manifest.get("revision") != SUPPORTED_REVISION:
        raise ValueError("Unsupported bundled engine manifest")
    files = manifest.get("files")
    if not isinstance(files, dict) or not {"LICENSE", "src/scraper.py"} <= files.keys():
        raise ValueError("Incomplete bundled engine manifest")
    for name, digest in files.items():
        if name != "LICENSE" and not re.fullmatch(r"src/(?:[a-zA-Z0-9_]+/)*[a-zA-Z0-9_]+\.py", name):
            raise ValueError("Unexpected path in bundled engine manifest")
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("Invalid digest in bundled engine manifest")
    return files


def validate_bundled_source(root):
    hashes = bundled_hashes()
    expected = set(hashes) | {SOURCE_MANIFEST}
    directories = [root]
    found = set()
    while directories:
        for path in directories.pop().iterdir():
            if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
                raise ValueError("Unexpected link in bundled engine")
            if path.is_dir():
                directories.append(path)
                continue
            relative = path.relative_to(root).as_posix()
            if relative not in expected or not path.is_file():
                raise ValueError("Unexpected file in bundled engine")
            found.add(relative)
    if found != expected:
        raise ValueError("Incomplete bundled engine")
    if (root / SOURCE_MANIFEST).read_text(encoding="utf-8") != (BUNDLED_SOURCE / SOURCE_MANIFEST).read_text(encoding="utf-8"):
        raise ValueError("Unexpected bundled engine manifest")
    for relative, digest in hashes.items():
        # Git may normalize line endings on Windows. Python treats both forms alike.
        data = (root / relative).read_bytes().replace(b"\r\n", b"\n")
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("Modified bundled engine file")
