"""Motor de tarifas profesional (Decimal) y selección de tarifa.

Dos motores de precio además del legacy por hora:

- **continuous**: referencias `{"minutes":30,"price":"15.00"}`; interpolación
  lineal entre referencias y extrapolación con la tasa del último intervalo.
- **rules**: `{"rules":[{"type":"hasta","minutes":30,"amount":"2.00"},...],
  "after_last":"repeat"|"last_rate"|"stop"|"final_rule"}`; "hasta" es precio
  acumulado del tramo, "cada" es `ceil(minutos/minutos_regla)*importe`.

Todo el dinero se calcula con `Decimal`; nunca se redondea por minuto, sólo al
final con `round_mode` ("none"|"up"|"down"|"nearest") y `round_step` (ej. 0.25).

`TariffScheduleService` resuelve qué tarifa aplica a una estación/cliente/hora
con la jerarquía: (1) especial de PC, (2) cliente/miembro, (3) horario,
(4) grupo; desempate determinista por prioridad (desc) y menor id.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.models.models import Client, Station, StationGroup, StationGroupAssignment, Tariff

CENT = Decimal("0.01")
ZERO = Decimal("0")
VALID_ENGINES = {"continuous", "rules", "hourly"}
_ROUND_MODES = {"none", "up", "down", "nearest"}
_AFTER_LAST = {"repeat", "last_rate", "stop", "final_rule"}


# ── Helpers Decimal / JSON ────────────────────────────────────────────────────


def to_decimal(value: Any, default: str | int | Decimal = "0") -> Decimal:
    if isinstance(value, Decimal):
        return value
    if value is None or value == "":
        return Decimal(str(default))
    try:
        return Decimal(str(value).strip())
    except (InvalidOperation, TypeError, ValueError):
        return Decimal(str(default))


def round_decimal(value: Decimal) -> Decimal:
    """Redondea a centavos (sólo para presentación/persistencia final)."""
    return to_decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


def normalize_engine(value: Any) -> str:
    engine = str(value or "hourly").strip().lower()
    return engine if engine in VALID_ENGINES else "hourly"


def normalize_round_mode(value: Any) -> str:
    mode = str(value or "none").strip().lower()
    return mode if mode in _ROUND_MODES else "none"


def _parse_json(raw: Any) -> Any:
    if raw is None or raw == "":
        return None
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(str(raw))
    except (TypeError, ValueError):
        return None


def round_amount(amount: Decimal, mode: Any, step: Any) -> tuple[Decimal, Decimal]:
    """Aplica redondeo final. Devuelve (importe_redondeado, delta_aplicado)."""
    value = to_decimal(amount)
    rounding = normalize_round_mode(mode)
    step_value = to_decimal(step)
    if rounding == "none" or step_value <= 0:
        rounded = round_decimal(value)
        return rounded, rounded - value
    ratio = value / step_value
    if rounding == "up":
        units = ratio.to_integral_value(rounding=ROUND_CEILING)
    elif rounding == "down":
        units = ratio.to_integral_value(rounding=ROUND_FLOOR)
    else:  # nearest
        units = ratio.to_integral_value(rounding=ROUND_HALF_UP)
    rounded = round_decimal(units * step_value)
    return rounded, rounded - value


def parse_refs(raw: Any) -> list[dict]:
    """Normaliza referencias continuas; ordena, sin duplicados, precios >= 0."""
    data = _parse_json(raw)
    if isinstance(data, dict):
        data = data.get("refs") or data.get("references") or []
    if not isinstance(data, list):
        return []
    refs = []
    seen = set()
    for item in data:
        if not isinstance(item, dict):
            continue
        minutes = to_decimal(item.get("minutes") or item.get("min") or item.get("m"))
        price = to_decimal(item.get("price") if "price" in item else item.get("amount"))
        if minutes <= 0 or price < 0:
            continue
        key = minutes.normalize()
        if key in seen:
            continue
        seen.add(key)
        refs.append({"minutes": minutes, "price": price})
    refs.sort(key=lambda ref: ref["minutes"])
    return refs


def parse_rules(raw: Any) -> tuple[list[dict], str]:
    """Normaliza reglas ("hasta"/"cada") y la política `after_last`."""
    data = _parse_json(raw)
    after_last = "last_rate"
    if isinstance(data, dict):
        after_last = str(data.get("after_last") or "last_rate").strip().lower()
        rules_raw = data.get("rules") or data.get("tiers") or []
    else:
        rules_raw = data
    if after_last not in _AFTER_LAST:
        after_last = "last_rate"
    rules = []
    if isinstance(rules_raw, list):
        for item in rules_raw:
            if not isinstance(item, dict):
                continue
            rule_type = str(item.get("type") or "").strip().lower()
            if rule_type not in {"hasta", "cada"}:
                continue
            minutes = to_decimal(item.get("minutes"))
            amount = to_decimal(item.get("amount") if "amount" in item else item.get("price"))
            if minutes <= 0 or amount < 0:
                continue
            rules.append({"type": rule_type, "minutes": minutes, "amount": amount})
    rules.sort(key=lambda rule: (rule["type"] != "cada", rule["minutes"]))
    return rules, after_last


def parse_legacy_rules(raw: Any) -> list[dict]:
    """Normaliza las reglas del motor histórico (lista o {"rules": [...]}).

    A diferencia de ``parse_rules`` (motor profesional) conserva el orden de
    entrada: la primera regla "cada" manda, igual que en el motor legacy.
    """
    data = _parse_json(raw)
    if isinstance(data, dict):
        data = data.get("rules") or data.get("tiers") or []
    if not isinstance(data, list):
        return []
    rules: list[dict] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        rule_type = str(item.get("type") or "").strip().lower()
        if rule_type not in {"cada", "hasta"}:
            continue
        minutes = to_decimal(item.get("minutes"))
        amount = to_decimal(item.get("amount") if "amount" in item else item.get("price"))
        if minutes <= 0 or amount < 0:
            continue
        rules.append({"type": rule_type, "minutes": minutes, "amount": amount})
    return rules


# ── Motores ───────────────────────────────────────────────────────────────────


class ContinuousPricingEngine:
    """Interpolación lineal entre referencias de minutos→precio."""

    name = "continuous"

    @classmethod
    def compute(cls, refs: list[dict], minutes: Decimal) -> tuple[Decimal, list, str]:
        total = max(ZERO, to_decimal(minutes))
        if total <= 0 or not refs:
            return ZERO, [], "continuous"
        if total <= refs[0]["minutes"]:
            amount = refs[0]["price"] * total / refs[0]["minutes"]
            breakdown = [{
                "kind": "continuous",
                "from_minutes": "0",
                "to_minutes": str(total),
                "rate_per_hour": str(round_decimal(refs[0]["price"] * Decimal(60) / refs[0]["minutes"])),
                "amount": str(round_decimal(amount)),
            }]
            return amount, breakdown, "continuous:first_ref"
        for index in range(1, len(refs)):
            previous = refs[index - 1]
            current = refs[index]
            if total <= current["minutes"]:
                span = current["minutes"] - previous["minutes"]
                amount = previous["price"] + (total - previous["minutes"]) * (current["price"] - previous["price"]) / span
                breakdown = [{
                    "kind": "continuous",
                    "from_minutes": str(previous["minutes"]),
                    "to_minutes": str(total),
                    "amount": str(round_decimal(amount)),
                    "rule": f"continuo:{previous['minutes']}->{current['minutes']}",
                }]
                return amount, breakdown, f"continuous:{current['minutes']}"
        last = refs[-1]
        if len(refs) >= 2:
            previous = refs[-2]
            span = last["minutes"] - previous["minutes"]
            rate = (last["price"] - previous["price"]) / span if span > 0 else last["price"] / last["minutes"]
        else:
            rate = last["price"] / last["minutes"]
        amount = last["price"] + (total - last["minutes"]) * rate
        breakdown = [{
            "kind": "continuous",
            "from_minutes": str(last["minutes"]),
            "to_minutes": str(total),
            "amount": str(round_decimal(amount)),
            "rule": "extrapolación con tasa del último intervalo",
        }]
        return amount, breakdown, "continuous:extrapolated"


class RuleBasedPricingEngine:
    """Reglas Hasta (acumulado) y Cada (bloques)."""

    name = "rules"

    @classmethod
    def compute(cls, rules: list[dict], after_last: str, minutes: Decimal) -> tuple[Decimal, list, str]:
        total = max(ZERO, to_decimal(minutes))
        if total <= 0 or not rules:
            return ZERO, [], "rules"
        per_block = [rule for rule in rules if rule["type"] == "cada"]
        if per_block:
            rule = per_block[0]
            blocks = int((total / rule["minutes"]).to_integral_value(rounding=ROUND_CEILING))
            amount = to_decimal(blocks) * rule["amount"]
            breakdown = [{
                "kind": "cada",
                "minutes": str(total),
                "block_minutes": str(rule["minutes"]),
                "blocks": blocks,
                "amount": str(round_decimal(amount)),
            }]
            return amount, breakdown, f"cada:{rule['minutes']}"

        tiers = sorted([rule for rule in rules if rule["type"] == "hasta"], key=lambda rule: rule["minutes"])
        if not tiers:
            return ZERO, [], "rules"
        for tier in tiers:
            if total <= tier["minutes"]:
                breakdown = [{
                    "kind": "hasta",
                    "minutes": str(total),
                    "tier_minutes": str(tier["minutes"]),
                    "amount": str(round_decimal(tier["amount"])),
                }]
                return tier["amount"], breakdown, f"hasta:{tier['minutes']}"

        last = tiers[-1]
        previous = tiers[-2] if len(tiers) >= 2 else None
        mode = after_last if after_last in _AFTER_LAST else "last_rate"
        if mode == "stop":
            amount = last["amount"]
            rule_used = f"hasta:{last['minutes']}:stop"
        elif mode == "last_rate":
            # El último tramo queda como tope de la tarifa (no se cobra de más).
            amount = last["amount"]
            rule_used = "hasta:last_rate"
        elif mode == "final_rule":
            # La última regla actúa como bloque fijo para el excedente.
            blocks = int(((total - last["minutes"]) / last["minutes"]).to_integral_value(rounding=ROUND_CEILING))
            amount = last["amount"] + to_decimal(blocks) * last["amount"]
            rule_used = "hasta:final_rule"
        else:  # repeat: repite el esquema del último tramo como bloque
            blocks = int(((total - last["minutes"]) / last["minutes"]).to_integral_value(rounding=ROUND_CEILING))
            amount = last["amount"] + to_decimal(blocks) * last["amount"]
            rule_used = "hasta:repeat"
        breakdown = [{
            "kind": "hasta",
            "minutes": str(total),
            "tier_minutes": str(last["minutes"]),
            "after_last": mode,
            "amount": str(round_decimal(amount)),
        }]
        return amount, breakdown, rule_used


class LegacyRulesEngine:
    """Motor por reglas histórico (CyberPlanet) en Decimal.

    Reemplaza la fórmula en floats de ``billing.total_for_rules``. Mantiene la
    misma semántica: la primera regla "cada" manda; si no, se usan los tramos
    "hasta" con un ciclo opcional; al final se aplica el mínimo.
    """

    name = "rules_legacy"

    @classmethod
    def compute(
        cls,
        rules: list[dict],
        seconds: int,
        *,
        cycle_minutes: int = 0,
        minimum_charge: Decimal = ZERO,
    ) -> tuple[Decimal, list, str]:
        billable = max(0, int(seconds))
        if billable <= 0 or not rules:
            return ZERO, [], "rules_legacy:empty"

        first = rules[0]
        if first["type"] == "cada":
            block_seconds = max(Decimal(1), to_decimal(first["minutes"]) * 60)
            blocks = int((to_decimal(billable) / block_seconds).to_integral_value(rounding=ROUND_CEILING))
            amount = to_decimal(blocks) * to_decimal(first["amount"])
            rule_used = f"rules_legacy:cada:{first['minutes']}"
            breakdown = [{
                "kind": "cada",
                "minutes": str(to_decimal(billable) / 60),
                "block_minutes": str(first["minutes"]),
                "blocks": blocks,
                "amount": str(round_decimal(amount)),
            }]
        else:
            tiers = sorted(
                (rule for rule in rules if rule["type"] == "hasta"),
                key=lambda rule: to_decimal(rule["minutes"]),
            )
            if not tiers:
                return ZERO, [], "rules_legacy:no_tiers"

            def tier_amount(seconds_left: int) -> Decimal:
                for tier in tiers:
                    if to_decimal(tier["minutes"]) * 60 >= seconds_left:
                        return to_decimal(tier["amount"])
                return to_decimal(tiers[-1]["amount"])

            cycle = max(0, int(cycle_minutes or 0))
            if cycle > 0:
                cycle_seconds = cycle * 60
                full_cycles = billable // cycle_seconds
                remainder = billable % cycle_seconds
                amount = to_decimal(full_cycles) * to_decimal(tiers[-1]["amount"])
                if remainder > 0:
                    amount += tier_amount(remainder)
                rule_used = f"rules_legacy:hasta:ciclo{cycle}"
            else:
                amount = tier_amount(billable)
                rule_used = f"rules_legacy:hasta:{tiers[-1]['minutes']}"
            breakdown = [{
                "kind": "hasta",
                "minutes": str(to_decimal(billable) / 60),
                "tier_minutes": str(tiers[-1]["minutes"]),
                "amount": str(round_decimal(amount)),
            }]

        minimum = max(ZERO, to_decimal(minimum_charge))
        if minimum > 0 and amount < minimum:
            amount = minimum
        return amount, breakdown, rule_used


# ── Resultado y servicio ──────────────────────────────────────────────────────


@dataclass
class PricingResult:
    engine: str
    amount: Decimal
    amount_before_rounding: Decimal
    billable_seconds: int
    billable_minutes: Decimal
    free_seconds: int
    total_seconds: int
    tolerance_minutes: int
    minimum_charge: Decimal
    minimum_applied: bool
    rounding_mode: str
    rounding_step: Decimal
    rounding_applied: Decimal
    rule_used: str
    tariff_id: Optional[int] = None
    breakdown: list = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "engine": self.engine,
            "tariff_id": self.tariff_id,
            "amount": float(self.amount),
            "amount_str": str(self.amount),
            "amount_before_rounding": float(self.amount_before_rounding),
            "billable_seconds": self.billable_seconds,
            "billable_minutes": float(self.billable_minutes),
            "free_seconds": self.free_seconds,
            "free_minutes": float(to_decimal(self.free_seconds) / 60),
            "total_seconds": self.total_seconds,
            "tolerance_minutes": self.tolerance_minutes,
            "minimum_charge": float(self.minimum_charge),
            "minimum_applied": self.minimum_applied,
            "rounding_mode": self.rounding_mode,
            "rounding_step": float(self.rounding_step),
            "rounding_applied": float(self.rounding_applied),
            "rule_used": self.rule_used,
            "breakdown": self.breakdown,
        }

    # Alias en español para consumidores internos/contratos del dueño.
    @property
    def importe(self) -> Decimal:
        return self.amount

    @property
    def importe_antes_redondeo(self) -> Decimal:
        return self.amount_before_rounding

    @property
    def tiempo_facturable(self) -> Decimal:
        return self.billable_minutes

    @property
    def tiempo_gratis(self) -> Decimal:
        return to_decimal(self.free_seconds) / 60

    @property
    def carga_minima_aplicada(self) -> bool:
        return self.minimum_applied

    @property
    def redondeo_aplicado(self) -> Decimal:
        return self.rounding_applied

    @property
    def regla_usada(self) -> str:
        return self.rule_used

    @property
    def desglose(self) -> list:
        return self.breakdown


class PricingService:
    """Cálculo común de sesiones y simulador (mismo código)."""

    @classmethod
    def config_dict(cls, tariff_config: Any) -> dict:
        """Acepta un dict o una entidad Tariff y devuelve una config plana."""
        if isinstance(tariff_config, dict):
            return dict(tariff_config)
        return {
            "tariff_id": getattr(tariff_config, "id", None),
            "engine": getattr(tariff_config, "engine", "hourly"),
            "pricing_json": getattr(tariff_config, "pricing_json", None),
            "min_charge": getattr(tariff_config, "min_charge", 0),
            "minimum_charge": getattr(tariff_config, "minimum_charge", 0),
            "tolerance_minutes": getattr(tariff_config, "tolerance_minutes", 0),
            "round_mode": getattr(tariff_config, "round_mode", "none"),
            "round_step": getattr(tariff_config, "round_step", 0),
            "price_per_hour": getattr(tariff_config, "price_per_hour", 0),
            "price_per_minute": getattr(tariff_config, "price_per_minute", 0),
            "group_id": getattr(tariff_config, "group_id", None),
            "name": getattr(tariff_config, "name", ""),
        }

    @classmethod
    def compute(
        cls,
        tariff_config: Any,
        started_at: datetime,
        ends_at: datetime,
        client_tier: Optional[str] = None,
        now: Optional[datetime] = None,
    ) -> PricingResult:
        """Único punto de cálculo de importes (simulador y sesiones).

        Acepta la configuración profesional (continuous/rules/hourly), las
        reglas históricas (``rules_legacy``), el cobro por bloques, la
        tolerancia, el redondeo de tiempo, el mínimo por minutos y el
        precio fijo (``flat_rate``). Todo el dinero se calcula con Decimal.
        """
        cfg = cls.config_dict(tariff_config)
        raw_engine = str(cfg.get("engine") or cfg.get("pricing_engine") or "hourly").strip().lower()
        billing_engine = str(cfg.get("billing_engine") or "").strip().lower()
        if raw_engine == "rules_legacy" or (
            raw_engine not in {"continuous", "rules"} and billing_engine == "rules"
        ):
            engine = "rules_legacy"
        elif raw_engine in {"continuous", "rules"}:
            engine = raw_engine
        else:
            engine = "hourly"
        engine_label = "rules" if engine == "rules_legacy" else engine

        tolerance = max(0, int(cfg.get("tolerance_minutes") or 0))
        total_seconds = max(0, int((ends_at - started_at).total_seconds()))
        free_seconds = min(total_seconds, tolerance * 60)
        billable = max(0, total_seconds - tolerance * 60)
        tariff_id = cfg.get("tariff_id")

        min_prof = to_decimal(cfg.get("min_charge"))
        min_legacy = to_decimal(cfg.get("minimum_charge") or cfg.get("billing_minimum_charge"))
        min_charge = min_prof if min_prof > 0 else min_legacy
        round_mode = normalize_round_mode(cfg.get("round_mode"))
        round_step = to_decimal(cfg.get("round_step"))
        billable_minutes = to_decimal(billable) / 60

        def _result(
            *,
            amount: Decimal,
            before: Decimal,
            charged_seconds: int,
            rule_used: str,
            breakdown: list,
            minimum_charge_value: Decimal,
            minimum_applied: bool,
            rounding_mode: str,
            rounding_step: Decimal,
            rounding_applied: Decimal,
            result_engine: Optional[str] = None,
        ) -> PricingResult:
            charged_minutes = to_decimal(max(0, int(charged_seconds))) / 60
            return PricingResult(
                engine=result_engine or engine_label,
                amount=amount,
                amount_before_rounding=before,
                billable_seconds=max(0, int(charged_seconds)),
                billable_minutes=charged_minutes,
                free_seconds=free_seconds,
                total_seconds=total_seconds,
                tolerance_minutes=tolerance,
                minimum_charge=minimum_charge_value,
                minimum_applied=minimum_applied,
                rounding_mode=rounding_mode,
                rounding_step=rounding_step,
                rounding_applied=rounding_applied,
                rule_used=rule_used,
                tariff_id=tariff_id,
                breakdown=breakdown,
            )

        # Precio fijo (paquete): manda sobre el tiempo, igual que antes.
        if str(cfg.get("billing_mode") or "").strip().lower() == "flat_rate":
            amount = round_decimal(to_decimal(cfg.get("flat_rate_amount")))
            return _result(
                amount=amount, before=amount, charged_seconds=billable,
                rule_used="flat_rate", breakdown=[], minimum_charge_value=ZERO,
                minimum_applied=False, rounding_mode="none", rounding_step=ZERO,
                rounding_applied=ZERO, result_engine="flat_rate",
            )

        if billable <= 0:
            return _result(
                amount=ZERO, before=ZERO, charged_seconds=0,
                rule_used="tolerance", breakdown=[], minimum_charge_value=min_charge,
                minimum_applied=False, rounding_mode=round_mode, rounding_step=round_step,
                rounding_applied=ZERO,
            )

        pricing_data = cfg.get("pricing") if cfg.get("pricing") is not None else cfg.get("pricing_json")

        if engine == "continuous":
            refs = parse_refs(pricing_data if pricing_data is not None else cfg.get("refs"))
            if not refs:
                raise ValueError("Tarifa continua sin referencias válidas (pricing_json.refs)")
            subtotal, breakdown, rule_used = ContinuousPricingEngine.compute(refs, billable_minutes)
            charged_seconds = billable

        elif engine == "rules":
            rules, after_last = parse_rules(pricing_data if pricing_data is not None else cfg.get("rules"))
            if not rules:
                raise ValueError("Tarifa por reglas sin reglas válidas (pricing_json.rules)")
            subtotal, breakdown, rule_used = RuleBasedPricingEngine.compute(
                rules, after_last, billable_minutes
            )
            charged_seconds = billable

        elif engine == "rules_legacy":
            raw_rules = (
                cfg.get("rules")
                if cfg.get("rules") is not None
                else cfg.get("billing_rules_json")
                or pricing_data
            )
            rules = parse_legacy_rules(raw_rules)
            if not rules:
                return _result(
                    amount=ZERO, before=ZERO, charged_seconds=0,
                    rule_used="rules_legacy:no_rules", breakdown=[],
                    minimum_charge_value=min_legacy, minimum_applied=False,
                    rounding_mode="none", rounding_step=ZERO, rounding_applied=ZERO,
                )
            subtotal, breakdown, rule_used = LegacyRulesEngine.compute(
                rules,
                billable,
                cycle_minutes=max(0, int(cfg.get("billing_cycle_minutes") or 0)),
                minimum_charge=min_legacy,
            )
            amount = round_decimal(subtotal)
            return _result(
                amount=amount,
                before=subtotal,
                charged_seconds=billable,
                rule_used=rule_used,
                breakdown=breakdown,
                minimum_charge_value=min_legacy,
                minimum_applied=bool(min_legacy > 0 and amount == round_decimal(min_legacy)),
                rounding_mode="none",
                rounding_step=ZERO,
                rounding_applied=ZERO,
                result_engine="rules",
            )

        else:  # hourly (incluye el motor matriz retirado: cae a por hora)
            rate = to_decimal(cfg.get("price_per_hour") or cfg.get("rate_per_hour"))
            if rate <= 0:
                return _result(
                    amount=ZERO, before=ZERO, charged_seconds=0,
                    rule_used="hourly:no_rate", breakdown=[],
                    minimum_charge_value=min_charge, minimum_applied=False,
                    rounding_mode=round_mode, rounding_step=round_step,
                    rounding_applied=ZERO,
                )
            block_minutes = max(0, int(cfg.get("block_minutes") or 0))
            charged_seconds = billable
            if block_minutes > 0:
                block_seconds = to_decimal(block_minutes * 60)
                blocks = int(
                    (to_decimal(billable) / block_seconds).to_integral_value(rounding=ROUND_CEILING)
                )
                charged_seconds = blocks * block_minutes * 60
                subtotal = to_decimal(blocks) * rate * (to_decimal(block_minutes) / 60)
                breakdown = [{
                    "kind": "hourly_block",
                    "rate_per_hour": str(round_decimal(rate)),
                    "block_minutes": block_minutes,
                    "blocks": blocks,
                    "amount": str(round_decimal(subtotal)),
                }]
                rule_used = f"hourly:block{block_minutes}"
            else:
                round_to = max(0, int(cfg.get("round_to_minutes") or 0))
                if round_to > 1:
                    charged_seconds = int(
                        (to_decimal(billable) / (round_to * 60)).to_integral_value(
                            rounding=ROUND_CEILING
                        )
                    ) * round_to * 60
                minimum_minutes = max(0, int(cfg.get("minimum_minutes") or 0))
                if minimum_minutes > 0:
                    charged_seconds = max(charged_seconds, minimum_minutes * 60)
                subtotal = to_decimal(charged_seconds) / 3600 * rate
                breakdown = [{
                    "kind": "hourly",
                    "rate_per_hour": str(round_decimal(rate)),
                    "minutes": str(to_decimal(charged_seconds) / 60),
                    "amount": str(round_decimal(subtotal)),
                }]
                rule_used = "hourly"
                if str(cfg.get("billing_engine") or "").strip().lower() == "matrix":
                    rule_used = "hourly:matrix_retired"

        before_rounding = subtotal
        minimum_applied = False
        if min_charge > 0 and subtotal < min_charge:
            before_rounding = min_charge
            minimum_applied = True

        amount, rounding_delta = round_amount(before_rounding, round_mode, round_step)
        return _result(
            amount=amount,
            before=before_rounding,
            charged_seconds=charged_seconds,
            rule_used=rule_used,
            breakdown=breakdown,
            minimum_charge_value=min_charge,
            minimum_applied=minimum_applied,
            rounding_mode=round_mode,
            rounding_step=round_step,
            rounding_applied=rounding_delta,
        )

    @classmethod
    def compute_session(
        cls, session, seconds: Optional[int] = None, now: Optional[datetime] = None
    ) -> PricingResult:
        """Precio de una sesión usando el snapshot guardado al iniciarla.

        Es el único camino de cobro de sesiones: ``billing.total_for_elapsed``
        y ``crud._compute_session_total`` terminan acá.
        """
        started_at = getattr(session, "started_at", None) or datetime.now(timezone.utc)
        if isinstance(started_at, datetime) and started_at.tzinfo is None:
            started_at = started_at.replace(tzinfo=timezone.utc)
        total_seconds = (
            int(seconds) if seconds is not None
            else int(getattr(session, "total_seconds", 0) or 0)
        )
        total_seconds = max(0, total_seconds)
        ends_at = started_at + timedelta(seconds=total_seconds)

        pricing_engine = str(getattr(session, "pricing_engine", "") or "").strip().lower()
        billing_engine = str(getattr(session, "billing_engine", "") or "hourly").strip().lower()
        cfg = {
            "tariff_id": getattr(session, "tariff_id", None),
            "tolerance_minutes": int(getattr(session, "tolerance_minutes", 0) or 0),
            "price_per_hour": getattr(session, "rate_per_hour", 0),
            "block_minutes": int(getattr(session, "billing_block_minutes", 0) or 0),
            "round_to_minutes": int(getattr(session, "round_to_minutes", 0) or 0),
            "minimum_minutes": int(getattr(session, "minimum_minutes", 0) or 0),
            "minimum_charge": getattr(session, "minimum_charge", 0),
            "billing_mode": getattr(session, "billing_mode", "hourly") or "hourly",
            "flat_rate_amount": getattr(session, "flat_rate_amount", 0),
            "billing_cycle_minutes": int(getattr(session, "billing_cycle_minutes", 0) or 0),
            "billing_minimum_charge": getattr(session, "billing_minimum_charge", 0),
            "billing_engine": billing_engine,
            "billing_rules_json": getattr(session, "billing_rules_json", None),
            "min_charge": getattr(session, "min_charge", 0),
            "round_mode": getattr(session, "round_mode", "none"),
            "round_step": getattr(session, "round_step", 0),
        }
        if pricing_engine in {"continuous", "rules"}:
            cfg["engine"] = pricing_engine
            cfg["pricing_json"] = getattr(session, "pricing_json", None)
            cfg["billing_engine"] = ""
        elif pricing_engine == "hourly":
            cfg["engine"] = "hourly"
            cfg["billing_engine"] = ""
        elif billing_engine == "rules" and cfg.get("billing_rules_json"):
            cfg["engine"] = "rules_legacy"
            cfg["rules"] = cfg.get("billing_rules_json")
            cfg["billing_engine"] = ""
        else:
            # Sin snapshot profesional: por hora. El motor matriz está retirado.
            cfg["engine"] = "hourly"
            cfg["billing_engine"] = ""
        try:
            return cls.compute(cfg, started_at, ends_at, now=now)
        except (ValueError, ArithmeticError):
            # Snapshot profesional viejo/corrupto: no tumbar el cobro; se cae a
            # la tarifa por hora guardada en la sesión.
            fallback = dict(cfg)
            fallback["engine"] = "hourly"
            fallback["billing_engine"] = ""
            fallback["pricing_json"] = None
            fallback["rules"] = None
            return cls.compute(fallback, started_at, ends_at, now=now)

    @classmethod
    def compute_for_session(cls, session, seconds: Optional[int] = None, now: Optional[datetime] = None) -> PricingResult:
        """Alias de compatibilidad de :meth:`compute_session`."""
        return cls.compute_session(session, seconds, now)

    @classmethod
    def preview(cls, tariff: Any, minutes: int, at: Optional[datetime] = None, client_tier: Optional[str] = None) -> PricingResult:
        start = at or datetime.now().astimezone()
        end = start + timedelta(minutes=max(0, int(minutes)))
        return cls.compute(tariff, start, end, client_tier=client_tier)


# ── Selección de tarifa por jerarquía ────────────────────────────────────────


class TariffScheduleService:
    """Resuelve la tarifa aplicable a una estación/cliente/horario."""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def resolve(
        self,
        *,
        station_id: Optional[int] = None,
        group_id: Optional[int] = None,
        client_tier: Optional[str] = None,
        client_id: Optional[int] = None,
        is_member: Optional[bool] = None,
        at: Optional[datetime] = None,
    ) -> Optional[dict]:
        if group_id is None and station_id is not None:
            group_id = await self._station_group_id(station_id)
        local_at = at or datetime.now().astimezone()
        if local_at.tzinfo is None:
            local_at = local_at.astimezone()

        rows = (await self.db.execute(select(Tariff))).scalars().all()
        candidates = []
        for tariff in rows:
            if not self._is_active(tariff):
                continue
            if not self._tariff_payable(tariff):
                continue  # tarifa por hora en 0 / config inválida: no se usa
            rank = self._rank(tariff, station_id, group_id, client_tier, client_id, is_member, local_at)
            if rank is None:
                continue
            candidates.append((rank, -int(getattr(tariff, "priority", 0) or 0), int(tariff.id), tariff))

        if not candidates:
            return None
        # Preferencia normal (especial PC/cliente/horario/grupo). Si ninguna
        # cubre el horario actual (rank 5) o es de otro cliente (rank 6), se elige
        # igual una tarifa del grupo de forma determinista (prioridad, luego id).
        preferred = [item for item in candidates if item[0] <= 3]
        pool = preferred or candidates
        rank, _, _, best = sorted(pool)[0]
        reason = {
            0: "station_special",
            1: "client_tier",
            2: "schedule",
            3: "group",
            5: "schedule_fallback",
            6: "group",
        }[rank]
        return self.tariff_config(best, reason=reason, client_tier=client_tier)

    @staticmethod
    def _tariff_payable(tariff: Any) -> bool:
        """Evita que una tarifa configurada en 0 tape al grupo/global."""
        engine = normalize_engine(getattr(tariff, "engine", "hourly"))
        if engine == "hourly":
            return to_decimal(getattr(tariff, "price_per_hour", 0)) > 0
        pricing_json = getattr(tariff, "pricing_json", None)
        if not pricing_json:
            return False
        if engine == "continuous":
            refs = parse_refs(pricing_json)
            return bool(refs) and any(ref["price"] > 0 for ref in refs)
        rules, _ = parse_rules(pricing_json)
        return bool(rules) and any(rule["amount"] > 0 for rule in rules)

    @staticmethod
    def tariff_config(tariff: Any, reason: str = "manual", client_tier: Optional[str] = None) -> dict:
        engine = normalize_engine(getattr(tariff, "engine", "hourly"))
        return {
            "tariff_id": getattr(tariff, "id", None),
            "name": getattr(tariff, "name", ""),
            "engine": engine,
            "pricing_json": getattr(tariff, "pricing_json", None) or "",
            "min_charge": str(getattr(tariff, "min_charge", None) or getattr(tariff, "minimum_charge", 0) or 0),
            "tolerance_minutes": int(getattr(tariff, "tolerance_minutes", 0) or 0),
            "round_mode": normalize_round_mode(getattr(tariff, "round_mode", "none")),
            "round_step": str(getattr(tariff, "round_step", 0) or 0),
            "price_per_hour": float(getattr(tariff, "price_per_hour", 0) or 0),
            "price_per_minute": float(getattr(tariff, "price_per_minute", 0) or 0),
            "group_id": getattr(tariff, "group_id", None),
            "client_tier": client_tier,
            "reason": reason,
        }

    async def _station_group_id(self, station_id: int) -> Optional[int]:
        station = await self.db.get(Station, station_id)
        group_id = getattr(station, "group_id", None) if station else None
        if group_id is not None:
            return group_id
        # Compatibilidad con bases viejas aún no migradas.
        row = (
            await self.db.execute(
                select(StationGroupAssignment).where(StationGroupAssignment.station_id == station_id)
            )
        ).scalars().first()
        return getattr(row, "group_id", None) if row else None

    @staticmethod
    def _is_active(tariff: Any) -> bool:
        active = getattr(tariff, "active", None)
        legacy = getattr(tariff, "is_active", True)
        return bool(active if active is not None else legacy) and bool(legacy)

    def _rank(self, tariff: Any, station_id, group_id, client_tier, client_id, is_member, local_at: datetime) -> Optional[int]:
        station_ref = getattr(tariff, "station_id", None)
        if station_ref is not None:
            # Tarifa especial de PC: sólo aplica a esa estación.
            return 0 if station_id is not None and int(station_ref) == int(station_id) else None
        group_match = group_id is not None and getattr(tariff, "group_id", None) == group_id
        if not group_match:
            # Una tarifa de cliente/miembro puede aplicar aunque la estación no
            # tenga grupo; si no matchea, se ignora.
            if self._has_client_restrictions(tariff) and self._client_matches(
                tariff, client_tier, client_id, is_member
            ):
                return 1
            return None
        if self._has_client_restrictions(tariff):
            if self._client_matches(tariff, client_tier, client_id, is_member):
                return 1
            # El grupo manda igual: fallback solo si no hay otra del grupo.
            return 6
        if self._has_schedule(tariff):
            # Si el horario cubre `at` gana; si no, queda como fallback
            # determinista (prioridad, luego id) antes de ir al cobro global.
            return 2 if self._schedule_matches(tariff, local_at) else 5
        return 3

    def _has_client_restrictions(self, tariff: Any) -> bool:
        if getattr(tariff, "client_tier", None):
            return True
        raw = _parse_json(getattr(tariff, "client_tiers_json", None))
        if isinstance(raw, dict):
            return bool(raw.get("tiers") or raw.get("client_tiers") or raw.get("client_ids"))
        return bool(raw)

    def _has_schedule(self, tariff: Any) -> bool:
        schedule = _parse_json(getattr(tariff, "schedule_json", None))
        if isinstance(schedule, dict) and schedule:
            if isinstance(schedule.get("periods"), list):
                return bool(schedule["periods"])
            return True
        return any(
            getattr(tariff, name, None) is not None
            for name in ("day_of_week", "start_hour", "end_hour")
        )

    def _schedule_matches(self, tariff: Any, at: datetime) -> bool:
        schedule = _parse_json(getattr(tariff, "schedule_json", None))
        if isinstance(schedule, dict) and isinstance(schedule.get("periods"), list):
            periods = schedule["periods"]
            if not periods:
                return True
            for period in periods:
                if not isinstance(period, dict):
                    continue
                days = period.get("days")
                if isinstance(days, list) and days:
                    try:
                        days_int = [int(day) for day in days]
                    except (TypeError, ValueError):
                        days_int = []
                    if days_int and at.weekday() not in days_int:
                        continue
                start = str(period.get("start") or "00:00")
                end = str(period.get("end") or "23:59")
                if self._time_in_period(at, start, end):
                    return True
            return False

        days = None
        start_hour = None
        end_hour = None
        if isinstance(schedule, dict):
            if "days" in schedule and isinstance(schedule["days"], list):
                days = [int(day) for day in schedule["days"] if str(day).isdigit() or isinstance(day, int)]
            start_hour = schedule.get("start_hour", schedule.get("from_hour"))
            end_hour = schedule.get("end_hour", schedule.get("to_hour"))
            if "start" in schedule and start_hour is None:
                start_hour = str(schedule["start"]).split(":")[0]
            if "end" in schedule and end_hour is None:
                end_hour = str(schedule["end"]).split(":")[0]
        if days is None and getattr(tariff, "day_of_week", None) is not None:
            days = [int(tariff.day_of_week)]
        if start_hour is None:
            start_hour = getattr(tariff, "start_hour", None)
        if end_hour is None:
            end_hour = getattr(tariff, "end_hour", None)

        if days is not None and at.weekday() not in days:
            return False
        if start_hour is not None and end_hour is not None:
            try:
                begin = int(start_hour)
                finish = int(end_hour)
            except (TypeError, ValueError):
                return True
            hour = at.hour
            if begin == finish:
                return True
            if begin < finish:
                return begin <= hour < finish
            return hour >= begin or hour < finish  # rango nocturno
        return True

    @staticmethod
    def _time_in_period(at: datetime, start: str, end: str) -> bool:
        def _to_minutes(value: str) -> Optional[int]:
            try:
                parts = str(value).strip().split(":")
                hour = max(0, min(23, int(parts[0])))
                minute = max(0, min(59, int(parts[1]))) if len(parts) > 1 else 0
                return hour * 60 + minute
            except (TypeError, ValueError, IndexError):
                return None

        begin = _to_minutes(start)
        finish = _to_minutes(end)
        if begin is None or finish is None:
            return True
        current = at.hour * 60 + at.minute
        if begin == finish:
            return True
        if begin < finish:
            return begin <= current < finish
        return current >= begin or current < finish

    def _client_matches(self, tariff: Any, client_tier, client_id, is_member=None) -> bool:
        raw = _parse_json(getattr(tariff, "client_tiers_json", None))
        tiers = []
        client_ids = []
        if isinstance(raw, dict):
            tiers = raw.get("tiers") or raw.get("client_tiers") or []
            client_ids = raw.get("client_ids") or []
        elif isinstance(raw, list):
            tiers = raw
        legacy_tier = getattr(tariff, "client_tier", None)
        if legacy_tier:
            tiers = list(tiers) + [legacy_tier]
        if not tiers and not client_ids:
            return False
        if client_id is not None and client_id in [int(x) for x in client_ids if str(x).isdigit()]:
            return True
        normalized_tiers = {str(tier).strip().lower() for tier in tiers}
        if client_tier and str(client_tier).lower() in normalized_tiers:
            return True
        # La UI usa "standard" (público/no miembro) y "member" (miembro registrado).
        if is_member is True and normalized_tiers & {"member", "miembro"}:
            return True
        if is_member is False and normalized_tiers & {"standard", "estandar", "estándar"}:
            return True
        return False
