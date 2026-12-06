"""Assemble ToolJet CE from its upstream, content-addressed Linux release layers."""
import concurrent.futures
import gzip
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
import tempfile

from artifacts import CACHE, ROOT, checksum, fetch

LOCK = json.loads((ROOT / "scripts/tooljet-image.lock.json").read_text())
sys.path.insert(0, str(ROOT / "patches"))
from ce_runtime import PATCHES, absolute_page_assets, plugin_registry

OUTPUT = ROOT / "runtime"
FRONT = "frontend/build/"

REQUIRED = {*PATCHES, "server/dist/src/migration-helpers/run-all-migrations.js",
            "plugins/dist/server.js", "plugins/client.js", "server/node_modules/pg/package.json", "server/.version",
            "packages/widget-definitions/package.json", "server/package.json"}


def fetch_layers():
    repo = LOCK["repository"]
    token = None

    def get(layer):
        nonlocal token
        digest = layer["digest"].removeprefix("sha256:")
        cached = CACHE / digest
        if cached.exists() and checksum(cached) == digest:
            return cached
        if token is None:
            url = "https://auth.docker.io/token?service=registry.docker.io&scope=repository:" + repo + ":pull"
            token = json.loads(subprocess.check_output(["curl", "-fsSL", "--retry", "4", url]))["token"]
        url = "https://registry-1.docker.io/v2/" + repo + "/blobs/" + layer["digest"]
        return fetch(url, digest, ["Authorization: Bearer " + token])

    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        return list(pool.map(get, LOCK["layers"]))


def keep(path):
    parts = PurePosixPath(path).parts
    if path.endswith((".map", ".tsbuildinfo")) or "__tests__" in parts or ".cache" in parts:
        return False
    if path.startswith(FRONT) and path.endswith((".js.gz", ".css.gz")):
        return False
    if path.startswith(FRONT + "assets/libs/pyodide-"):
        # RunPy retains the interpreter and standard library. Optional scientific
        # distributions and upstream CPython test data account for most of this tree.
        name = parts[-1]
        if name.endswith(".whl") and not name.startswith(("micropip-", "packaging-", "setuptools-")):
            return False
        if name.endswith((".a", "-tests.tar")) or name.endswith(".zip") and name != "python_stdlib.zip":
            return False
    if path.startswith(("plugins/node_modules/@sap/hana-client/", "plugins/node_modules/ibm_db/")):
        return False
    if "/core-bridge/releases/" in path and "/releases/x86_64-unknown-linux-gnu" not in path:
        return False
    if path.endswith((".pdb", ".dll", ".dylib", ".exe", ".d.ts", ".tsbuildinfo")):
        return False
    if "prebuilds" in parts and re.search(r"/prebuilds/(?:win32|darwin|android|linux-arm)", path):
        return False
    return True


def add_file(archive, info, content):
    info.size = len(content)
    archive.addfile(info, io.BytesIO(content))


def assemble(output):
    found = set()
    files = fetch_layers()
    with output.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", compresslevel=2, mtime=0) as compressed, tarfile.open(fileobj=compressed, mode="w|") as package:
        for layer, file in zip(LOCK["layers"], files):
            source = layer["source"].lstrip("/")
            with tarfile.open(file, mode="r|gz") as archive:
                for info in archive:
                    original = info.name
                    if original != source and not original.startswith(source + "/"):
                        continue
                    name = original.removeprefix("app/")
                    if ".." in PurePosixPath(name).parts or not keep(name):
                        continue
                    data = archive.extractfile(info) if info.isfile() else None
                    info.name = name
                    info.uid = info.gid = info.mtime = 0
                    info.uname = info.gname = ""
                    if info.islnk():
                        info.linkname = info.linkname.removeprefix("app/")
                    if info.issym() and info.linkname.startswith("/"):
                        raise ValueError("Unexpected absolute link: " + name)
                    if name in REQUIRED:
                        found.add(name)
                    if name == "plugins/dist/server.js":
                        add_file(package, info, plugin_registry(data.read().decode()).encode())
                    elif name in PATCHES:
                        content = data.read().decode()
                        for before, after in PATCHES[name]:
                            if content.count(before) != 1:
                                raise ValueError("Unexpected upstream content in " + name)
                            content = content.replace(before, after)
                        if name == FRONT + "index.html":
                            content = absolute_page_assets(content)
                        add_file(package, info, content.encode())
                    elif name == "server/.version":
                        content = data.read()
                        if content.decode().strip() != LOCK["tag"].lstrip("v"):
                            raise ValueError("ToolJet version mismatch")
                        add_file(package, info, content)
                    else:
                        package.addfile(info, data)
        if found != REQUIRED:
            raise ValueError("Missing ToolJet files: " + str(REQUIRED - found))
        for script in ("dopame-window.js", "tooljet-actions.mjs"):
            add_file(package, tarfile.TarInfo(FRONT + script), (ROOT / "web" / script).read_bytes())


if __name__ == "__main__":
    OUTPUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUTPUT) as work:
        archive = Path(work) / "tooljet.tar.gz"
        assemble(archive)
        digest = checksum(archive)
        os.replace(archive, OUTPUT / "tooljet.tar.gz")
        (OUTPUT / "tooljet.sha256").write_text(digest + "\n")
        print("ToolJet CE " + LOCK["tag"] + "  sha256 " + digest, flush=True)
