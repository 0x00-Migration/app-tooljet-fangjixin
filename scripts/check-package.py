"""Check the distributable itself, after acdev has copied backend.files."""
import json
from html.parser import HTMLParser
from pathlib import Path
import sys
import tarfile

from artifacts import BRIDGE_ASSETS, ROOT, checksum


class AssetLinks(HTMLParser):
    def handle_starttag(self, tag, attrs):
        key = {"script": "src", "link": "href"}.get(tag)
        url = dict(attrs).get(key)
        if url and not url.startswith(("/", "data:", "https://", "http://")):
            raise ValueError("Deep ToolJet routes cannot resolve relative asset " + url)


def verify(package):
    config = json.loads((package / "package.json").read_text())
    app = next(app for app in config["acde"]["apps"] if app["id"] == "tooljet")
    if not app.get("multiple") or app["backend"]["port"] != 3000 or app["backend"].get("lifetime") != "app":
        raise ValueError("Invalid ToolJet backend or window configuration")
    for name in ("tooljet", "native"):
        directory = package / "backend/runtime"
        archive = directory / (name + ".tar.gz")
        expected = (directory / (name + ".sha256")).read_text().strip()
        if checksum(archive) != expected:
            raise ValueError(name + " archive digest mismatch")
    for path in ("backend/server.js", "backend/LICENSE", *("web/" + name for name in BRIDGE_ASSETS)):
        if not (package / path).stat().st_size:
            raise ValueError("Empty package file: " + path)
    binaries = {"postgres/bin/postgres", "postgres/bin/initdb", "redis/redis-server", "postgrest"}
    with tarfile.open(package / "backend/runtime/native.tar.gz", "r|gz") as native:
        for item in native:
            if item.isfile() and item.mode & 0o111:
                binaries.discard(item.name.removeprefix("./"))
    if binaries:
        raise ValueError("Missing executable in native archive: " + ", ".join(sorted(binaries)))
    missing = {"HTML", "webpack", "logo fallback", *BRIDGE_ASSETS}
    with tarfile.open(package / "backend/runtime/tooljet.tar.gz", "r|gz") as release:
        for item in release:
            name = item.name.removeprefix("frontend/build/")
            if name in BRIDGE_ASSETS:
                if release.extractfile(item).read() != (package / "web" / name).read_bytes():
                    raise ValueError("ToolJet serves a different bridge file: " + name)
                missing.discard(name)
            if item.name == "frontend/build/index.html":
                AssetLinks().feed(release.extractfile(item).read().decode())
                missing.discard("HTML")
            if item.name.startswith("frontend/build/runtime.") and item.name.endswith(".js"):
                if b'__webpack_require__.p="/"' not in release.extractfile(item).read():
                    raise ValueError("Deep ToolJet routes cannot resolve asynchronous editor chunks")
                missing.discard("webpack")
            if item.name == "frontend/build/assets/images/logo-fallback.svg" and item.isfile() and item.size:
                missing.discard("logo fallback")
            if not missing:
                break
    if missing:
        raise ValueError("Missing frontend resources: " + ", ".join(sorted(missing)))
    print("Verified ToolJet, its three native services and the window bridge in", package)


if __name__ == "__main__":
    verify(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / ".acde")
