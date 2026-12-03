"""Build the three native services for the Dopame Linux x86_64 package."""
import base64
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile

from artifacts import ROOT, fetch

PG_VERSION = "16.16.0-beta.19"
REDIS_VERSION = "7.2.17"
PGRST_VERSION = "12.2.0"
PG_HASH = base64.b64decode("99xFwRl+/dokUUBDjUC42CKUrWU+o9iJlbk4U7/S0RJ3fN3I2g3Dmcj1SBgKllrgvFXPRboqMB+SsApm6/W9EQ==").hex()
REDIS_HASH = "07c679c013fd82513299733bddf91999bbbc830351ec9ea985a533b09a595d76"
PGRST_HASH = "4e28db03e3ce7a623a2d69ec279d099eaff75b75ff252b40742dd34935484a02"
VERSION = f"postgres={PG_VERSION}\nredis={REDIS_VERSION}\npostgrest={PGRST_VERSION}\n"
BINARIES = ["postgres/bin/initdb", "postgres/bin/postgres", "redis/redis-server", "redis/redis-cli", "postgrest"]


def prepare():
    target = ROOT / "runtime/native"
    if (target / "versions").is_file() and (target / "versions").read_text() == VERSION and all(os.access(target / f, os.X_OK) for f in BINARIES):
        return
    if platform.system() != "Linux" or platform.machine() not in ("x86_64", "amd64"):
        raise SystemExit("Prepare native binaries on Linux x86_64.")
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        raise RuntimeError("Native bundle already exists with a different version: " + str(target))
    pg = fetch(f"https://registry.npmjs.org/@embedded-postgres/linux-x64/-/linux-x64-{PG_VERSION}.tgz", PG_HASH, algorithm="sha512")
    redis = fetch(f"https://download.redis.io/releases/redis-{REDIS_VERSION}.tar.gz", REDIS_HASH)
    rest = fetch(f"https://github.com/PostgREST/postgrest/releases/download/v{PGRST_VERSION}/postgrest-v{PGRST_VERSION}-linux-static-x64.tar.xz", PGRST_HASH)
    # Compile on the build host filesystem even when the package output is a shared folder.
    with tempfile.TemporaryDirectory() as temp, tempfile.TemporaryDirectory(dir=target.parent) as staging:
        work = Path(temp)
        bundle = Path(staging) / "native"
        bundle.mkdir()
        subprocess.run(["tar", "-xf", pg, "-C", work], check=True)
        subprocess.run(["node", work / "package/scripts/hydrate-symlinks.js"], check=True)
        shutil.copytree(work / "package/native", bundle / "postgres", symlinks=True)
        shutil.copy2(work / "package/LICENSE.md", bundle / "postgres/embedded-postgres-LICENSE.md")
        shutil.copy2(ROOT / "licenses/PostgreSQL.txt", bundle / "postgres/LICENSE")
        subprocess.run(["tar", "-xf", redis, "-C", work], check=True)
        source = work / ("redis-" + REDIS_VERSION)
        subprocess.run(["make", "-C", "src", "-j4", "MALLOC=libc", "BUILD_TLS=no", "REDIS_CFLAGS=", "REDIS_LDFLAGS=", "redis-server", "redis-cli"], cwd=source, check=True)
        (bundle / "redis").mkdir()
        for name in ["redis-server", "redis-cli"]:
            shutil.copy2(source / "src" / name, bundle / "redis" / name)
            subprocess.run(["strip", bundle / "redis" / name], check=True)
        shutil.copy2(source / "COPYING", bundle / "redis/COPYING")
        subprocess.run(["tar", "-xf", rest, "-C", bundle], check=True)
        (bundle / "versions").write_text(VERSION)
        bundle.rename(target)


if __name__ == "__main__":
    prepare()
