"""Check the distributable itself, after acdev has copied backend.files."""
import json
from pathlib import Path
import sys
import tarfile

from artifacts import ROOT, checksum


def verify(package):
    config = json.loads((package / "package.json").read_text())
    app = next(app for app in config["acde"]["apps"] if app["id"] == "tooljet")
    if not app.get("multiple") or app["backend"]["port"] != 3000:
        raise ValueError("Invalid ToolJet backend or window configuration")
    for name in ("tooljet", "native"):
        directory = package / "backend/runtime"
        archive = directory / (name + ".tar.gz")
        expected = (directory / (name + ".sha256")).read_text().strip()
        if checksum(archive) != expected:
            raise ValueError(name + " archive digest mismatch")
    for path in ("backend/server.js", "web/dopame-window.js", "backend/LICENSE"):
        if not (package / path).stat().st_size:
            raise ValueError("Empty package file: " + path)
    binaries = {"postgres/bin/postgres", "postgres/bin/initdb", "redis/redis-server", "postgrest"}
    with tarfile.open(package / "backend/runtime/native.tar.gz", "r|gz") as native:
        for item in native:
            if item.isfile() and item.mode & 0o111:
                binaries.discard(item.name.removeprefix("./"))
    if binaries:
        raise ValueError("Missing executable in native archive: " + ", ".join(sorted(binaries)))
    print("Verified ToolJet, its three native services and the window bridge in", package)


if __name__ == "__main__":
    verify(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / ".acde")
