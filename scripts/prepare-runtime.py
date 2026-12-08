"""Prepare build inputs for "bun install && acdev check && acdev build" on Linux."""
import hashlib
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile

from artifacts import BRIDGE_ASSETS, ROOT, checksum

RUNTIME = ROOT / "runtime"


def run(script):
    subprocess.run([sys.executable, ROOT / "scripts" / script], check=True)


def tooljet():
    source = hashlib.sha256()
    for path in ["scripts/prepare-tooljet.py", "scripts/tooljet-image.lock.json", "patches/ce_runtime.py",
                 *("web/" + name for name in BRIDGE_ASSETS)]:
        source.update((ROOT / path).read_bytes())
    fingerprint = source.hexdigest()
    stamp = RUNTIME / ".source"
    digest_file = RUNTIME / "tooljet.sha256"
    archive = RUNTIME / "tooljet.tar.gz"
    if stamp.exists() and stamp.read_text() == fingerprint and digest_file.exists() and archive.exists() and checksum(archive) == digest_file.read_text().strip():
        return
    run("prepare-tooljet.py")
    stamp.write_text(fingerprint)


def native():
    run("prepare-native.py")
    digest_file = RUNTIME / "native.sha256"
    archive = RUNTIME / "native.tar.gz"
    marker = RUNTIME / ".native-source"
    fingerprint = checksum(ROOT / "scripts/prepare-native.py")
    if marker.is_file() and marker.read_text() == fingerprint and archive.is_file() and digest_file.is_file() and checksum(archive) == digest_file.read_text().strip():
        return
    with tempfile.TemporaryDirectory(dir=RUNTIME) as stage:
        out = Path(stage) / "native.tar.gz"
        # The outer Actions zip can flatten file modes. Restore native executables and
        # relative PostgreSQL library symlinks from this inner tar on first launch.
        subprocess.run(["tar", "-czf", out, "-C", RUNTIME / "native", "."], check=True)
        digest = checksum(out)
        os.replace(out, archive)
        digest_file.write_text(digest + "\n")
        marker.write_text(fingerprint)


if __name__ == "__main__":
    if platform.system() == "Linux" and platform.machine() in ("x86_64", "amd64"):
        native()
        tooljet()
    elif "--install" not in sys.argv:
        raise SystemExit("Prepare the distribution on Linux x86_64.")
