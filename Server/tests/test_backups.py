"""Tests del sistema de respaldos (sin servidor HTTP)."""

from __future__ import annotations

import json
import shutil
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend.services import backups  # noqa: E402


class BackupTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parent / "_backup_tmp"
        shutil.rmtree(base, ignore_errors=True)
        base.mkdir(parents=True)
        self.base = base
        self.data = base / "data"
        (self.data / "static" / "products").mkdir(parents=True)
        (self.data / "assets").mkdir(parents=True)
        (self.data / "static" / "products" / "p.txt").write_text("producto", encoding="utf-8")
        (self.data / "assets" / "a.txt").write_text("asset", encoding="utf-8")
        conn = sqlite3.connect(self.data / "cybercafe.db")
        conn.execute("create table t (id integer primary key, value text)")
        conn.execute("insert into t(value) values ('hola')")
        conn.commit()
        conn.close()
        self.primary = base / "backups"
        self.secondary = base / "usb"

    def tearDown(self):
        shutil.rmtree(self.base, ignore_errors=True)

    def _run(self, keep=3, mode="copy"):
        return backups._create_backup(
            primary_root=self.primary,
            secondary_root=self.secondary,
            secondary_mode=mode,
            keep=keep,
            include_db=True,
            include_static=True,
            include_assets=True,
            data_root=self.data,
            app_version="test",
        )

    def test_backup_contains_db_and_media_and_verifies_integrity(self):
        result = self._run()
        self.assertTrue(Path(result["primary_path"]).is_dir())
        backup_dir = Path(result["primary_path"])
        self.assertTrue((backup_dir / "cybercafe.db").is_file())
        self.assertTrue((backup_dir / "static" / "products" / "p.txt").is_file())
        self.assertTrue((backup_dir / "assets" / "a.txt").is_file())
        manifest = json.loads((backup_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["db_integrity"], "ok")
        self.assertIn("database", manifest["components"])
        conn = sqlite3.connect(backup_dir / "cybercafe.db")
        self.assertEqual(conn.execute("select value from t").fetchone()[0], "hola")
        conn.close()
        # La copia secundaria también existe y quedó verificada.
        self.assertTrue(Path(result["secondary_path"]).is_dir())
        self.assertTrue((Path(result["secondary_path"]) / "cybercafe.db").is_file())

    def test_move_mode_keeps_secondary_only(self):
        result = self._run(mode="move")
        self.assertFalse(Path(result["primary_path"]).exists())
        self.assertTrue(Path(result["secondary_path"]).is_dir())

    def test_retention_keeps_last_n(self):
        for _ in range(4):
            self._run(keep=2)
        folders = sorted(self.primary.glob("RanchGeek-backup-*"))
        self.assertLessEqual(len(folders), 2)
        secondary = sorted(self.secondary.glob("RanchGeek-backup-*"))
        self.assertLessEqual(len(secondary), 2)

    def test_list_backups(self):
        self._run()
        listed = backups.list_backups({
            "backup_primary_path": str(self.primary),
            "backup_secondary_path": str(self.secondary),
        })
        self.assertEqual(len(listed["primary"]), 1)
        self.assertEqual(len(listed["secondary"]), 1)
        self.assertGreater(listed["primary"][0]["size_bytes"], 0)

    def test_schedule_helpers(self):
        now = datetime(2026, 1, 1, 12, 0)
        settings = {
            "backup_enabled": "true",
            "backup_frequency": "daily",
            "backup_time": "03:00",
            "backup_last_run": "",
            "backup_weekday": "0",
        }
        self.assertTrue(asyncio_run(backups.is_backup_due(settings, now)))
        settings["backup_last_run"] = "2026-01-01T12:01:00"
        self.assertFalse(asyncio_run(backups.is_backup_due(settings, now)))
        settings["backup_frequency"] = "manual"
        self.assertFalse(asyncio_run(backups.is_backup_due(settings, now)))
        settings["backup_frequency"] = "weekly"
        settings["backup_last_run"] = ""
        self.assertTrue(asyncio_run(backups.is_backup_due(settings, now)))
        self.assertIn("T03:00:00", asyncio_run(backups.next_backup_at(settings, now)))


def asyncio_run(coro):
    import asyncio

    return asyncio.run(coro)


if __name__ == "__main__":
    unittest.main(verbosity=2)
