import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "installer"))
REVISION = "a" * 40


class DesktopInstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.package = self.root / "package"
        self.package.mkdir()
        (self.package / "package.json").write_text(json.dumps({
            "name": "tooljet-for-dopame", "version": "1.0.0", "private": True,
            "acde": {"apiLevel": 1, "apps": [{"id": "tooljet", "label": "ToolJet",
                       "icon": "/app/tooljet/icon.svg", "entry": "/app/tooljet/index.html"}],
                     "assets": {"/app/tooljet/": ["web"]}}
        }))
        (self.package / "web").mkdir()
        (self.package / "web/index.html").write_text("<h1>ToolJet</h1>")
        (self.package / "web/icon.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"/>')
        (self.package / "backend").mkdir()
        (self.package / "backend/server.js").write_text("version one")
        self.bundle = self.root / "ToolJet-Installer.pyz"

    def build(self):
        command = [sys.executable, str(PROJECT / "scripts/build-desktop-installer.py"),
                   str(self.package), str(self.bundle), REVISION]
        result = subprocess.run(command, text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_installs_the_exact_build_and_keeps_data_on_repeat(self):
        self.build()
        from tooljet_installer import install_package
        data = self.root / "user data"
        data_record = data / "acde/apps/tooljet/records.json"
        data_record.parent.mkdir(parents=True)
        data_record.write_text('["stored row"]')
        first = install_package(self.bundle, data)
        second = install_package(self.bundle, data)
        self.assertEqual(first, second)
        target = data / "acde/packages/tooljet-for-dopame"
        self.assertEqual((target / "backend/server.js").read_bytes(),
                         (self.package / "backend/server.js").read_bytes())
        self.assertEqual((target / "package.json").read_bytes(),
                         (self.package / "package.json").read_bytes())
        self.bundle.unlink()
        self.assertEqual((target / "backend/server.js").read_text(), "version one")
        self.assertEqual(data_record.read_text(), '["stored row"]')

    def test_corrupt_payload_leaves_previous_installation_available(self):
        self.build()
        from tooljet_installer import install_package
        data = self.root / "user data"
        install_package(self.bundle, data)
        damaged = self.root / "damaged.pyz"
        with zipfile.ZipFile(self.bundle) as source, zipfile.ZipFile(damaged, "w") as dest:
            for entry in source.infolist():
                content = source.read(entry)
                if entry.filename == "package/backend/server.js":
                    content = b"incorrect payload"
                dest.writestr(entry, content)
        with self.assertRaisesRegex(ValueError, "校验"):
            install_package(damaged, data)
        self.assertEqual((data / "acde/packages/tooljet-for-dopame/backend/server.js").read_text(), "version one")

    def test_replaces_existing_sdk_link_without_changing_its_source(self):
        self.build()
        from tooljet_installer import install_package
        data = self.root / "user data"
        prior = self.root / "old extracted package"
        prior.mkdir()
        (prior / "keep.txt").write_text("previous version")
        target = data / "acde/packages/tooljet-for-dopame"
        target.parent.mkdir(parents=True)
        target.symlink_to(prior, target_is_directory=True)
        install_package(self.bundle, data)
        self.assertEqual((prior / "keep.txt").read_text(), "previous version")
        self.assertEqual((target / "backend/server.js").read_text(), "version one")

    def test_reports_when_the_sdk_leaves_the_previous_version_registered(self):
        self.build()
        from tooljet_installer import install_package
        data = self.root / "user data"
        target = data / "acde/packages/tooljet-for-dopame"
        target.parent.mkdir(parents=True)
        target.symlink_to(self.package, target_is_directory=True)
        with patch("tooljet_installer.subprocess.run", return_value=subprocess.CompletedProcess([], 0)):
            with self.assertRaisesRegex(RuntimeError, "注册"):
                install_package(self.bundle, data)

    def test_confirmation_installs_the_identified_build_using_the_offline_page(self):
        self.build()
        from tooljet_installer import InstallerSession
        from urllib.request import Request, urlopen
        data = self.root / "user data"
        with InstallerSession(self.bundle, data) as session:
            with urlopen(session.url, timeout=4) as response:
                self.assertEqual(response.headers["Referrer-Policy"], "same-origin")
            request = Request(session.url + "install", method="POST", data=b"",
                              headers={"Origin": session.origin})
            with urlopen(request, timeout=40) as response:
                self.assertIn("ToolJet 已安装", response.read().decode())
            self.assertTrue(session.finished.is_set())
        self.assertEqual((data / "acde/packages/tooljet-for-dopame/backend/server.js").read_text(), "version one")

    def test_user_cancellation_does_not_create_a_package(self):
        self.build()
        from tooljet_installer import InstallerSession
        data = self.root / "user data"
        with InstallerSession(self.bundle, data) as session:
            from urllib.request import urlopen
            page = urlopen(session.url, timeout=4).read().decode()
            self.assertIn("安装 ToolJet", page)
            self.assertIn(REVISION[:12], page)
            from urllib.request import Request
            with urlopen(Request(session.url + "cancel", method="POST", data=b""), timeout=4) as response:
                self.assertIn("已取消", response.read().decode())
            self.assertTrue(session.finished.is_set())
            self.assertFalse((data / "acde/packages/tooljet-for-dopame").exists())

if __name__ == "__main__":
    unittest.main()
