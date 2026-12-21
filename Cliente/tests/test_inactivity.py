from __future__ import annotations

import json
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from host.inactivity import InactivityWatcher  # noqa: E402


class DummyUpstream:
    def __init__(self, session):
        self.session = session
        self.paused: list[int] = []
        self.alerts: list[dict] = []

    async def json(self, _method, _path):
        return [self.session] if self.session else []

    async def request(self, _method, path, json_body=None):
        if path.endswith("/pause"):
            self.paused.append(int(path.split("/")[-2]))
            if self.session:
                self.session["status"] = "paused"
        elif path.endswith("/inactivity"):
            self.alerts.append(json_body or {})
        return {}


class DummyRuntime:
    def __init__(self, *, session=None, inactivity=None):
        self.settings = SimpleNamespace(demo=False, dev=False, station_id=1)
        self.station = {"id": 1}
        self.session = session
        self.upstream = DummyUpstream(session)
        self._payload = {
            "inactivity": inactivity
            or {
                "lock_enabled": True,
                "lock_minutes": 10,
                "poweroff_enabled": True,
                "poweroff_minutes": 5,
                "alert_enabled": True,
            }
        }

    async def get_client_config_raw(self):
        return {"client_runtime_options_json": json.dumps(self._payload)}, "test"

    def get_journal(self):
        return None


class InactivityWatcherTests(unittest.IsolatedAsyncioTestCase):
    async def test_active_resumed_session_is_never_powered_off(self):
        session = {"id": 7, "status": "active", "station_id": 1, "client_name": "Cliente"}
        runtime = DummyRuntime(
            session=session,
            inactivity={
                "lock_enabled": False,
                "lock_minutes": 10,
                "poweroff_enabled": True,
                "poweroff_minutes": 5,
                "alert_enabled": True,
            },
        )
        watcher = InactivityWatcher(runtime)
        watcher._locked = True
        watcher._locked_at = time.monotonic() - 600
        watcher._schedule_shutdown = MagicMock()

        with patch("host.inactivity.seconds_since_input", return_value=120.0):
            await watcher._tick()

        watcher._schedule_shutdown.assert_not_called()
        self.assertFalse(watcher._locked)
        self.assertEqual(watcher._locked_at, 0.0)
        self.assertEqual(runtime.upstream.paused, [])

    async def test_active_idle_session_locks_and_alerts(self):
        session = {"id": 8, "status": "active", "station_id": 1, "client_name": "Cliente"}
        runtime = DummyRuntime(session=session)
        watcher = InactivityWatcher(runtime)

        with patch("host.inactivity.seconds_since_input", return_value=700.0):
            await watcher._tick()

        self.assertTrue(watcher._locked)
        self.assertGreater(watcher._locked_at, 0.0)
        self.assertEqual(runtime.upstream.paused, [8])
        self.assertEqual(len(runtime.upstream.alerts), 1)

    async def test_disabling_poweroff_cancels_pending_countdown(self):
        runtime = DummyRuntime(
            session=None,
            inactivity={
                "lock_enabled": False,
                "lock_minutes": 10,
                "poweroff_enabled": False,
                "poweroff_minutes": 5,
                "alert_enabled": True,
            },
        )
        watcher = InactivityWatcher(runtime)
        watcher._locked_at = time.monotonic() - 600
        watcher._schedule_shutdown = MagicMock()

        with patch("host.inactivity.seconds_since_input", return_value=120.0):
            await watcher._tick()

        watcher._schedule_shutdown.assert_not_called()
        self.assertEqual(watcher._locked_at, 0.0)

    async def test_inactive_pc_powers_off_after_configured_minutes(self):
        runtime = DummyRuntime(
            session=None,
            inactivity={
                "lock_enabled": False,
                "lock_minutes": 10,
                "poweroff_enabled": True,
                "poweroff_minutes": 5,
                "alert_enabled": True,
            },
        )
        watcher = InactivityWatcher(runtime)
        watcher._locked_at = time.monotonic() - 301
        watcher._schedule_shutdown = MagicMock()

        with patch("host.inactivity.seconds_since_input", return_value=120.0):
            await watcher._tick()

        watcher._schedule_shutdown.assert_called_once()


if __name__ == "__main__":
    unittest.main()
