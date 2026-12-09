"""Install the bundled ToolJet build for the current Dopame user."""
import fcntl
import hashlib
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import webbrowser
from zipfile import BadZipFile, ZipFile


def metadata(archive):
    identity = json.loads(archive.read("build.json"))
    if not re.fullmatch(r"[0-9a-f]{40}", identity["revision"]):
        raise ValueError("应用提交版本校验失败")
    files = identity["files"]
    members = [name[8:] for name in archive.namelist() if name.startswith("package/")]
    if sorted(members) != sorted(files) or "package.json" not in files:
        raise ValueError("应用文件清单校验失败")
    for name, digest in files.items():
        path = PurePosixPath(name)
        if (not name or path.is_absolute() or name != path.as_posix() or ".." in path.parts
                or "\\" in name or not re.fullmatch(r"[0-9a-f]{64}", digest)):
            raise ValueError("应用文件清单校验失败")
    manifest = json.loads(archive.read("package/package.json"))
    if manifest["name"] != "tooljet-for-dopame" or [app["id"] for app in manifest["acde"]["apps"]] != ["tooljet"]:
        raise ValueError("ToolJet 应用标识校验失败")
    return identity


def digest_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def install_package(bundle, data):
    """Verify all bytes before asking the platform to register this release."""
    releases = data / "tooljet-installer/releases"
    releases.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (releases / ".install.lock").open("a") as lock, ZipFile(bundle) as archive:
        fcntl.flock(lock, fcntl.LOCK_EX)
        identity = metadata(archive)
        release = releases / identity["revision"]
        with tempfile.TemporaryDirectory(dir=releases, prefix=".install-") as staging:
            package = Path(staging) / "package"
            package.mkdir()
            for name, expected in identity["files"].items():
                dest = package / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                digest = hashlib.sha256()
                with archive.open("package/" + name) as source, dest.open("xb") as target:
                    for block in iter(lambda: source.read(1024 * 1024), b""):
                        digest.update(block)
                        target.write(block)
                if digest.hexdigest() != expected:
                    raise ValueError("应用文件校验失败 " + name)
            if release.exists():
                if any(not (release / name).is_file() or digest_file(release / name) != digest
                       for name, digest in identity["files"].items()):
                    # Preserve the old source while replacing a locally changed copy.
                    release = releases / (identity["revision"] + "-" + secrets.token_hex(6))
            if not release.exists():
                package.rename(release)
        env = {**os.environ, "XDG_DATA_HOME": str(data)}
        result = subprocess.run(["acdev", "install", str(release)], env=env,
                                capture_output=True, text=True, timeout=180)
        if result.returncode:
            raise RuntimeError((result.stderr or result.stdout).strip() or "acdev 安装失败")
        registered = data / "acde/packages/tooljet-for-dopame"
        if not registered.is_dir() or not registered.samefile(release):
            raise RuntimeError("acdev 返回后，当前用户注册的应用没有指向这次安装的 ToolJet 版本")
        return registered


STYLE = """body{font:17px/1.6 system-ui,sans-serif;background:#f6f7f9;color:#202630;margin:0}
main{max-width:38rem;margin:12vh auto;padding:2rem;background:white;border:1px solid #d9dfe5;border-radius:12px}
h1{font-size:1.7rem;line-height:1.2}code{overflow-wrap:anywhere}form{display:inline}
button{font:inherit;padding:.45rem 1.15rem;margin:.7rem .5rem 0 0;border:1px solid #929daa;border-radius:.4rem;cursor:pointer}
.primary{color:white;background:#2647a3;border-color:#2647a3}"""


class InstallerSession:
    def __init__(self, bundle, data):
        self.bundle = bundle
        self.data = data
        with ZipFile(bundle) as archive:
            self.revision = metadata(archive)["revision"]
        self.finished = threading.Event()
        self.install_lock = threading.Lock()
        self.path = "/" + secrets.token_urlsafe(32) + "/"
        session = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def valid_request(self):
                return self.headers.get("Host") == session.host

            def page(self, title, content, status=200):
                html = ('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
                        '<meta name="viewport" content="width=device-width,initial-scale=1">'
                        '<title>' + escape(title) + '</title><style>' + STYLE + '</style>'
                        '<main><h1>' + escape(title) + '</h1>' + content + '</main></html>').encode()
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Referrer-Policy", "same-origin")
                self.send_header("Content-Security-Policy",
                                 "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
                self.end_headers()
                self.wfile.write(html)

            def do_GET(self):
                if not self.valid_request() or self.path != session.path:
                    return self.send_error(404)
                self.page("安装 ToolJet", "<p>为当前 Dopame 用户安装 ToolJet CE。已有的工作区、记录和设置会保留。</p>"
                          "<p>提交版本 <code>" + session.revision + "</code></p>"
                          '<form action="install" method="post"><button class="primary">安装 ToolJet</button></form>'
                          '<form action="cancel" method="post"><button>取消</button></form>')

            def do_POST(self):
                if not self.valid_request() or self.headers.get("Origin") not in (None, session.origin):
                    return self.send_error(403)
                if self.path == session.path + "cancel":
                    self.page("已取消", "<p>可以关闭此页。</p>")
                    session.finished.set()
                    return
                if self.path != session.path + "install":
                    return self.send_error(404)
                if not session.install_lock.acquire(blocking=False):
                    return self.page("正在安装 ToolJet", "<p>请回到先前的安装页等待结果。</p>", 409)
                try:
                    install_package(session.bundle, session.data)
                    self.page("ToolJet 已安装", "<p>打开 Dopame 桌面的「应用」，选择「ToolJet」。"
                              "如果首次启动出现 Failed to fetch，请从桌面菜单退出登录，然后重新登录并打开 ToolJet。</p>"
                              "<p>安装文件可以从「下载」中移除。</p>")
                    session.finished.set()
                except (BadZipFile, KeyError, OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
                    self.page("安装未完成", "<p>" + escape(str(error)) + '</p><a href="./">返回安装页</a>', 400)
                finally:
                    session.install_lock.release()

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.host = "127.0.0.1:" + str(self.server.server_port)
        self.origin = "http://" + self.host
        self.url = self.origin + self.path

    def __enter__(self):
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *args):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


def main():
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    with InstallerSession(Path(sys.argv[0]).resolve(), data) as session:
        if not webbrowser.open(session.url):
            raise SystemExit("当前桌面无法打开浏览器")
        session.finished.wait(timeout=30 * 60)
