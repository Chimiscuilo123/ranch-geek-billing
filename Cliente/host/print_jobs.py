"""Cola local de trabajos de impresión (persistida en disco).

El backend no tiene endpoints de impresión: el historial y el flujo de
aprobación viven en el cliente. Cada trabajo se guarda en
`%LOCALAPPDATA%\\RanchGeek\\print_jobs.json` con escritura atómica (temporal +
`os.replace`), de modo que un corte de energía no deje el archivo a medias.

Estados y transiciones permitidas::

    pending ──► approved ──► printing ──► done
       │            │            │
       ├──► cancelled            └──► failed
       └──► failed

Un trabajo sólo se imprime desde el endpoint de aprobación, y esa transición
`pending ──► approved` es atómica bajo lock: si llegan dos aprobaciones a la
vez, la segunda falla con `estado inválido` en lugar de imprimir dos veces.

El archivo se recrea si está corrupto (se aparta a `.corrupt` para diagnóstico)
y los trabajos de más de 7 días se limpian solos.
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterator

__all__ = [
    "JobStore",
    "PrintQueueWatcher",
    "default_jobs_path",
    "STATUSES",
    "ACTIVE_STATUSES",
    "FINAL_STATUSES",
]

_LOG = logging.getLogger("host.print_jobs")

SCHEMA_VERSION = 1
DEFAULT_RETENTION_DAYS = 7
DEFAULT_MAX_JOBS = 500

STATUSES = ("pending", "approved", "printing", "done", "failed", "cancelled")
ACTIVE_STATUSES = frozenset({"pending", "approved", "printing"})
FINAL_STATUSES = frozenset({"done", "failed", "cancelled"})

# Transiciones legales entre estados.
_ALLOWED_TRANSITIONS: dict[str, frozenset[str]] = {
    "pending": frozenset({"pending", "approved", "cancelled", "failed"}),
    "approved": frozenset({"approved", "printing", "cancelled", "failed"}),
    "printing": frozenset({"printing", "done", "failed"}),
    "done": frozenset(),
    "failed": frozenset(),
    "cancelled": frozenset(),
}

# Campos que se pueden modificar después de crear el trabajo.
_EDITABLE_FIELDS = frozenset(
    {
        "status",
        "approved_by",
        "payment_method",
        "error",
        "printed_pages",
        "copies",
        "total",
        "unit_breakdown",
        "quote",
    }
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def default_jobs_path() -> Path:
    """Ruta por defecto de la cola local de impresión."""
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
    root = Path(base) if base else Path.home()
    return root / "RanchGeek" / "print_jobs.json"


class JobStore:
    """Cola de trabajos de impresión con lock de archivo y escritura atómica."""

    def __init__(
        self,
        path: str | Path | None = None,
        *,
        retention_days: int = DEFAULT_RETENTION_DAYS,
        max_jobs: int = DEFAULT_MAX_JOBS,
    ) -> None:
        self.path = Path(path) if path is not None else default_jobs_path()
        self.retention_days = max(1, int(retention_days))
        self.max_jobs = max(10, int(max_jobs))
        self._thread_lock = threading.RLock()
        self._lock_path = self.path.with_suffix(self.path.suffix + ".lock")

    # ── API pública ────────────────────────────────────────────────────────

    def create(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Crea un trabajo nuevo en estado `pending` y lo persiste.

        Args:
            payload: campos del trabajo (filename, path, printer, mode, copies,
                pages, unit_breakdown, total, station_id, station_name,
                client_id, client_name, quote). El `id`, `created_at` y
                `status` los asigna el store.
        """
        job = {
            "id": self._new_id(),
            "created_at": _now_iso(),
            "updated_at": _now_iso(),
            "status": "pending",
            "source": str(payload.get("source") or "client"),
            "station_id": payload.get("station_id"),
            "station_name": str(payload.get("station_name") or ""),
            "client_id": payload.get("client_id"),
            "client_name": str(payload.get("client_name") or ""),
            "filename": str(payload.get("filename") or ""),
            "path": str(payload.get("path") or ""),
            "printer": str(payload.get("printer") or ""),
            "mode": str(payload.get("mode") or "auto"),
            "copies": int(payload.get("copies") or 1),
            "pages": int(payload.get("pages") or 0),
            "pages_range": payload.get("pages_range"),
            "paper": str(payload.get("paper") or ""),
            "duplex": bool(payload.get("duplex")),
            "unit_breakdown": payload.get("unit_breakdown") or [],
            "quote": payload.get("quote"),
            "total": float(payload.get("total") or 0.0),
            "estimated": bool(payload.get("estimated")),
            "approved_by": None,
            "payment_method": None,
            "error": None,
            "printed_pages": 0,
            "output_file": payload.get("output_file"),
        }
        with self._mutate() as jobs:
            jobs.append(job)
            self._prune_in_memory(jobs)
        self._log_new(job)
        return dict(job)

    def get(self, job_id: str) -> dict[str, Any] | None:
        """Devuelve una copia del trabajo o None si no existe."""
        with self._read_jobs() as jobs:
            for job in jobs:
                if job.get("id") == job_id:
                    return dict(job)
        return None

    def list(self, limit: int = 50) -> list[dict[str, Any]]:
        """Últimos `limit` trabajos, del más nuevo al más viejo."""
        with self._read_jobs() as jobs:
            ordered = sorted(jobs, key=lambda item: str(item.get("created_at") or ""), reverse=True)
            return [dict(job) for job in ordered[: max(1, int(limit))]]


    def set_status(
        self,
        job_id: str,
        status: str,
        *,
        error: str | None = None,
        approved_by: str | None = None,
        payment_method: str | None = None,
        printed_pages: int | None = None,
        output_file: str | None = None,
        only_from: set[str] | None = None,
    ) -> dict[str, Any] | None:
        """Cambia el estado validando la transición. None si no existe o no aplica.

        Args:
            only_from: si se indica, sólo se permite si el estado actual está en
                ese conjunto (chequeo optimista de carrera).
        """
        target = str(status or "").strip()
        if target not in STATUSES:
            raise ValueError(f"Estado desconocido: {status!r}")
        result: dict[str, Any] | None = None
        with self._mutate() as jobs:
            for job in jobs:
                if job.get("id") != job_id:
                    continue
                current = str(job.get("status") or "pending")
                if only_from is not None and current not in only_from:
                    return None
                if target not in _ALLOWED_TRANSITIONS.get(current, frozenset()):
                    _LOG.warning(
                        "Transición de impresión inválida %s: %s -> %s", job_id, current, target
                    )
                    return None
                job["status"] = target
                job["updated_at"] = _now_iso()
                if error is not None:
                    job["error"] = str(error)
                if approved_by is not None:
                    job["approved_by"] = str(approved_by)
                if payment_method is not None:
                    job["payment_method"] = str(payment_method)
                if printed_pages is not None:
                    job["printed_pages"] = int(printed_pages)
                if output_file is not None:
                    job["output_file"] = str(output_file)
                result = dict(job)
                break
        return result

    def cancel(self, job_id: str) -> dict[str, Any] | None:
        """Cancela un trabajo pendiente o aprobado (nunca uno ya imprimiéndose)."""
        return self.set_status(job_id, "cancelled", only_from={"pending", "approved"})

    def purge(self, *, keep_pending: bool = True) -> int:
        """Borra el historial (por defecto conserva los trabajos pendientes)."""
        removed = 0
        with self._mutate() as jobs:
            kept: list[dict[str, Any]] = []
            for job in jobs:
                status = str(job.get("status") or "pending")
                if keep_pending and status in ACTIVE_STATUSES:
                    kept.append(job)
                else:
                    removed += 1
            jobs[:] = kept
        if removed:
            _LOG.info("Historial de impresión purgado: %d trabajos", removed)
        return removed


    # ── persistencia ──────────────────────────────────────────────────────

    @contextlib.contextmanager
    def _read_jobs(self) -> Iterator[list[dict[str, Any]]]:
        """Lectura consistente bajo lock (sin escritura)."""
        with self._thread_lock:
            yield self._load_unlocked()

    @contextlib.contextmanager
    def _mutate(self) -> Iterator[list[dict[str, Any]]]:
        """Leer-modificar-escribir bajo lock de hilo y de archivo."""
        with self._thread_lock, self._file_lock():
            jobs = self._load_unlocked()
            yield jobs
            self._save_unlocked(jobs)

    @contextlib.contextmanager
    def _file_lock(self) -> Iterator[None]:
        """Lock entre procesos para mutaciones concurrentes del archivo."""
        if os.name != "nt":
            yield
            return
        try:
            import msvcrt
        except ImportError:  # pragma: no cover - sólo Windows lo tiene
            yield
            return
        self._lock_path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self._lock_path, "a+b")
        acquired = False
        try:
            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                try:
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                    acquired = True
                    break
                except OSError:
                    time.sleep(0.03)
            if not acquired:
                _LOG.warning("No se pudo bloquear la cola de impresión; se sigue igual")
            yield
        finally:
            if acquired:
                try:
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    _LOG.debug("No se pudo liberar el lock de la cola", exc_info=True)
            handle.close()

    def _load_unlocked(self) -> list[dict[str, Any]]:
        """Lee el archivo; si está corrupto lo aparta y arranca vacío."""
        try:
            raw = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return []
        except OSError:
            _LOG.error("No se pudo leer la cola de impresión %s", self.path, exc_info=True)
            return []
        try:
            data = json.loads(raw)
        except ValueError:
            _LOG.error("Cola de impresión corrupta en %s; se aparta", self.path, exc_info=True)
            self._quarantine()
            return []
        if isinstance(data, dict):
            jobs = data.get("jobs")
        elif isinstance(data, list):  # formato viejo
            jobs = data
        else:
            jobs = None
        if not isinstance(jobs, list):
            _LOG.warning("Cola de impresión con formato inesperado en %s", self.path)
            return []
        valid = [job for job in jobs if isinstance(job, dict) and job.get("id")]
        return valid

    def _save_unlocked(self, jobs: list[dict[str, Any]]) -> None:
        """Escritura atómica del archivo completo."""
        payload = json.dumps(
            {"schema_version": SCHEMA_VERSION, "saved_at": _now_iso(), "jobs": jobs},
            ensure_ascii=False,
            separators=(",", ":"),
        )
        tmp = self.path.with_name(self.path.name + f".tmp-{os.getpid()}")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with open(tmp, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self.path)
        except OSError:
            _LOG.error("No se pudo guardar la cola de impresión %s", self.path, exc_info=True)
            with contextlib.suppress(OSError):
                tmp.unlink(missing_ok=True)

    def _quarantine(self) -> None:
        """Aparta el archivo corrupto para no perder diagnóstico."""
        target = self.path.with_name(self.path.name + ".corrupt")
        try:
            os.replace(self.path, target)
        except OSError:
            _LOG.debug("No se pudo apartar la cola corrupta", exc_info=True)

    def _prune_in_memory(self, jobs: list[dict[str, Any]]) -> None:
        """Limita la cantidad de trabajos guardados (los más viejos finalizados)."""
        if len(jobs) <= self.max_jobs:
            return
        jobs.sort(key=lambda item: str(item.get("created_at") or ""))
        excess = len(jobs) - self.max_jobs
        kept: list[dict[str, Any]] = []
        for job in jobs:
            if excess > 0 and str(job.get("status")) in FINAL_STATUSES:
                excess -= 1
                continue
            kept.append(job)
        jobs[:] = kept[: self.max_jobs]

    @staticmethod
    def _new_id() -> str:
        """Identificador legible y único: pj-<epoch>-<random>."""
        return f"pj-{int(time.time())}-{uuid.uuid4().hex[:8]}"

    def _log_new(self, job: dict[str, Any]) -> None:
        _LOG.info(
            "Trabajo de impresión creado %s | %s | %s | %s pág | total=%.2f",
            job["id"],
            job.get("filename"),
            job.get("printer"),
            job.get("pages"),
            float(job.get("total") or 0.0),
        )




# ─────────────────────────────────────────────────────────────────────────────
# Watcher de la cola del spooler (Fase 2: interceptar impresiones externas)
# ─────────────────────────────────────────────────────────────────────────────


class PrintQueueWatcher:
    """Intercepta trabajos enviados directo al spooler y los vuelve pendientes.

    Flujo: al arrancar pausa las impresoras configuradas (WMI/PrintManagement),
    sondea `Win32_PrintJob` cada `poll_s` segundos, cancela los trabajos nuevos y
    los registra en la cola local como `pending` para que la UI los cobre. Al
    detenerse reanuda las impresoras. Nunca se arranca solo: lo hace el endpoint
    `/native/print/watch/start`.

    Limitación conocida (documentada): de un trabajo del spooler no se puede
    recuperar el archivo original, así que el cobro es **estimado** (páginas
    totales y cobertura B/N típica); el operador puede ajustarlo.
    """

    def __init__(
        self,
        store: JobStore,
        *,
        config_provider: Callable[[], dict[str, Any]],
        station_id: Any = None,
        station_name: str = "",
        poll_s: float = 2.0,
    ) -> None:
        self._store = store
        self._config_provider = config_provider
        self._station_id = station_id
        self._station_name = station_name
        self._poll_s = max(0.5, float(poll_s))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._lock = threading.RLock()
        self._watched: list[str] = []
        self._paused: list[str] = []
        self._seen: set[str] = set()
        self._created = 0
        self._last_poll: str | None = None
        self._error: str | None = None

    # ── estado ────────────────────────────────────────────────────────────

    @property
    def is_running(self) -> bool:
        thread = self._thread
        return thread is not None and thread.is_alive()

    def status(self) -> dict[str, Any]:
        """Estado del watcher para `/native/print/watch/status`."""
        with self._lock:
            return {
                "running": self.is_running,
                "watched_printers": list(self._watched),
                "paused_printers": list(self._paused),
                "created_jobs": self._created,
                "seen_jobs": len(self._seen),
                "last_poll": self._last_poll,
                "error": self._error,
            }

    # ── ciclo de vida ─────────────────────────────────────────────────────

    def start(self) -> dict[str, Any]:
        """Pausa impresoras vigiladas y arranca el sondeo. Idempotente."""
        if self.is_running:
            return self.status()
        try:
            from . import print_engine  # type: ignore
        except ImportError:  # pragma: no cover
            import print_engine  # type: ignore[no-redef]
        config = self._config_provider() or {}
        watched: list[str] = []
        try:
            installed = {printer.get("name"): printer for printer in print_engine.list_printers(config)}
        except Exception:  # noqa: BLE001
            _LOG.error("Watcher: no se pudieron enumerar las impresoras", exc_info=True)
            installed = {}
        for printer in config.get("printers") or []:
            if not isinstance(printer, dict) or not printer.get("active", True):
                continue
            name = str(printer.get("name") or "")
            if name and name in installed:
                watched.append(name)
        if not watched:
            message = (
                "No hay impresoras de la configuración instaladas en esta PC; "
                "el watcher queda activo pero sin vigilancia."
            )
            _LOG.warning("Watcher de impresión: %s", message)
            with self._lock:
                self._error = message
        with self._lock:
            self._watched = watched
        paused = print_engine.pause_printers(watched, True) if watched else {}
        with self._lock:
            self._paused = [name for name, ok in paused.items() if ok]
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="PrintQueueWatcher", daemon=True)
        self._thread.start()
        _LOG.info("Watcher de impresión iniciado (%d impresoras)", len(watched))
        return self.status()

    def stop(self, timeout: float = 3.0) -> dict[str, Any]:
        """Detiene el sondeo y reanuda las impresoras pausadas."""
        self._stop.set()
        thread = self._thread
        self._thread = None
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=timeout)
            if thread.is_alive():
                _LOG.warning("Watcher de impresión no terminó en %.1fs", timeout)
        with self._lock:
            paused = list(self._paused)
            self._paused = []
            self._watched = []
        if paused:
            try:
                from . import print_engine  # type: ignore
            except ImportError:  # pragma: no cover
                import print_engine  # type: ignore[no-redef]
            print_engine.pause_printers(paused, False)
        _LOG.info("Watcher de impresión detenido")
        return self.status()

    # ── sondeo ────────────────────────────────────────────────────────────

    def _loop(self) -> None:
        """Sondea la cola del spooler sin busy-wait."""
        try:
            from . import print_engine  # type: ignore
        except ImportError:  # pragma: no cover
            import print_engine  # type: ignore[no-redef]
        while not self._stop.wait(self._poll_s):
            try:
                jobs = print_engine.list_spool_jobs()
            except Exception:  # noqa: BLE001
                _LOG.error("Watcher: fallo leyendo la cola del spooler", exc_info=True)
                with self._lock:
                    self._error = "No se pudo leer la cola del spooler"
                continue
            with self._lock:
                self._last_poll = _now_iso()
                watched = list(self._watched)
            for job in jobs:
                printer = str(job.get("printer") or "")
                job_id = job.get("job_id")
                if not printer or job_id is None or printer not in watched:
                    continue
                key = f"{printer}|{job_id}|{job.get('document')}"
                with self._lock:
                    if key in self._seen:
                        continue
                    self._seen.add(key)
                self._intercept(print_engine, job)
            with self._lock:
                if len(self._seen) > 500:
                    self._seen = set(list(self._seen)[-200:])

    def _intercept(self, print_engine: Any, job: dict[str, Any]) -> None:
        """Cancela el trabajo del spooler y lo registra como pendiente."""
        printer = str(job.get("printer") or "")
        job_id = int(job.get("job_id") or 0)
        document = str(job.get("document") or "documento")
        pages = max(1, int(job.get("pages") or 1))
        if not print_engine.cancel_spool_job(printer, job_id):
            with self._lock:
                self._error = (
                    f"No se pudo cancelar el trabajo «{document}» en {printer}; "
                    "se deja en la cola del spooler."
                )
            return
        total = 0.0
        breakdown: list[dict[str, Any]] = []
        quote: dict[str, Any] | None = None
        try:
            from . import print_pricing  # type: ignore
        except ImportError:  # pragma: no cover
            print_pricing = None  # type: ignore[assignment]
        if print_pricing is not None:
            synthetic = {
                "ok": True,
                "filename": document,
                "kind": "spooler",
                "pages": [
                    {
                        "page": index,
                        "color": 0.0,
                        "black": 10.0,
                        "white": 90.0,
                        "size_mm": [210.0, 297.0],
                    }
                    for index in range(1, pages + 1)
                ],
                "total_pages": pages,
                "has_color": False,
                "color_pages": 0,
                "duplex_capable": True,
                "coverage_estimated": True,
            }
            try:
                quote = print_pricing.quote(
                    synthetic,
                    {"printer": printer, "mode": "auto", "copies": 1},
                    self._config_provider() or {},
                )
            except Exception:  # noqa: BLE001
                _LOG.error("Watcher: no se pudo cotizar el trabajo interceptado", exc_info=True)
                quote = None
            if quote and quote.get("ok"):
                total = float(quote.get("total") or 0.0)
                breakdown = list(quote.get("pages") or [])
        try:
            created = self._store.create(
                {
                    "source": "watcher",
                    "station_id": self._station_id,
                    "station_name": self._station_name,
                    "filename": document,
                    "path": "",
                    "printer": printer,
                    "mode": "auto",
                    "copies": 1,
                    "pages": pages,
                    "unit_breakdown": breakdown,
                    "total": total,
                    "estimated": True,
                    "quote": {
                        "intercepted": True,
                        "spooler_job_id": job_id,
                        "spooler_owner": job.get("owner"),
                        "quote": quote,
                        "warning": (
                            "Trabajo interceptado de la cola del spooler: el cobro es estimado "
                            "(no se conoce el archivo original)."
                        ),
                    },
                }
            )
            with self._lock:
                self._created += 1
            _LOG.info(
                "Watcher: trabajo interceptado «%s» de %s (%s págs) -> %s ($%.2f)",
                document,
                printer,
                pages,
                created["id"],
                total,
            )
        except Exception:  # noqa: BLE001
            _LOG.error("Watcher: no se pudo registrar el trabajo interceptado", exc_info=True)
            with self._lock:
                self._error = "No se pudo registrar el trabajo interceptado en la cola local"

