"""Verified build-time downloads. The installed application never contacts registries."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BRIDGE_ASSETS = ("dopame-window.js", "tooljet-actions.mjs", "editor-bindings.mjs")
CACHE = Path(os.getenv("TOOLJET_DOWNLOAD_CACHE", ROOT / ".build/cache")).resolve()


def checksum(path, algorithm="sha256"):
    digest = hashlib.new(algorithm)
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(url, digest, headers=(), algorithm="sha256"):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / digest
    if path.exists() and checksum(path, algorithm) == digest:
        return path
    with tempfile.NamedTemporaryFile(dir=CACHE, delete=False) as file:
        partial = Path(file.name)
    try:
        args = ["curl", "--fail", "--location", "--silent", "--show-error", "--retry", "4",
                "--retry-all-errors", "--connect-timeout", "20", "--max-time", "600"]
        for header in headers:
            args.extend(["-H", header])
        subprocess.run([*args, "-o", partial, url], check=True)
        if checksum(partial, algorithm) != digest:
            raise ValueError("Checksum mismatch for " + url)
        partial.replace(path)
    finally:
        partial.unlink(missing_ok=True)
    return path
