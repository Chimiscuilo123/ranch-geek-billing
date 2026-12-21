"""Tests de oro del cobro: simulador y sesión usan el mismo motor.

Se ejecutan sin base de datos (PricingService es puro) con:

    cd Server
    .venv\\Scripts\\python.exe -m unittest discover -s tests -v
"""

from __future__ import annotations

import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend.services import billing  # noqa: E402
from backend.services.pricing import PricingService  # noqa: E402

START = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)


def simulate(cfg: dict, minutes: int) -> float:
    """Simulador: exactamente el mismo PricingService que usa la sesión."""
    from datetime import timedelta

    end = START + timedelta(minutes=minutes)
    return float(PricingService.compute(cfg, START, end).amount)


def session(**overrides):
    base = dict(
        started_at=START,
        total_seconds=0,
        pricing_engine=None,
        pricing_json=None,
        min_charge=0,
        round_mode="none",
        round_step=0,
        tariff_id=None,
        rate_per_hour=0.0,
        billing_engine="hourly",
        billing_rules_json=None,
        billing_cycle_minutes=0,
        billing_minimum_charge=0.0,
        billing_mode="hourly",
        flat_rate_amount=0.0,
        billing_block_minutes=0,
        tolerance_minutes=0,
        round_to_minutes=1,
        minimum_minutes=0,
        minimum_charge=0.0,
        status="active",
        ended_at=None,
        paused_at=None,
        total_paused_seconds=0,
    )
    base.update(overrides)
    return SimpleNamespace(**base)


class SimulatorSessionParity(unittest.TestCase):
    def test_professional_rules_simulator_equals_session(self):
        cfg = {
            "engine": "rules",
            "pricing": {"rules": [
                {"type": "hasta", "minutes": 30, "amount": 2},
                {"type": "hasta", "minutes": 60, "amount": 3.5},
            ], "after_last": "last_rate"},
            "min_charge": 0,
            "tolerance_minutes": 0,
            "round_mode": "none",
            "round_step": 0,
            "price_per_hour": 0,
        }
        s = session(pricing_engine="rules", pricing_json=cfg["pricing"])
        for minutes in (10, 30, 40, 60, 90):
            expected = simulate(cfg, minutes)
            got = float(PricingService.compute_session(s, minutes * 60).amount)
            self.assertAlmostEqual(got, expected, places=2, msg=f"rules {minutes} min")

    def test_hourly_simulator_equals_session(self):
        cfg = {
            "engine": "hourly",
            "price_per_hour": 2.0,
            "block_minutes": 30,
            "round_to_minutes": 0,
            "minimum_minutes": 0,
            "minimum_charge": 0,
            "min_charge": 0,
            "tolerance_minutes": 4,
            "round_mode": "none",
            "round_step": 0,
        }
        s = session(
            rate_per_hour=2.0,
            billing_block_minutes=30,
            tolerance_minutes=4,
            round_to_minutes=0,
            pricing_engine="hourly",
            min_charge=0,
            billing_minimum_charge=0,
        )
        for minutes in (2, 4, 5, 35, 61):
            expected = simulate(cfg, minutes)
            got = float(PricingService.compute_session(s, minutes * 60).amount)
            self.assertAlmostEqual(got, expected, places=2, msg=f"hourly {minutes} min")

    def test_continuous_simulator_equals_session(self):
        cfg = {
            "engine": "continuous",
            "pricing": {"refs": [
                {"minutes": 30, "price": 15},
                {"minutes": 60, "price": 20},
            ]},
            "min_charge": 0,
            "tolerance_minutes": 0,
            "round_mode": "none",
            "round_step": 0,
        }
        s = session(pricing_engine="continuous", pricing_json=cfg["pricing"])
        for minutes in (15, 30, 31, 60, 90):
            expected = simulate(cfg, minutes)
            got = float(PricingService.compute_session(s, minutes * 60).amount)
            self.assertAlmostEqual(got, expected, places=2, msg=f"continuous {minutes} min")


class GoldenAmounts(unittest.TestCase):
    def test_hourly_61_minutes_is_2_03(self):
        s = session(rate_per_hour=2.0)
        self.assertAlmostEqual(billing.total_for_elapsed(s, 61 * 60), 2.03, places=2)

    def test_tolerance_makes_short_session_free(self):
        s = session(rate_per_hour=2.0, tolerance_minutes=5)
        self.assertEqual(billing.total_for_elapsed(s, 4 * 60), 0.0)
        self.assertAlmostEqual(billing.total_for_elapsed(s, 65 * 60), 2.0, places=2)

    def test_hourly_block_charges_full_block(self):
        s = session(rate_per_hour=2.0, billing_block_minutes=30)
        self.assertAlmostEqual(billing.total_for_elapsed(s, 35 * 60), 2.0, places=2)
        self.assertAlmostEqual(billing.total_for_elapsed(s, 31 * 60), 2.0, places=2)

    def test_time_rounding_and_minimum_minutes(self):
        s = session(rate_per_hour=2.0, round_to_minutes=15)
        self.assertAlmostEqual(billing.total_for_elapsed(s, 61 * 60), 2.5, places=2)
        s2 = session(rate_per_hour=2.0, minimum_minutes=30)
        self.assertAlmostEqual(billing.total_for_elapsed(s2, 10 * 60), 1.0, places=2)

    def test_minimum_charge_and_rounding(self):
        s = session(rate_per_hour=2.0, minimum_charge=5.0)
        self.assertAlmostEqual(billing.total_for_elapsed(s, 10 * 60), 5.0, places=2)
        s2 = session(
            pricing_engine="hourly", rate_per_hour=2.0,
            min_charge=0, round_mode="up", round_step=0.5,
        )
        self.assertAlmostEqual(billing.total_for_elapsed(s2, 61 * 60), 2.5, places=2)

    def test_flat_rate(self):
        s = session(billing_mode="flat_rate", flat_rate_amount=100.0, rate_per_hour=0)
        self.assertAlmostEqual(billing.total_for_elapsed(s, 15 * 60), 100.0, places=2)

    def test_legacy_rules_cada(self):
        rules = [{"type": "cada", "minutes": 30, "amount": 1}]
        self.assertAlmostEqual(billing.total_for_rules(rules, 90 * 60), 3.0, places=2)
        s = session(billing_engine="rules", billing_rules_json=rules)
        self.assertAlmostEqual(billing.total_for_elapsed(s, 90 * 60), 3.0, places=2)

    def test_legacy_rules_hasta_and_cycle(self):
        rules = [
            {"type": "hasta", "minutes": 30, "amount": 2},
            {"type": "hasta", "minutes": 60, "amount": 3.5},
        ]
        self.assertAlmostEqual(billing.total_for_rules(rules, 40 * 60), 3.5, places=2)
        self.assertAlmostEqual(
            billing.total_for_rules(rules, 90 * 60, cycle_minutes=60), 5.5, places=2
        )
        s = session(
            billing_engine="rules", billing_rules_json=rules,
            billing_cycle_minutes=60,
        )
        self.assertAlmostEqual(billing.total_for_elapsed(s, 90 * 60), 5.5, places=2)

    def test_professional_rules_cada(self):
        rules = {"rules": [{"type": "cada", "minutes": 30, "amount": 1}]}
        self.assertAlmostEqual(
            simulate({"engine": "rules", "pricing": rules}, 90), 3.0, places=2
        )

    def test_continuous_interpolation(self):
        cfg = {"engine": "continuous", "pricing": {"refs": [
            {"minutes": 30, "price": 15}, {"minutes": 60, "price": 20},
        ]}}
        self.assertAlmostEqual(simulate(cfg, 30), 15.0, places=2)
        self.assertAlmostEqual(simulate(cfg, 60), 20.0, places=2)
        self.assertAlmostEqual(simulate(cfg, 31), 15.17, places=2)

    def test_matrix_is_retired_and_falls_back_to_hourly(self):
        s = session(
            rate_per_hour=2.0, billing_engine="matrix",
            billing_matrix_prices='[1, 2, 3, 4]',
        )
        self.assertAlmostEqual(billing.total_for_elapsed(s, 60 * 60), 2.0, places=2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
