"""
Local (non-server) settings — stored in a JSON file next to the project root.
Used for preferences that don't need to be synced to the backend (e.g. UI theme).
"""

import json
import os
from pathlib import Path

_ROOT = Path(os.environ.get("RANCHGEEK_HOME") or Path(__file__).resolve().parents[1]).expanduser()
_FILE = _ROOT / "local_settings.json"


def _read() -> dict:
    try:
        if _FILE.exists():
            return json.loads(_FILE.read_text(encoding="utf-8"))
    except Exception:
        pass
    return {}


def _write(data: dict) -> None:
    try:
        _FILE.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def get(key: str, default=None):
    return _read().get(key, default)


def set(key: str, value) -> None:
    data = _read()
    data[key] = value
    _write(data)


def get_ui_theme() -> str:
    return _read().get("ui_theme", "dark")


def set_ui_theme(name: str) -> None:
    data = _read()
    data["ui_theme"] = name
    _write(data)
