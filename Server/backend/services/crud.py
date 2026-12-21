from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, and_
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json

from shared.ntp_clock import ntp_utc_now
from backend.models.models import (
    Station,
    Session,
    Client,
    User,
    Transaction,
    ClientNotification,
    StationGroupAssignment,
    LockScreenBackground,
    SystemConfig,
    Promotion,
    Reward,
    TierConfig,
)
from shared.constants import (
    StationStatus,
    SessionStatus,
    StationType,
    MembershipTier,
    PaymentMethod,
    UserRole,
)
from backend.services.billing import (
    elapsed_seconds as billing_elapsed_seconds,
    normalize_billing_engine,
    normalize_matrix_cells,
    normalize_matrix_prices,
    normalize_round_mode,
    normalize_rules,
    total_for_elapsed,
)


class StationService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def _get_archived_station_ids(self) -> set[int]:
        config_q = await self.db.execute(
            select(SystemConfig).where(SystemConfig.key == "archived_station_ids_json")
        )
        config = config_q.scalar_one_or_none()
        if not config or not config.value:
            return set()
        try:
            raw = json.loads(config.value)
        except Exception:
            raw = []
        if not isinstance(raw, list):
            return set()
        archived_ids: set[int] = set()
        for item in raw:
            try:
                archived_ids.add(int(item))
            except Exception:
                continue
        return archived_ids

    async def _save_archived_station_ids(self, ids: set[int]):
        payload = json.dumps(sorted(ids))
        config_q = await self.db.execute(
            select(SystemConfig).where(SystemConfig.key == "archived_station_ids_json")
        )
        config = config_q.scalar_one_or_none()
        if not config:
            config = SystemConfig(key="archived_station_ids_json", value=payload)
            self.db.add(config)
        else:
            config.value = payload

    def _is_station_stale(self, station: Station) -> bool:
        last_seen = getattr(station, "last_seen", None)
        if not last_seen:
            return not bool(getattr(station, "is_online", False))
        if last_seen.tzinfo is None:
            last_seen = last_seen.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - last_seen) > timedelta(seconds=8)

    async def _normalize_presence(self, station: Station) -> bool:
        changed = False
        stale = self._is_station_stale(station)
        if stale:
            if station.is_online:
                station.is_online = False
                changed = True
            if station.status not in (
                StationStatus.LOCKED,
                StationStatus.MAINTENANCE,
                StationStatus.OFFLINE,
                StationStatus.IN_USE,   # sesión activa → no resetear
                StationStatus.PAUSED,   # sesión pausada → no resetear
            ):
                station.status = StationStatus.OFFLINE
                changed = True
        return changed

    async def get_all(self):
        q = await self.db.execute(select(Station).order_by(Station.name))
        stations = q.scalars().all()
        archived_ids = await self._get_archived_station_ids()
        changed = False
        for station in stations:
            changed = await self._normalize_presence(station) or changed
        if changed:
            await self.db.commit()
        return [station for station in stations if station.id not in archived_ids]

    async def get_group_map(self) -> dict:
        """Returns {station_id: {"group_id": int, "group_name": str}}.

        Fuente de verdad: `Station.group_id`. Se mantiene un fallback de lectura
        a la tabla legacy para bases que todavía no fueron migradas.
        """
        from backend.models.models import StationGroup, StationGroupAssignment

        result = {}
        q = await self.db.execute(
            select(Station, StationGroup)
            .outerjoin(StationGroup, Station.group_id == StationGroup.id)
            .where(Station.group_id.isnot(None))
        )
        for station, grp in q.all():
            if grp is None:
                continue
            result[station.id] = {
                "group_id": grp.id,
                "group_name": grp.name,
                "group_color": grp.color,
                "group_icon": grp.icon,
            }

        # Compatibilidad: asignaciones legacy aún no volcadas a Station.group_id.
        legacy_q = await self.db.execute(
            select(StationGroupAssignment, StationGroup).join(
                StationGroup, StationGroupAssignment.group_id == StationGroup.id
            )
        )
        for asgn, grp in legacy_q.all():
            result.setdefault(
                asgn.station_id,
                {
                    "group_id": grp.id,
                    "group_name": grp.name,
                    "group_color": grp.color,
                    "group_icon": grp.icon,
                },
            )
        return result

    async def assign_group(self, station_id: int, group_id: int | None):
        """Asigna/quita el grupo en `Station.group_id` (fuente única de verdad).

        Mantiene la tabla legacy espejada para el resto de lectores históricos.
        """
        from backend.models.models import StationGroup, StationGroupAssignment
        from sqlalchemy import delete as sql_delete

        station = await self.db.get(Station, station_id)
        if not station:
            return None
        station.group_id = group_id
        await self.db.execute(
            sql_delete(StationGroupAssignment).where(
                StationGroupAssignment.station_id == station_id
            )
        )
        if group_id is not None:
            self.db.add(
                StationGroupAssignment(station_id=station_id, group_id=group_id)
            )
        await self.db.commit()
        return station

    async def get_by_id(self, station_id: int):
        station = await self.db.get(Station, station_id)
        if station and await self._normalize_presence(station):
            await self.db.commit()
            await self.db.refresh(station)
        return station

    async def create(
        self,
        name: str,
        station_type: StationType = StationType.STANDARD,
        ip: str = None,
        mac: str = None,
        rate: float = 0.0,
    ):
        station = Station(
            name=name,
            station_type=station_type,
            ip_address=ip,
            mac_address=mac,
            rate_per_hour=rate,
        )
        self.db.add(station)
        await self.db.commit()
        await self.db.refresh(station)
        return station

    async def update(
        self,
        station_id: int,
        name: str,
        station_type: StationType = StationType.STANDARD,
        ip: str = None,
        mac: str = None,
        rate: float = 0.0,
    ):
        station = await self.get_by_id(station_id)
        if not station:
            return None
        station.name = name
        station.station_type = station_type
        station.ip_address = ip
        station.mac_address = mac
        station.rate_per_hour = rate
        station.updated_at = datetime.now()
        await self.db.commit()
        await self.db.refresh(station)
        return station

    async def update_status(self, station_id: int, status: StationStatus):
        station = await self.get_by_id(station_id)
        if station:
            station.status = status
            station.updated_at = datetime.now()
            await self.db.commit()
            await self.db.refresh(station)
        return station


    async def delete(self, station_id: int):
        station = await self.get_by_id(station_id)
        if not station:
            return None
        station_name = (station.name or "").strip()

        archived_ids = await self._get_archived_station_ids()
        if station_id in archived_ids:
            archived_ids.discard(station_id)
            await self._save_archived_station_ids(archived_ids)

        sessions_q = await self.db.execute(
            select(Session).where(Session.station_id == station_id)
        )
        sessions = sessions_q.scalars().all()
        session_ids = [item.id for item in sessions if item.id]

        if session_ids:
            tx_q = await self.db.execute(
                select(Transaction).where(Transaction.session_id.in_(session_ids))
            )
            for tx in tx_q.scalars().all():
                await self.db.delete(tx)

        for session in sessions:
            await self.db.delete(session)

        notif_q = await self.db.execute(
            select(ClientNotification).where(
                ClientNotification.station_id == station_id
            )
        )
        for notification in notif_q.scalars().all():
            notification.station_id = None

        bg_q = await self.db.execute(
            select(LockScreenBackground).where(
                LockScreenBackground.station_id == station_id
            )
        )
        for background in bg_q.scalars().all():
            background.station_id = None

        assign_q = await self.db.execute(
            select(StationGroupAssignment).where(
                StationGroupAssignment.station_id == station_id
            )
        )
        for assignment in assign_q.scalars().all():
            await self.db.delete(assignment)

        config_q = await self.db.execute(select(SystemConfig))
        for config in config_q.scalars().all():
            if config.key == "station_belongings_json":
                try:
                    data = json.loads(config.value or "{}")
                except Exception:
                    data = {}
                if isinstance(data, dict) and str(station_id) in data:
                    data.pop(str(station_id), None)
                    config.value = json.dumps(data, ensure_ascii=False)
            elif config.key == "cafeteria_orders_json":
                try:
                    data = json.loads(config.value or "[]")
                except Exception:
                    data = []
                if isinstance(data, list):
                    data = [
                        item
                        for item in data
                        if not (
                            isinstance(item, dict)
                            and str(item.get("station_name") or "").strip()
                            == station_name
                        )
                    ]
                    config.value = json.dumps(data, ensure_ascii=False)
            elif config.key == "chat_messages_json":
                try:
                    data = json.loads(config.value or "[]")
                except Exception:
                    data = []
                if isinstance(data, list):
                    data = [
                        item
                        for item in data
                        if not (
                            isinstance(item, dict)
                            and str(item.get("station_name") or "").strip()
                            == station_name
                        )
                    ]
                    config.value = json.dumps(data, ensure_ascii=False)

        await self.db.delete(station)
        await self.db.commit()
        return {"station": station, "status": "deleted"}

    async def archive(self, station_id: int):
        station = await self.get_by_id(station_id)
        if not station:
            return None

        archived_ids = await self._get_archived_station_ids()
        archived_ids.add(station_id)
        await self._save_archived_station_ids(archived_ids)
        station.is_online = False
        station.status = StationStatus.OFFLINE
        station.updated_at = datetime.now(timezone.utc)
        await self.db.commit()
        await self.db.refresh(station)
        return {"station": station, "status": "archived"}

    async def unarchive(self, station_id: int) -> bool:
        archived_ids = await self._get_archived_station_ids()
        if station_id not in archived_ids:
            return False
        archived_ids.discard(station_id)
        await self._save_archived_station_ids(archived_ids)
        return True


class SessionService:
    def __init__(self, db: AsyncSession):
        self.db = db

    def _utc_now(self) -> datetime:
        # Usa el reloj NTP sincronizado en lugar del reloj local del servidor.
        # Si NTP no está disponible, cae silenciosamente a datetime.now(UTC).
        return ntp_utc_now()

    def _ensure_utc(self, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            # SQLite server_default=func.now() stores UTC without tzinfo — always treat as UTC.
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    def _is_public_client(self, client: Client | None) -> bool:
        username = str(getattr(client, "username", "") or "").strip().upper()
        return username in {"PUBLICO", "GENERAL", "PUBLICO_GENERAL", "__PUBLIC__"}

    async def _get_linked_user(self, client: Client | None) -> User | None:
        user_id = getattr(client, "user_id", None)
        if not user_id:
            return None
        return await self.db.get(User, user_id)

    async def _is_staff_session(self, client: Client | None) -> bool:
        user = await self._get_linked_user(client)
        if not user:
            return False
        role = user.role.value if hasattr(user.role, "value") else str(user.role or "")
        return role in {UserRole.ADMIN.value, UserRole.CASHIER.value}

    def _compute_elapsed_seconds(self, session: Session) -> int:
        return billing_elapsed_seconds(session, self._utc_now())

    def _compute_session_total(self, session: Session, elapsed_seconds: int | None = None) -> float:
        return total_for_elapsed(session, elapsed_seconds, self._utc_now())

    def _is_complimentary_session(self, session: Session, client: Client | None, is_staff: bool) -> bool:
        """Identify sessions that must retain time but never create a charge."""
        return bool(is_staff or (
            self._is_public_client(client)
            and float(getattr(session, "rate_per_hour", 0.0) or 0.0) <= 0.0
        ))

    async def _get_billing_options(self) -> dict:
        """Lee la configuración de cobro de SystemConfig (con defaults seguros).

        Devuelve parámetros de los tres motores: hourly (tolerancia/bloques),
        rules (reglas/ciclo/mínimo) y matrix (precios/celdas/redondeo/no cobrar
        hasta). Las claves ausentes usan default, manteniendo el comportamiento
        anterior en bases viejas.
        """
        keys = [
            "tolerance_minutes",
            "billing_block_minutes",
            "billing_engine",
            "billing_rules_json",
            "billing_cycle_minutes",
            "billing_minimum_charge",
            "billing_matrix_prices",
            "billing_matrix_cells",
            "billing_round_mode",
            "billing_round_cents",
            "billing_no_charge_until_minutes",
        ]
        q = await self.db.execute(select(SystemConfig).where(SystemConfig.key.in_(keys)))
        values = {row.key: row.value for row in q.scalars().all()}

        def _as_int(key: str, default: int = 0) -> int:
            try:
                return max(0, int(str(values.get(key) or default).strip()))
            except (TypeError, ValueError):
                return default

        def _as_float(key: str, default: float = 0.0) -> float:
            try:
                return max(0.0, float(str(values.get(key) or default).strip()))
            except (TypeError, ValueError):
                return default

        engine = normalize_billing_engine(values.get("billing_engine"))
        rules = normalize_rules(values.get("billing_rules_json"))
        matrix_prices = normalize_matrix_prices(values.get("billing_matrix_prices"))
        matrix_cells = normalize_matrix_cells(
            values.get("billing_matrix_cells"), len(matrix_prices)
        )

        return {
            "tolerance_minutes": _as_int("tolerance_minutes"),
            "billing_block_minutes": _as_int("billing_block_minutes"),
            "billing_engine": engine,
            "billing_rules_json": json.dumps(rules, ensure_ascii=False) if rules else "[]",
            "billing_cycle_minutes": _as_int("billing_cycle_minutes"),
            "billing_minimum_charge": _as_float("billing_minimum_charge"),
            "billing_matrix_prices": json.dumps(matrix_prices, ensure_ascii=False),
            "billing_matrix_cells": json.dumps(matrix_cells, ensure_ascii=False),
            "billing_round_mode": normalize_round_mode(values.get("billing_round_mode")),
            "billing_round_cents": _as_int("billing_round_cents"),
            "billing_no_charge_until_minutes": _as_int("billing_no_charge_until_minutes"),
        }

    async def _get_tier_meta(self, client: Client | None) -> dict:
        if not client:
            return {"discount_percent": 0.0, "points_multiplier": 1.0, "points_per_amount": None, "tier_label": "Bronce"}
        benefits = await ClientService(self.db).get_client_benefits(client.id)
        tier_cfg = (benefits or {}).get("tier_config") or {}
        label = ""
        per_amount = None
        tier_value = client.tier.value if hasattr(client.tier, "value") else str(client.tier or "bronze")
        tier_rows = await TierService(self.db).get_all()
        for row in tier_rows:
            if row.tier == tier_value:
                label = row.label or ""
                per_amount = getattr(row, "points_per_amount", None)
                break
        return {
            "discount_percent": float(tier_cfg.get("discount_percent") or 0.0),
            "points_multiplier": float(tier_cfg.get("points_multiplier") or 1.0),
            "points_per_amount": per_amount,
            "tier_label": label or tier_value.capitalize(),
        }

    async def _finalize_financials(
        self,
        session: Session,
        *,
        client: Client | None,
        payment_method: PaymentMethod = PaymentMethod.CASH,
        operator_id: int | None = None,
        charge_member_balance: bool,
    ):
        if not client:
            return
        total_cost = float(session.total_cost or 0.0)
        is_public = self._is_public_client(client)
        shortfall = 0.0

        if is_public:
            # Sesiones generales (Público): son independientes entre sí.
            # El cliente PUBLICO es compartido por todos los clientes walk-in,
            # por lo que NO se acumula saldo, puntos ni total_spent en su perfil.
            # Solo se registra la transacción para que aparezca en los reportes.
            # Además se mantiene su balance siempre en 0 para evitar acumulación basura.
            client.balance = 0.0
            client.points  = 0
            client.total_spent = 0.0
        else:
            # Clientes registrados: lógica normal de saldo y puntos.
            shortfall = 0.0
            if charge_member_balance and total_cost > 0:
                # Lo ya cobrado en vivo (charged_amount) no se vuelve a cobrar.
                pendiente = round(max(0.0, total_cost - float(session.charged_amount or 0.0)), 2)
                if pendiente > 0:
                    disponible = max(0.0, float(client.balance or 0.0))
                    pagado = min(disponible, pendiente)
                    shortfall = round(pendiente - pagado, 2)
                    client.balance = max(0.0, disponible - pagado)
                    session.charged_amount = round(float(session.charged_amount or 0.0) + pagado, 2)
            client.total_spent = float(client.total_spent or 0.0) + total_cost
            tier_meta = await self._get_tier_meta(client)
            points_multiplier = float(tier_meta.get("points_multiplier") or 1.0)
            points_per_amount = float(tier_meta.get("points_per_amount") or 0.0)
            if points_per_amount <= 0:
                # Respaldo global (Tarifas → Valor de los puntos / Niveles)
                from backend.models.models import SystemConfig as _SysCfg

                row = (
                    await self.db.execute(
                        select(_SysCfg).where(_SysCfg.key == "points_per_amount")
                    )
                ).scalar_one_or_none()
                try:
                    points_per_amount = float(row.value) if row is not None else 100.0
                except (TypeError, ValueError):
                    points_per_amount = 100.0
                if points_per_amount <= 0:
                    points_per_amount = 100.0
            points_earned = int((total_cost / points_per_amount) * points_multiplier) if total_cost > 0 else 0
            if points_earned > 0:
                client.points = int(client.points or 0) + points_earned
                await TierService(self.db).auto_upgrade(client.id)

        # La transacción siempre se registra (necesaria para reportes e historial).
        tx = Transaction(
            client_id=client.id,
            session_id=session.id,
            amount=total_cost,
            payment_method=payment_method,
            operator_id=operator_id,
            description=(
                f"Session on station {session.station_id}"
                + (f" (saldo insuficiente: faltan {shortfall:.2f})" if shortfall > 0 else "")
            ),
        )
        self.db.add(tx)


    @staticmethod
    def _client_tier(client: Client | None) -> str:
        if not client or not client.tier:
            return "bronze"
        return client.tier.value if hasattr(client.tier, "value") else str(client.tier)

    async def _resolve_tariff_snapshot(
        self, station_id: int, client: Client | None = None, tariff_id: int | None = None
    ) -> dict | None:
        """Resuelve la tarifa aplicable y devuelve el snapshot para la sesión."""
        from backend.services.pricing import TariffScheduleService

        service = TariffScheduleService(self.db)
        tier = self._client_tier(client)
        snapshot = None
        if tariff_id is not None:
            from backend.models.models import Tariff as _Tariff

            tariff = await self.db.get(_Tariff, tariff_id)
            if tariff:
                snapshot = service.tariff_config(tariff, reason="explicit", client_tier=tier)
        if snapshot is None:
            snapshot = await service.resolve(
                station_id=station_id,
                client_tier=tier,
                client_id=client.id if client else None,
                is_member=(bool(client) and not self._is_public_client(client)),
            )
        if snapshot is None:
            # Sin tarifa aplicable: respaldo global (continuo por referencias u hora).
            snapshot = await ClientService(self.db).get_fallback_pricing_config()
        return snapshot

    @staticmethod
    def _apply_pricing_snapshot(session: Session, snapshot: dict | None) -> None:
        """Copia (snapshot) la tarifa elegida en la sesión, para no depender de la viva."""
        if not snapshot:
            return
        session.tariff_id = snapshot.get("tariff_id")
        engine = snapshot.get("engine") or "hourly"
        if engine in {"continuous", "rules"}:
            session.pricing_engine = engine
            session.pricing_json = snapshot.get("pricing_json") or None
            session.min_charge = Decimal(str(snapshot.get("min_charge") or "0"))
            session.tolerance_minutes = int(snapshot.get("tolerance_minutes") or 0)
            session.round_mode = snapshot.get("round_mode") or "none"
            session.round_step = Decimal(str(snapshot.get("round_step") or "0"))
            session.billing_engine = engine
            session.billing_rules_json = session.pricing_json if engine == "rules" else None
            session.billing_cycle_minutes = 0
            session.billing_minimum_charge = 0.0
        else:
            session.pricing_engine = "hourly"
            tariff_rate = float(snapshot.get("price_per_hour") or 0)
            if tariff_rate > 0:
                session.rate_per_hour = tariff_rate
            if snapshot.get("reason") == "global_fallback":
                # Carga mínima / redondeo del Sistema de cobro global (hora).
                session.min_charge = Decimal(str(snapshot.get("min_charge") or "0"))
                session.round_mode = snapshot.get("round_mode") or "none"
                session.round_step = Decimal(str(snapshot.get("round_step") or "0"))

    async def start_session(
        self,
        station_id: int,
        client_id: int,
        rate_per_hour: float,
        skip_balance_check: bool = False,
        billing_mode: str = "hourly",
        flat_rate_amount: float = 0.0,
        minimum_minutes: int = 0,
        round_to_minutes: int = 1,
        minimum_charge: float = 0.0,
    ):
        station = await self.db.get(Station, station_id)
        client = await self.db.get(Client, client_id)
        print(
            f"[start_session] station_id={station_id}, station={station}, station.status={station.status if station else 'N/A'}"
        )
        print(
            f"[start_session] client_id={client_id}, client={client}, balance={client.balance if client else 'N/A'}"
        )

        if not station or not client:
            print(f"[start_session] returning None: station or client not found")
            return None
        if station.status in {StationStatus.IN_USE, StationStatus.PAUSED}:
            print(f"[start_session] returning None: station IN_USE")
            return None
        is_public_client = self._is_public_client(client)
        print(
            f"[start_session] is_public_client={is_public_client}, skip_balance_check={skip_balance_check}"
        )
        if not is_public_client and not skip_balance_check and client.balance <= 0:
            print(f"[start_session] returning None: non-public client with no balance")
            return None

        snapshot = await self._resolve_tariff_snapshot(station_id, client)
        if snapshot and (snapshot.get("engine") or "hourly") == "hourly":
            tariff_rate = float(snapshot.get("price_per_hour") or 0)
            if tariff_rate > 0:
                rate_per_hour = tariff_rate

        # The wallet amount is captured as a session limit.  The client can
        # show a correct countdown and the server can stop billing at saldo.
        money_limit = 0.0
        if not is_public_client and not skip_balance_check and rate_per_hour > 0:
            money_limit = max(0.0, float(client.balance or 0.0))

        billing = await self._get_billing_options()
        rules_engine = billing["billing_engine"] == "rules"
        session = Session(
            station_id=station_id,
            client_id=client_id,
            rate_per_hour=rate_per_hour,
            status=SessionStatus.ACTIVE,
            billing_mode=billing_mode,
            flat_rate_amount=flat_rate_amount,
            minimum_minutes=minimum_minutes,
            round_to_minutes=max(1, round_to_minutes),
            minimum_charge=minimum_charge,
            tolerance_minutes=billing["tolerance_minutes"],
            billing_block_minutes=billing["billing_block_minutes"],
            billing_engine=billing["billing_engine"],
            billing_rules_json=billing["billing_rules_json"] if rules_engine else None,
            billing_cycle_minutes=billing["billing_cycle_minutes"] if rules_engine else 0,
            billing_minimum_charge=billing["billing_minimum_charge"] if billing["billing_engine"] in {"rules", "matrix"} else 0.0,
            billing_matrix_prices=billing["billing_matrix_prices"],
            billing_matrix_cells=billing["billing_matrix_cells"],
            billing_round_mode=billing["billing_round_mode"],
            billing_round_cents=billing["billing_round_cents"],
            billing_no_charge_until_minutes=billing["billing_no_charge_until_minutes"],
            money_limit=money_limit,
        )
        self._apply_pricing_snapshot(session, snapshot)
        self.db.add(session)
        station.status = StationStatus.IN_USE
        await self.db.commit()
        await self.db.refresh(session)
        print(f"[start_session] session created: {session.id}")
        return session

    async def start_free_session(self, station_id: int):
        station = await self.db.get(Station, station_id)
        if not station:
            return None
        if station.status in {StationStatus.IN_USE, StationStatus.PAUSED}:
            return None

        public_client = await ClientService(self.db).get_or_create_public_client()
        billing = await self._get_billing_options()
        rules_engine = billing["billing_engine"] == "rules"
        session = Session(
            station_id=station_id,
            client_id=public_client.id,
            rate_per_hour=0.0,
            status=SessionStatus.ACTIVE,
            tolerance_minutes=billing["tolerance_minutes"],
            billing_block_minutes=billing["billing_block_minutes"],
            billing_engine=billing["billing_engine"],
            billing_rules_json=billing["billing_rules_json"] if rules_engine else None,
            billing_cycle_minutes=billing["billing_cycle_minutes"] if rules_engine else 0,
            billing_minimum_charge=billing["billing_minimum_charge"] if billing["billing_engine"] in {"rules", "matrix"} else 0.0,
            billing_matrix_prices=billing["billing_matrix_prices"],
            billing_matrix_cells=billing["billing_matrix_cells"],
            billing_round_mode=billing["billing_round_mode"],
            billing_round_cents=billing["billing_round_cents"],
            billing_no_charge_until_minutes=billing["billing_no_charge_until_minutes"],
        )
        self.db.add(session)
        station.status = StationStatus.IN_USE
        await self.db.commit()
        await self.db.refresh(session)
        return session

    async def start_manual_session(
        self,
        station_id: int,
        rate_per_hour: float,
        minutes_limit: int = 0,
        money_limit: float = 0.0,
        billing_mode: str = "hourly",
        flat_rate_amount: float = 0.0,
        minimum_minutes: int = 0,
        round_to_minutes: int = 1,
        minimum_charge: float = 0.0,
        tariff_id: int | None = None,
    ):
        """Start a manual session without client - for quick preset buttons"""
        station = await self.db.get(Station, station_id)
        if not station:
            print(f"[start_manual_session] Station {station_id} not found")
            return None
        if station.status in {StationStatus.IN_USE, StationStatus.PAUSED}:
            print(f"[start_manual_session] Station {station_id} already in use")
            return None

        # Get or reuse the existing "PUBLICO" client for public sessions
        from sqlalchemy import select
        from backend.models.models import Client

        q = await self.db.execute(select(Client).where(Client.username == "PUBLICO"))
        public_client = q.scalar_one_or_none()

        if not public_client:
            public_client = Client(
                username="PUBLICO",
                full_name="Público general",
                is_active=True,
                balance=0.0,
                points=0,
            )
            self.db.add(public_client)
            await self.db.commit()
            await self.db.refresh(public_client)
            print(f"[start_manual_session] Created PUBLICO client: {public_client.id}")

        billing = await self._get_billing_options()
        snapshot = await self._resolve_tariff_snapshot(
            station_id, public_client, tariff_id=tariff_id
        )
        if snapshot and (snapshot.get("engine") or "hourly") == "hourly":
            tariff_rate = float(snapshot.get("price_per_hour") or 0)
            if tariff_rate > 0:
                rate_per_hour = tariff_rate
        rules_engine = billing["billing_engine"] == "rules"
        session = Session(
            station_id=station_id,
            client_id=public_client.id,
            rate_per_hour=rate_per_hour,
            status=SessionStatus.ACTIVE,
            minutes_limit=minutes_limit,
            money_limit=money_limit,
            billing_mode=billing_mode,
            flat_rate_amount=flat_rate_amount,
            minimum_minutes=minimum_minutes,
            round_to_minutes=max(1, round_to_minutes),
            minimum_charge=minimum_charge,
            tolerance_minutes=billing["tolerance_minutes"],
            billing_block_minutes=billing["billing_block_minutes"],
            billing_engine=billing["billing_engine"],
            billing_rules_json=billing["billing_rules_json"] if rules_engine else None,
            billing_cycle_minutes=billing["billing_cycle_minutes"] if rules_engine else 0,
            billing_minimum_charge=billing["billing_minimum_charge"] if billing["billing_engine"] in {"rules", "matrix"} else 0.0,
            billing_matrix_prices=billing["billing_matrix_prices"],
            billing_matrix_cells=billing["billing_matrix_cells"],
            billing_round_mode=billing["billing_round_mode"],
            billing_round_cents=billing["billing_round_cents"],
            billing_no_charge_until_minutes=billing["billing_no_charge_until_minutes"],
        )
        self._apply_pricing_snapshot(session, snapshot)
        self.db.add(session)
        station.status = StationStatus.IN_USE
        await self.db.commit()
        await self.db.refresh(session)
        print(f"[start_manual_session] Session created: {session.id}")
        return session

    async def pause_session(self, session_id: int):
        session = await self.db.get(Session, session_id)
        if session and session.status == SessionStatus.ACTIVE:
            session.status = SessionStatus.PAUSED
            session.paused_at = datetime.now(timezone.utc)
            station = await self.db.get(Station, session.station_id)
            if station:
                station.status = StationStatus.PAUSED
            await self.db.commit()
        return session

    async def resume_session(self, session_id: int):
        session = await self.db.get(Session, session_id)
        if session and session.status == SessionStatus.PAUSED:
            if session.paused_at:
                paused_at_utc = self._ensure_utc(session.paused_at)
                delta = (datetime.now(timezone.utc) - paused_at_utc).total_seconds()
                session.total_paused_seconds += int(delta)
            session.status = SessionStatus.ACTIVE
            session.paused_at = None
            station = await self.db.get(Station, session.station_id)
            if station:
                station.status = StationStatus.IN_USE
            await self.db.commit()
        return session

    async def end_session(self, session_id: int, cap_total=None):
        session = await self.db.get(Session, session_id)
        if session:
            now = self._utc_now()
            session.ended_at = now
            session.total_seconds = self._compute_elapsed_seconds(session)
            session.total_cost = self._compute_session_total(session, session.total_seconds)
            if cap_total is not None:
                session.total_cost = min(session.total_cost, max(0.0, float(cap_total)))
            client = await self.db.get(Client, session.client_id)
            is_public = self._is_public_client(client)
            is_staff = await self._is_staff_session(client)
            if self._is_complimentary_session(session, client, is_staff):
                session.total_cost = 0.0
            if not is_public and not is_staff and client:
                # Una sesión de socio nunca debe quedar como deuda implícita.
                session.total_cost = min(session.total_cost, max(0.0, float(client.balance or 0.0)))
            if not self._is_complimentary_session(session, client, is_staff):
                await self._finalize_financials(
                    session,
                    client=client,
                    payment_method=PaymentMethod.CASH,
                    charge_member_balance=not is_public and not is_staff,
                )
            station = await self.db.get(Station, session.station_id)
            if station:
                station.status = StationStatus.AVAILABLE
            print(
                f"[session:end] session_id={session.id} status=completed station_id={session.station_id} "
                f"client_id={session.client_id} total_seconds={session.total_seconds} total_cost={session.total_cost:.2f}"
            )
            await self.db.commit()
            await self.db.refresh(session)
        return session

    async def close_session(self, session_id: int, ended_at=None, cap_total=None):
        session = await self.db.get(Session, session_id)
        if not session:
            return None

        # Sesión ya cerrada: no recalcular tiempo ni costo para evitar inflar
        # el monto si se llama close_session más de una vez sobre la misma sesión.
        if session.status in {SessionStatus.PENDING_PAYMENT, SessionStatus.COMPLETED,
                               SessionStatus.CANCELLED} and session.ended_at:
            return session

        client = await self.db.get(Client, session.client_id)
        station = await self.db.get(Station, session.station_id)
        now = self._ensure_utc(ended_at) if ended_at else self._utc_now()
        # Nunca usar un ended_at en el futuro
        real_now = self._utc_now()
        if now > real_now:
            now = real_now
        session.ended_at = now
        session.total_seconds = self._compute_elapsed_seconds(session)
        session.total_cost = self._compute_session_total(session, session.total_seconds)
        if cap_total is not None:
            session.total_cost = min(session.total_cost, max(0.0, float(cap_total)))

        is_public = self._is_public_client(client)
        if cap_total is not None:
            session.total_cost = min(float(session.total_cost or 0.0), max(0.0, float(cap_total)))
        is_staff = await self._is_staff_session(client)
        is_complimentary = self._is_complimentary_session(session, client, is_staff)

        if is_complimentary:
            # Time is still persisted for audit/history, but free and staff
            # sessions never become cash, wallet, points, or report charges.
            session.total_cost = 0.0
        charge_member_balance = not is_public and not is_staff
        if charge_member_balance and client:
            # Do not create debt if the server notices the limit after a poll.
            session.total_cost = min(session.total_cost, max(0.0, float(client.balance or 0.0)))
        if charge_member_balance:
            session.status = SessionStatus.COMPLETED
            await self._finalize_financials(
                session,
                client=client,
                payment_method=PaymentMethod.WALLET,
                charge_member_balance=True,
            )
        elif is_public and float(session.rate_per_hour or 0.0) > 0:
            session.status = SessionStatus.PENDING_PAYMENT
        else:
            session.status = SessionStatus.COMPLETED
            if not is_complimentary:
                await self._finalize_financials(
                    session,
                    client=client,
                    payment_method=PaymentMethod.CASH,
                    charge_member_balance=False,
                )

        if station:
            station.status = StationStatus.AVAILABLE

        print(
            f"[session:close] session_id={session.id} station_id={session.station_id} client_id={session.client_id} "
            f"public={is_public} staff={is_staff} status={session.status.value} "
            f"rate={float(session.rate_per_hour or 0.0):.2f} total_seconds={session.total_seconds} total_cost={session.total_cost:.2f}"
        )
        await self.db.commit()
        await self.db.refresh(session)
        return session

    async def settle_session(
        self,
        session_id: int,
        payment_method: PaymentMethod = PaymentMethod.CASH,
        operator_id: int | None = None,
        charge_member_balance: bool = False,
        already_charged: bool = False,
        cap_total: float | None = None,
    ):
        session = await self.db.get(Session, session_id)
        if not session:
            return None
        client = await self.db.get(Client, session.client_id)
        station = await self.db.get(Station, session.station_id)
        if session.status in {SessionStatus.ACTIVE, SessionStatus.PAUSED}:
            session.ended_at = self._utc_now()
            session.total_seconds = self._compute_elapsed_seconds(session)
            session.total_cost = self._compute_session_total(session, session.total_seconds)
        elif session.status == SessionStatus.PENDING_PAYMENT:
            session.total_seconds = max(0, int(session.total_seconds or self._compute_elapsed_seconds(session)))
            session.total_cost = float(session.total_cost or self._compute_session_total(session, session.total_seconds))
        if cap_total is not None:
            session.total_cost = min(float(session.total_cost or 0.0), max(0.0, float(cap_total)))
        is_staff = await self._is_staff_session(client)
        if self._is_complimentary_session(session, client, is_staff):
            session.total_cost = 0.0

        session.status = SessionStatus.COMPLETED
        if not already_charged and not self._is_complimentary_session(session, client, is_staff):
            await self._finalize_financials(
                session,
                client=client,
                payment_method=payment_method,
                operator_id=operator_id,
                charge_member_balance=charge_member_balance,
            )
        if station:
            station.status = StationStatus.AVAILABLE
        print(
            f"[session:settle] session_id={session.id} station_id={session.station_id} payment_method={payment_method.value} "
            f"total_seconds={session.total_seconds} total_cost={session.total_cost:.2f}"
        )
        await self.db.commit()
        await self.db.refresh(session)
        return session

    async def add_time(self, session_id: int, minutes: int):
        session = await self.db.get(Session, session_id)
        minutes = max(0, int(minutes or 0))
        if session and minutes:
            # Compensation is time granted by the business, never a hidden
            # balance charge.  Anchor an open session at its current usage.
            elapsed_minutes = (self._compute_elapsed_seconds(session) + 59) // 60
            session.minutes_limit = max(int(session.minutes_limit or 0), elapsed_minutes) + minutes
            await self.db.commit()
        return session

    async def cancel_session(self, session_id: int):
        """End a session without a charge or financial transaction."""
        session = await self.db.get(Session, session_id)
        if not session:
            return None
        session.ended_at = self._utc_now()
        session.total_seconds = self._compute_elapsed_seconds(session)
        session.total_cost = 0.0
        session.status = SessionStatus.CANCELLED
        station = await self.db.get(Station, session.station_id)
        if station:
            station.status = StationStatus.AVAILABLE
        await self.db.commit()
        await self.db.refresh(session)
        return session

    async def get_active(self):
        q = await self.db.execute(
            select(Session)
            .where(Session.status.in_([SessionStatus.ACTIVE, SessionStatus.PAUSED]))
            .order_by(Session.started_at.desc())
        )
        return q.scalars().all()

    async def get_history(self, limit: int = 100, offset: int = 0):
        q = await self.db.execute(
            select(Session)
            .order_by(Session.started_at.desc())
            .limit(limit)
            .offset(offset)
        )
        return q.scalars().all()


class ClientService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_all(self, active_only: bool = True):
        # Excluir clientes vinculados a usuarios con rol admin o cajero
        staff_user_ids_q = await self.db.execute(
            select(User.id).where(
                User.role.in_([UserRole.ADMIN, UserRole.CASHIER])
            )
        )
        staff_user_ids = [r for r in staff_user_ids_q.scalars().all()]

        q = select(Client)
        if active_only:
            q = q.where(Client.is_active == True)
        if staff_user_ids:
            q = q.where(
                (Client.user_id == None) | (~Client.user_id.in_(staff_user_ids))
            )
        q = q.order_by(Client.username)
        result = await self.db.execute(q)
        return result.scalars().all()

    async def get_by_id(self, client_id: int):
        return await self.db.get(Client, client_id)

    async def get_by_username(self, username: str):
        q = await self.db.execute(select(Client).where(Client.username == username))
        return q.scalar_one_or_none()

    async def get_or_create_public_client(self):
        public_username = "PUBLICO"
        client = await self.get_by_username(public_username)
        if client:
            return client

        client = Client(
            username=public_username,
            full_name="Público General",
            email=None,
            phone=None,
            pin=None,
            avatar_path=None,
            tier=MembershipTier.BRONZE,
            is_active=False,
            balance=0.0,
        )
        self.db.add(client)
        await self.db.commit()
        await self.db.refresh(client)
        return client

    async def get_or_create_user_client(
        self, user: User, avatar_path: str | None = None
    ) -> Client | None:
        if not user:
            return None

        q = await self.db.execute(select(Client).where(Client.user_id == user.id))
        client = q.scalar_one_or_none()
        desired_username = str(user.username or f"user_{user.id}").strip()
        desired_name = str(user.full_name or desired_username).strip()
        desired_email = str(user.email or "").strip() or None
        desired_phone = str(user.phone or "").strip() or None

        if client:
            client.username = desired_username or client.username
            client.full_name = desired_name or client.full_name
            client.email = desired_email
            client.phone = desired_phone
            client.is_active = True
            if avatar_path:
                client.avatar_path = avatar_path
            await self.db.commit()
            await self.db.refresh(client)
            return client

        client = Client(
            user_id=user.id,
            username=desired_username,
            full_name=desired_name,
            email=desired_email,
            phone=desired_phone,
            pin=None,
            avatar_path=avatar_path,
            tier=MembershipTier.BRONZE,
            is_active=True,
            balance=0.0,
            points=0,
        )
        self.db.add(client)
        await self.db.commit()
        await self.db.refresh(client)
        return client

    async def create(
        self,
        username: str,
        full_name: str = None,
        email: str = None,
        phone: str = None,
        pin: str = None,
        avatar_path: str = None,
        tier: MembershipTier = MembershipTier.BRONZE,
        is_active: bool = True,
        initial_balance: float = 0.0,
        membership_expires_at=None,
    ):
        client = Client(
            username=username,
            full_name=full_name,
            email=email,
            phone=phone,
            pin=pin,
            avatar_path=avatar_path,
            tier=tier,
            is_active=is_active,
            balance=initial_balance,
            membership_expires_at=membership_expires_at,
        )
        self.db.add(client)
        await self.db.commit()
        await self.db.refresh(client)
        return client

    async def _get_tier_meta(self, client: Client | None) -> dict:
        if not client:
            return {"discount_percent": 0.0, "points_multiplier": 1.0, "points_per_amount": None, "tier_label": "Bronce"}
        benefits = await self.get_client_benefits(client.id)
        tier_cfg = (benefits or {}).get("tier_config") or {}
        label = ""
        per_amount = None
        tier_value = client.tier.value if hasattr(client.tier, "value") else str(client.tier or "bronze")
        tier_rows = await TierService(self.db).get_all()
        for row in tier_rows:
            if row.tier == tier_value:
                label = row.label or ""
                per_amount = getattr(row, "points_per_amount", None)
                break
        return {
            "discount_percent": float(tier_cfg.get("discount_percent") or 0.0),
            "points_multiplier": float(tier_cfg.get("points_multiplier") or 1.0),
            "points_per_amount": per_amount,
            "tier_label": label or tier_value.capitalize(),
        }

    async def add_balance(self, client_id: int, amount: float, payment_method="cash"):
        client = await self.get_by_id(client_id)
        if client:
            client.balance += amount

            # ── Points on deposit ─────────────────────────────────────────────
            # Read points_earn from system config.
            # points_per_amount is taken from the client's tier config first;
            # falls back to the global system config value.
            # Formula:  floor((amount / per_amount) * earn * tier_multiplier)
            from backend.models.models import SystemConfig
            cfg_rows = await self.db.execute(
                select(SystemConfig).where(
                    SystemConfig.key.in_(["points_earn", "points_per_amount"])
                )
            )
            cfg_map = {r.key: r.value for r in cfg_rows.scalars().all()}
            try:
                points_earn = float(cfg_map.get("points_earn", "1"))
            except (TypeError, ValueError):
                points_earn = 1.0

            if points_earn > 0 and amount > 0:
                tier_meta = await self._get_tier_meta(client)
                multiplier = float(tier_meta.get("points_multiplier") or 1.0)
                # Per-tier ratio takes priority over the global config
                tier_per_amount = tier_meta.get("points_per_amount")
                try:
                    points_per_amount = float(tier_per_amount) if tier_per_amount else float(cfg_map.get("points_per_amount", "100"))
                except (TypeError, ValueError):
                    points_per_amount = 100.0
                if points_per_amount <= 0:
                    points_per_amount = 100.0
                points_earned = int((amount / points_per_amount) * points_earn * multiplier)
                if points_earned > 0:
                    client.points = int(client.points or 0) + points_earned
                    await TierService(self.db).auto_upgrade(client.id)

            tx = Transaction(
                client_id=client.id,
                amount=amount,
                payment_method=payment_method,
                description="Balance top-up",
            )
            self.db.add(tx)
            await self.db.commit()
            await self.db.refresh(client)
        return client

    async def redeem_points(self, client_id: int, points: int):
        client = await self.get_by_id(client_id)
        if client and client.points >= points:
            # Read points_value from system config (default 0.50)
            from backend.models.models import SystemConfig

            cfg_row = await self.db.execute(
                select(SystemConfig).where(SystemConfig.key == "points_value")
            )
            cfg = cfg_row.scalar_one_or_none()
            try:
                points_value = float(cfg.value) if cfg else 0.50
            except (TypeError, ValueError):
                points_value = 0.50
            client.points -= points
            bonus_balance = round(points * points_value, 2)
            client.balance += bonus_balance
            await self.db.commit()
            await self.db.refresh(client)
            return {
                "success": True,
                "bonus_balance": bonus_balance,
                "points_value": points_value,
            }
        return {"success": False, "message": "Insufficient points"}

    async def spend_points(self, client_id: int, points: int):
        client = await self.get_by_id(client_id)
        if client and points > 0 and client.points >= points:
            client.points -= points
            await self.db.commit()
            await self.db.refresh(client)
            return {"success": True, "remaining_points": client.points}
        return {"success": False, "message": "Insufficient points"}

    async def add_points(self, client_id: int, points: int):
        client = await self.get_by_id(client_id)
        if client and points > 0:
            client.points += points
            await self.db.commit()
            await self.db.refresh(client)
            # Auto-upgrade tier if thresholds are configured
            new_tier = await TierService(self.db).auto_upgrade(client_id)
            return {"success": True, "points": client.points, "new_tier": new_tier}
        return {"success": False, "message": "Invalid points value"}

    async def _get_fallback_settings(self) -> dict:
        """Lee el Sistema de cobro global (hourly / continuo / reglas)."""
        keys = [
            "fallback_rate_per_hour",
            "fallback_engine",
            "fallback_refs_json",
            "fallback_rules_json",
            "fallback_after_last",
            "fallback_min_charge",
            "fallback_round_mode",
            "fallback_round_step",
            "tolerance_minutes",
        ]
        q = await self.db.execute(select(SystemConfig).where(SystemConfig.key.in_(keys)))
        values = {row.key: (row.value or "") for row in q.scalars().all()}
        from backend.services.pricing import normalize_round_mode, parse_refs, parse_rules

        refs = parse_refs(values.get("fallback_refs_json"))
        rules, after_last = parse_rules(values.get("fallback_rules_json"))
        configured_after = str(values.get("fallback_after_last") or "").strip().lower()
        if configured_after in {"last_rate", "repeat", "final_rule", "stop"}:
            after_last = configured_after
        engine = str(values.get("fallback_engine") or "hourly").strip().lower()
        if engine not in {"hourly", "continuous", "rules"}:
            engine = "hourly"
        try:
            rate = max(0.0, float(values.get("fallback_rate_per_hour") or 0))
        except (TypeError, ValueError):
            rate = 0.0
        try:
            tolerance = max(0, int(values.get("tolerance_minutes") or 0))
        except (TypeError, ValueError):
            tolerance = 0
        try:
            min_charge = max(0.0, float(values.get("fallback_min_charge") or 0))
        except (TypeError, ValueError):
            min_charge = 0.0
        try:
            round_step = max(0.0, float(values.get("fallback_round_step") or 0))
        except (TypeError, ValueError):
            round_step = 0.0
        return {
            "engine": engine,
            "refs": refs,
            "rules": rules,
            "after_last": after_last,
            "rate": rate,
            "tolerance": tolerance,
            "min_charge": min_charge,
            "round_mode": normalize_round_mode(values.get("fallback_round_mode")),
            "round_step": round_step,
        }

    async def get_fallback_pricing_config(self) -> dict | None:
        """Config del Sistema de cobro global para snapshot en la sesión."""
        settings = await self._get_fallback_settings()
        if settings["engine"] == "rules" and settings["rules"]:
            rules_payload = []
            for rule in settings["rules"]:
                minutes = rule["minutes"]
                minutes_value = int(minutes) if minutes == minutes.to_integral_value() else float(minutes)
                rules_payload.append(
                    {
                        "type": rule["type"],
                        "minutes": minutes_value,
                        "amount": str(rule["amount"]),
                    }
                )
            pricing_json = json.dumps(
                {"rules": rules_payload, "after_last": settings["after_last"]},
                ensure_ascii=False,
            )
            return {
                "tariff_id": None,
                "name": "Sistema de cobro global (reglas)",
                "engine": "rules",
                "pricing_json": pricing_json,
                "min_charge": str(settings["min_charge"]),
                "tolerance_minutes": settings["tolerance"],
                "round_mode": settings["round_mode"],
                "round_step": str(settings["round_step"]),
                "price_per_hour": 0.0,
                "group_id": None,
                "reason": "global_fallback",
            }
        if settings["engine"] == "continuous" and settings["refs"]:
            refs_payload = []
            for ref in settings["refs"]:
                minutes = ref["minutes"]
                minutes_value = int(minutes) if minutes == minutes.to_integral_value() else float(minutes)
                refs_payload.append({"minutes": minutes_value, "price": str(ref["price"])})
            return {
                "tariff_id": None,
                "name": "Sistema de cobro global (continuo)",
                "engine": "continuous",
                "pricing_json": json.dumps({"refs": refs_payload}, ensure_ascii=False),
                "min_charge": str(settings["min_charge"]),
                "tolerance_minutes": settings["tolerance"],
                "round_mode": settings["round_mode"],
                "round_step": str(settings["round_step"]),
                "price_per_hour": 0.0,
                "group_id": None,
                "reason": "global_fallback",
            }
        if settings["rate"] > 0:
            return {
                "tariff_id": None,
                "name": "Sistema de cobro global (hora)",
                "engine": "hourly",
                "pricing_json": "",
                "min_charge": str(settings["min_charge"]),
                "tolerance_minutes": settings["tolerance"],
                "round_mode": settings["round_mode"],
                "round_step": str(settings["round_step"]),
                "price_per_hour": settings["rate"],
                "group_id": None,
                "reason": "global_fallback",
            }
        return None

    async def get_station_pricing_config(
        self, station_id: int, client_tier: str = "bronze", at=None
    ) -> dict | None:
        """Precio aplicable a una estación con la jerarquía real de sesiones.

        Tarifa especial de PC > cliente/miembro > horario > grupo > Sistema de
        cobro global; si no hay nada, usa el rate de la estación.
        """
        from backend.services.pricing import TariffScheduleService

        snapshot = await TariffScheduleService(self.db).resolve(
            station_id=station_id, client_tier=client_tier, at=at
        )
        if snapshot:
            return snapshot
        fallback = await self.get_fallback_pricing_config()
        if fallback:
            return fallback
        settings = await self._get_fallback_settings()
        rate = await self.get_tariff_rate_for_station(station_id, client_tier)
        return {
            "tariff_id": None,
            "name": "Rate de la estación",
            "engine": "hourly",
            "pricing_json": "",
            "min_charge": "0",
            "tolerance_minutes": settings["tolerance"],
            "round_mode": "none",
            "round_step": "0",
            "price_per_hour": rate,
            "group_id": None,
            "reason": "station_rate",
        }

    async def get_tariff_rate_for_station(
        self, station_id: int, client_tier: str = "bronze"
    ) -> float:
        """Return the best applicable hour-equivalent rate for a station+tier.

        Si no hay tarifa ni precio de grupo, usa el Sistema de cobro global:
        hourly (`fallback_rate_per_hour`), continuous (refs) o rules (hasta/cada);
        el snapshot de la sesión es el que aplica la curva/reglas exactas.
        """
        from backend.models.models import StationGroupAssignment, Tariff, StationGroup

        settings = await self._get_fallback_settings()

        async def _station_or_global_rate() -> float:
            from backend.models.models import Station as _Station

            station = await self.db.get(_Station, station_id)
            station_rate = float(station.rate_per_hour or 0.0) if station else 0.0
            if settings["engine"] == "rules" and settings["rules"]:
                from backend.services.pricing import RuleBasedPricingEngine

                amount_60, _, _ = RuleBasedPricingEngine.compute(
                    settings["rules"], settings["after_last"], Decimal(60)
                )
                return float(amount_60)
            if settings["engine"] == "continuous" and settings["refs"]:
                # Referencia a 60 min para panel/limite; el cobro real usa la curva.
                from backend.services.pricing import ContinuousPricingEngine

                amount_60, _, _ = ContinuousPricingEngine.compute(settings["refs"], Decimal(60))
                return float(amount_60)
            if settings["rate"] > 0:
                return settings["rate"]
            return station_rate if station_rate > 0 else 1500.0

        station = await self.db.get(Station, station_id)
        group_id = getattr(station, "group_id", None) if station else None
        if group_id is None:
            asgn_q = await self.db.execute(
                select(StationGroupAssignment).where(
                    StationGroupAssignment.station_id == station_id
                )
            )
            asgn = asgn_q.scalar_one_or_none()
            group_id = asgn.group_id if asgn else None
        if group_id is None:
            return await _station_or_global_rate()

        # Find best tariff in the group matching tier and current hour
        from datetime import datetime as dt

        now = dt.now()
        dow = now.weekday()  # 0=Mon … 6=Sun
        hour = now.hour

        tariff_q = await self.db.execute(
            select(Tariff)
            .where(
                Tariff.group_id == group_id,
                Tariff.is_active == True,
            )
            .order_by(Tariff.priority.desc())
        )
        tariffs = tariff_q.scalars().all()
        best = None
        for t in tariffs:
            # tier filter
            if t.client_tier and t.client_tier != client_tier:
                continue
            # day filter
            if t.day_of_week is not None and t.day_of_week != dow:
                continue
            # hour filter
            if t.start_hour is not None and t.end_hour is not None:
                if not (t.start_hour <= hour < t.end_hour):
                    continue
            best = t
            break
        if best:
            return float(best.price_per_hour or 0.0)
        # Sin tarifa aplicable: respaldo global o rate de la estación.
        return await _station_or_global_rate()

    async def get_client_benefits(self, client_id: int) -> dict:
        """Return tier info + accessible promotions + accessible rewards for a client."""
        from sqlalchemy import or_

        client = await self.get_by_id(client_id)
        if not client:
            return {}
        tier_val = (
            client.tier.value if hasattr(client.tier, "value") else str(client.tier)
        )
        TIER_ORDER = ["bronze", "silver", "gold", "platinum", "diamond"]
        tier_rank = TIER_ORDER.index(tier_val) if tier_val in TIER_ORDER else 0

        # Get tier config
        tier_svc = TierService(self.db)
        tiers = await tier_svc.get_all()
        tier_cfg = next((t for t in tiers if t.tier == tier_val), None)

        # Get accessible promotions (min_tier <= client tier OR null)
        from datetime import datetime, timezone as tz2

        now = datetime.now(tz2.utc)
        promo_q = await self.db.execute(
            select(Promotion).where(
                Promotion.is_active == True,
                or_(Promotion.starts_at == None, Promotion.starts_at <= now),
                or_(Promotion.ends_at == None, Promotion.ends_at >= now),
            )
        )
        all_promos = promo_q.scalars().all()
        promos = []
        for p in all_promos:
            mt = p.min_tier
            if mt:
                mt_rank = TIER_ORDER.index(mt) if mt in TIER_ORDER else 0
                if tier_rank < mt_rank:
                    continue
            promos.append(
                {
                    "id": p.id,
                    "title": p.title,
                    "discount_percent": p.discount_percent,
                    "bonus_minutes": p.bonus_minutes,
                    "bonus_balance": p.bonus_balance,
                    "min_tier": p.min_tier,
                }
            )

        # Get accessible rewards
        reward_q = await self.db.execute(select(Reward).where(Reward.is_active == True))
        all_rewards = reward_q.scalars().all()
        rewards = []
        can_redeem_products = tier_cfg.can_redeem_products if tier_cfg else False
        for r in all_rewards:
            mt = r.min_tier
            if mt:
                mt_rank = TIER_ORDER.index(mt) if mt in TIER_ORDER else 0
                if tier_rank < mt_rank:
                    continue
            rewards.append(
                {
                    "id": r.id,
                    "name": r.name,
                    "points_cost": r.points_cost,
                    "stock": r.stock,
                    "min_tier": r.min_tier,
                    "can_afford": (client.points or 0) >= r.points_cost,
                    "buyable_with_points": can_redeem_products,
                }
            )

        return {
            "client_id": client_id,
            "tier": tier_val,
            "points": client.points or 0,
            "balance": float(client.balance or 0),
            "tier_config": {
                "discount_percent": tier_cfg.discount_percent if tier_cfg else 0,
                "points_multiplier": tier_cfg.points_multiplier if tier_cfg else 1.0,
                "can_redeem_products": can_redeem_products,
            }
            if tier_cfg
            else None,
            "promotions": promos,
            "rewards": rewards,
        }

    # Fields that can legitimately be set to None (to clear them)
    _NULLABLE_FIELDS = {"membership_expires_at", "avatar_path", "full_name", "email", "phone", "pin"}

    async def update(self, client_id: int, **kwargs):
        client = await self.get_by_id(client_id)
        if client:
            for key, value in kwargs.items():
                if hasattr(client, key):
                    if value is not None or key in self._NULLABLE_FIELDS:
                        setattr(client, key, value)
            await self.db.commit()
            await self.db.refresh(client)
        return client

    async def delete(self, client_id: int):
        client = await self.get_by_id(client_id)
        if client:
            client.is_active = False
            await self.db.commit()
        return client

    async def get_member_history(self, client_id: int):
        client = await self.get_by_id(client_id)
        if not client:
            return None

        history = []

        # ── Sessions ──────────────────────────────────────────────────────────
        session_rows = await self.db.execute(
            select(Session, Station.name)
            .join(Station, Session.station_id == Station.id, isouter=True)
            .where(Session.client_id == client_id)
            .order_by(Session.started_at.desc())
        )
        for session, station_name in session_rows.all():
            terminal_name = station_name or f"PC{session.station_id}"
            rate = float(session.rate_per_hour or 0.0)
            cost = float(session.total_cost or 0.0)

            # Compute duration string
            duration_str = ""
            if session.started_at and session.ended_at:
                from datetime import timezone as _tz
                s = session.started_at.replace(tzinfo=None) if session.started_at.tzinfo else session.started_at
                e = session.ended_at.replace(tzinfo=None) if session.ended_at.tzinfo else session.ended_at
                secs = max(0, int((e - s).total_seconds()))
                h, rem = divmod(secs, 3600)
                m = rem // 60
                duration_str = f"{h}h {m:02d}m" if h > 0 else f"{m}m"

            if session.started_at:
                rate_info = f" · ${rate:,.0f}/h" if rate > 0 else ""
                history.append({
                    "timestamp": session.started_at.isoformat(),
                    "amount": 0.0,
                    "terminal_name": terminal_name,
                    "comment": f"Sesión iniciada{rate_info}",
                    "kind": "session_start",
                })
            if session.ended_at:
                parts = ["Sesión cerrada"]
                if duration_str:
                    parts.append(duration_str)
                if cost > 0:
                    parts.append(f"${cost:,.2f} cobrado")
                history.append({
                    "timestamp": session.ended_at.isoformat(),
                    "amount": -cost,
                    "terminal_name": terminal_name,
                    "comment": " · ".join(parts),
                    "kind": "session_end",
                })

        # ── Transactions ──────────────────────────────────────────────────────
        tx_rows = await self.db.execute(
            select(Transaction)
            .where(Transaction.client_id == client_id)
            .order_by(Transaction.created_at.desc())
        )
        for tx in tx_rows.scalars().all():
            # Skip session billing — already covered by the session_end entry above
            if tx.session_id:
                continue

            raw = (tx.description or "").strip()
            desc = raw.lower()
            amount = float(tx.amount or 0.0)

            if "balance top-up" in desc:
                comment = f"Depósito de saldo"
                kind = "deposit"
            elif "transferencia de saldo a" in desc:
                who = raw.split("@")[-1] if "@" in raw else ""
                comment = f"Transferencia enviada{'  →  @' + who if who else ''}"
                kind = "transfer_out"
            elif "transferencia de saldo de" in desc:
                who = raw.split("@")[-1] if "@" in raw else ""
                comment = f"Transferencia recibida{'  ←  @' + who if who else ''}"
                kind = "transfer_in"
            elif "transferencia de" in desc and "pts" in desc:
                comment = raw
                kind = "transfer_pts_out" if " a @" in desc else "transfer_pts_in"
            elif "bonus" in desc:
                comment = raw or "Bonus aplicado"
                kind = "bonus"
            elif "point" in desc or "pts" in desc or "puntos" in desc:
                comment = raw or "Movimiento de puntos"
                kind = "points"
            elif "redeem" in desc or "canje" in desc:
                comment = raw or "Canje de puntos"
                kind = "redeem"
            else:
                comment = raw or "Movimiento manual"
                kind = "transaction"

            history.append({
                "timestamp": tx.created_at.isoformat() if tx.created_at else "",
                "amount": amount,
                "terminal_name": "-",
                "comment": comment,
                "kind": kind,
            })

        history.sort(key=lambda item: item.get("timestamp") or "", reverse=True)

        # Running balance from present backwards
        running_balance = float(client.balance or 0.0)
        enriched = []
        for item in history:
            amount = float(item.get("amount") or 0.0)
            enriched.append({**item, "subtotal": round(running_balance, 2)})
            running_balance = round(running_balance - amount, 2)

        return enriched


class PromotionService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_all(self):
        q = await self.db.execute(
            select(Promotion).order_by(Promotion.created_at.desc())
        )
        return q.scalars().all()

    async def get_active(self):
        from sqlalchemy import or_

        now = datetime.now(timezone.utc)
        q = await self.db.execute(
            select(Promotion)
            .where(
                and_(
                    Promotion.is_active == True,
                    or_(Promotion.starts_at == None, Promotion.starts_at <= now),
                    or_(Promotion.ends_at == None, Promotion.ends_at >= now),
                )
            )
            .order_by(Promotion.created_at.desc())
        )
        return q.scalars().all()

    async def create(self, **kwargs):
        promo = Promotion(**kwargs)
        self.db.add(promo)
        await self.db.commit()
        await self.db.refresh(promo)
        return promo

    async def update(self, promo_id: int, **kwargs):
        q = await self.db.execute(select(Promotion).where(Promotion.id == promo_id))
        promo = q.scalar_one_or_none()
        if not promo:
            return None
        for key, value in kwargs.items():
            if hasattr(promo, key):
                setattr(promo, key, value)
        await self.db.commit()
        await self.db.refresh(promo)
        return promo

    async def delete(self, promo_id: int):
        from sqlalchemy import delete as sql_delete

        await self.db.execute(sql_delete(Promotion).where(Promotion.id == promo_id))
        await self.db.commit()


class RewardService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_all(self):
        q = await self.db.execute(select(Reward).order_by(Reward.created_at.desc()))
        return q.scalars().all()

    async def get_active(self):
        q = await self.db.execute(
            select(Reward)
            .where(Reward.is_active == True)
            .order_by(Reward.created_at.desc())
        )
        return q.scalars().all()

    async def create(self, **kwargs):
        reward = Reward(**kwargs)
        self.db.add(reward)
        await self.db.commit()
        await self.db.refresh(reward)
        return reward

    async def update(self, reward_id: int, **kwargs):
        q = await self.db.execute(select(Reward).where(Reward.id == reward_id))
        reward = q.scalar_one_or_none()
        if not reward:
            return None
        for key, value in kwargs.items():
            if hasattr(reward, key):
                setattr(reward, key, value)
        await self.db.commit()
        await self.db.refresh(reward)
        return reward

    async def delete(self, reward_id: int):
        from sqlalchemy import delete as sql_delete

        await self.db.execute(sql_delete(Reward).where(Reward.id == reward_id))
        await self.db.commit()


# ── Tier config service ────────────────────────────────────────────────────────
class TierService:
    """Manages client tier configuration and auto-upgrade logic."""

    # Default thresholds (points needed to reach each tier)
    DEFAULT_TIERS = [
        {
            "tier": "bronze",
            "min_points": 0,
            "discount_percent": 0.0,
            "points_multiplier": 1.0,
            "label": "Bronce",
        },
        {
            "tier": "silver",
            "min_points": 500,
            "discount_percent": 3.0,
            "points_multiplier": 1.2,
            "label": "Plata",
        },
        {
            "tier": "gold",
            "min_points": 2000,
            "discount_percent": 7.0,
            "points_multiplier": 1.5,
            "label": "Oro",
        },
        {
            "tier": "platinum",
            "min_points": 5000,
            "discount_percent": 12.0,
            "points_multiplier": 2.0,
            "label": "Platino",
        },
        {
            "tier": "diamond",
            "min_points": 15000,
            "discount_percent": 20.0,
            "points_multiplier": 3.0,
            "label": "Diamante",
        },
    ]

    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_all(self) -> list:
        q = await self.db.execute(select(TierConfig).order_by(TierConfig.min_points))
        rows = q.scalars().all()
        if not rows:
            await self._seed_defaults()
            q = await self.db.execute(
                select(TierConfig).order_by(TierConfig.min_points)
            )
            rows = q.scalars().all()
        return rows

    async def _seed_defaults(self):
        for d in self.DEFAULT_TIERS:
            self.db.add(TierConfig(**d))
        await self.db.commit()

    async def upsert(self, tier: str, **kwargs) -> TierConfig:
        q = await self.db.execute(select(TierConfig).where(TierConfig.tier == tier))
        obj = q.scalar_one_or_none()
        if obj:
            for k, v in kwargs.items():
                if hasattr(obj, k):
                    setattr(obj, k, v)
        else:
            obj = TierConfig(tier=tier, **kwargs)
            self.db.add(obj)
        await self.db.commit()
        await self.db.refresh(obj)
        return obj

    async def get_for_points(self, points: int) -> str:
        """Return the highest tier the client qualifies for based on points."""
        q = await self.db.execute(
            select(TierConfig)
            .where(TierConfig.min_points <= points)
            .order_by(TierConfig.min_points.desc())
        )
        best = q.scalars().first()
        return best.tier if best else "bronze"

    async def auto_upgrade(self, client_id: int) -> str | None:
        """Check and apply tier upgrade for a client. Returns new tier or None."""
        q = await self.db.execute(select(Client).where(Client.id == client_id))
        client = q.scalar_one_or_none()
        if not client:
            return None
        new_tier = await self.get_for_points(client.points or 0)
        current = (
            client.tier.value if hasattr(client.tier, "value") else str(client.tier)
        )
        if new_tier != current:
            client.tier = new_tier
            await self.db.commit()
            return new_tier
        return None
