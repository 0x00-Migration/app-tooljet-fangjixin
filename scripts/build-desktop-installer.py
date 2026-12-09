"""Bundle an acdev build and its offline, current-user graphical installer."""
import hashlib
import json
from pathlib import Path
import re
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def build(package, output, revision):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Expected the full Git commit SHA")
    manifest = json.loads((package / "package.json").read_text())
    if manifest["name"] != "tooljet-for-dopame" or [app["id"] for app in manifest["acde"]["apps"]] != ["tooljet"]:
        raise ValueError("Expected an acdev build of ToolJet")
    files = {}
    with zipfile.ZipFile(output, "w") as archive:
        # ZIP_STORED keeps the two already-compressed CE and native runtimes seekable.
        for path in sorted(package.rglob("*")):
            if path.is_symlink():
                raise ValueError(f"Unexpected link in package: {path}")
            if not path.is_file():
                continue
            name = path.relative_to(package).as_posix()
            digest = hashlib.sha256()
            info = zipfile.ZipInfo("package/" + name)
            info.external_attr = 0o100644 << 16
            with path.open("rb") as source, archive.open(info, "w") as target:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(block)
                    target.write(block)
            files[name] = digest.hexdigest()
        for name in ("__main__.py", "tooljet_installer.py"):
            archive.writestr(zipfile.ZipInfo(name), (ROOT / "installer" / name).read_bytes())
        identity = {"revision": revision, "files": files}
        archive.writestr(zipfile.ZipInfo("build.json"), json.dumps(identity, sort_keys=True))


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
