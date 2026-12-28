from __future__ import annotations

from datetime import date
from pathlib import Path

from backend.app.planning import (
    QUICK_WIN_THRESHOLD,
    compare_strategies,
    household_monthly_surplus,
    simulate_debt_paydown,
)
from tests.conftest import auth_header, finish_password_change, login

ROOT = Path(__file__).resolve().parents[1]
START = date(2026, 1, 1)

SAMPLE_DEBTS = [
    {"id": 1, "name": "Everyday card", "balance": 380.00, "apr": 24.90, "min_payment": 25.00},
    {"id": 2, "name": "Rewards card", "balance": 1240.00, "apr": 19.90, "min_payment": 35.00},
    {"id": 3, "name": "Promo card", "balance": 460.00, "apr": 0.00, "min_payment": 40.00},
]


def _ready(client):
    login(client)
    finish_password_change(client)
    return auth_header()


def test_monthly_interest_formula_and_zero_apr():
    plan = simulate_debt_paydown(
        [{"id": 1, "name": "Card A", "balance": 1000, "apr": 12, "min_payment": 100}],
        "avalanche",
        0,
        start=START,
        max_months=2,
    )
    # Month 1 interest is 1000 * (12 / 100) / 12 = 10.00. Min pays 100, leftover 910.
    assert plan["steps"][0]["total_interest"] == 10.0
    assert plan["steps"][0]["balances"]["Card A"] == 910.0
    paid_in_full = simulate_debt_paydown(
        [{"id": 1, "name": "Card A", "balance": 1000, "apr": 12, "min_payment": 1010}],
        "avalanche",
        0,
        start=START,
    )
    assert paid_in_full["paid_off"] is True
    assert paid_in_full["total_interest"] == 10.0
    assert paid_in_full["months"] == 1

    promo = simulate_debt_paydown(
        [{"id": 1, "name": "Promo", "balance": 300, "apr": 0, "min_payment": 50}],
        "avalanche",
        0,
        start=START,
    )
    assert promo["total_interest"] == 0.0
    assert promo["months"] == 6
    assert promo["debt_free_label"] == "Jun 2026"


def test_tiny_balance_smaller_than_minimum():
    plan = simulate_debt_paydown(
        [{"id": 1, "name": "Tiny", "balance": 8.25, "apr": 22.9, "min_payment": 35}],
        "avalanche",
        0,
        start=START,
    )
    assert plan["months"] == 1
    assert plan["paid_off"] is True
    assert plan["steps"][0]["payments"]["Tiny"] == 8.41
    assert plan["total_interest"] == 0.16


def test_minimum_payment_rollover_after_payoff():
    debts = [
        {"id": 1, "name": "Small", "balance": 100, "apr": 0, "min_payment": 25},
        {"id": 2, "name": "Big", "balance": 400, "apr": 0, "min_payment": 50},
    ]
    plan = simulate_debt_paydown(debts, "minimums", 0, start=START)
    assert plan["paid_off"] is True
    assert plan["payoff_order"] == ["Small", "Big"]
    # After Small is gone, its $25 min rolls onto Big.
    month5 = plan["steps"][4]
    assert month5["payments"]["Big"] == 75.0
    assert plan["months"] == 7


def test_zero_minimum_does_not_invent_a_payment():
    stalled = simulate_debt_paydown(
        [{"id": 1, "name": "NoMin", "balance": 100, "apr": 0, "min_payment": 0}],
        "minimums",
        0,
        start=START,
    )
    assert stalled["paid_off"] is False
    assert stalled["debt_free_label"] == "Not paid off"
    assert stalled["total_paid"] == 0.0
    assert stalled["remaining_balance"] == 100.0

    with_extra = simulate_debt_paydown(
        [{"id": 1, "name": "NoMin", "balance": 100, "apr": 0, "min_payment": 0}],
        "avalanche",
        40,
        start=START,
    )
    assert with_extra["paid_off"] is True
    assert with_extra["months"] == 3


def test_underpayment_does_not_claim_a_debt_free_date():
    plan = simulate_debt_paydown(
        [{"id": 1, "name": "Trap", "balance": 5000, "apr": 29.99, "min_payment": 10}],
        "avalanche",
        0,
        start=START,
        max_months=24,
    )
    assert plan["paid_off"] is False
    assert plan["debt_free_label"] == "Not paid off"
    assert plan["remaining_balance"] > 5000
    assert "never clear" in plan["warning"] or plan["stalled"] is True


def test_duplicate_debt_names_stay_separate():
    debts = [
        {"id": 1, "name": "Card", "balance": 100, "apr": 0, "min_payment": 50},
        {"id": 2, "name": "Card", "balance": 200, "apr": 0, "min_payment": 50},
    ]
    plan = simulate_debt_paydown(debts, "snowball", 0, start=START)
    assert plan["paid_off"] is True
    assert plan["payoff_order"] == ["Card (#1)", "Card (#2)"]
    assert set(plan["steps"][0]["payments"]) == {"Card (#1)", "Card (#2)"}


def test_avalanche_snowball_and_hybrid_orders():
    debts = [
        {"id": 1, "name": "HighAPR", "balance": 2000, "apr": 24, "min_payment": 40},
        {"id": 2, "name": "Nuisance", "balance": 300, "apr": 12, "min_payment": 25},
        {"id": 3, "name": "Mid", "balance": 800, "apr": 18, "min_payment": 30},
    ]
    av = simulate_debt_paydown(debts, "avalanche", 100, start=START)
    sn = simulate_debt_paydown(debts, "snowball", 100, start=START)
    hy = simulate_debt_paydown(debts, "hybrid", 100, start=START)

    assert av["first_extra_target"] == "HighAPR"
    assert av["steps"][0]["payments"]["HighAPR"] == 140.0
    assert sn["first_extra_target"] == "Nuisance"
    assert sn["steps"][0]["payments"]["Nuisance"] == 125.0
    # Hybrid clears the <= $500 nuisance first, then highest APR.
    assert hy["first_extra_target"] == "Nuisance"
    assert hy["steps"][0]["payments"]["Nuisance"] == 125.0
    assert hy["payoff_sequence"][0]["name"] == "Nuisance"
    assert hy["payoff_sequence"][1]["name"] == "HighAPR"
    assert av["total_interest"] <= sn["total_interest"]
    assert hy["paid_off"] and av["paid_off"] and sn["paid_off"]
    assert hy["quick_win_threshold"] == QUICK_WIN_THRESHOLD


def test_hybrid_matches_avalanche_when_no_small_balances():
    debts = [
        {"id": 1, "name": "A", "balance": 1800, "apr": 22, "min_payment": 40},
        {"id": 2, "name": "B", "balance": 2200, "apr": 16, "min_payment": 50},
    ]
    av = simulate_debt_paydown(debts, "avalanche", 150, start=START)
    hy = simulate_debt_paydown(debts, "hybrid", 150, start=START)
    assert hy["first_extra_target"] == av["first_extra_target"] == "A"
    assert hy["total_interest"] == av["total_interest"]
    assert hy["months"] == av["months"]


def test_minimums_sequence_follows_paid_off_month():
    plan = simulate_debt_paydown(SAMPLE_DEBTS, "minimums", 0, start=START)
    months = [row["payoff_month"] for row in plan["payoff_sequence"]]
    assert months == sorted(m for m in months if m)
    assert plan["payoff_sequence"][0]["name"] == plan["first_paid_off"]


def test_compare_includes_all_strategies_and_interest_saved_vs_minimums():
    cmp = compare_strategies(SAMPLE_DEBTS, extra_monthly=100)
    for key in ("minimums", "avalanche", "snowball", "hybrid"):
        row = cmp[key]
        assert row["paid_off"] is True
        assert row["months"] > 0
        assert row["debt_free_label"]
        assert row["first_paid_off"]
        assert row["interest_saved_vs_minimums"] is not None
    assert cmp["minimums"]["interest_saved_vs_minimums"] == 0
    assert cmp["avalanche"]["interest_saved_vs_minimums"] >= 0
    assert cmp["avalanche"]["total_interest"] <= cmp["minimums"]["total_interest"]
    assert "she" not in cmp["recommendation"].lower()


def test_monthly_surplus_from_pay_and_bills():
    snap = household_monthly_surplus(
        pay_frequency="semi_monthly",
        pay_amount=2200,
        recurring_bills=[
            {"amount": 1450, "cadence": "monthly", "active": True},
            {"amount": 118, "cadence": "monthly", "active": True},
            {"amount": 50, "cadence": "monthly", "active": False},
        ],
        debt_minimums=100,
    )
    assert snap["monthly_income"] == 4400
    assert snap["monthly_recurring_bills"] == 1568
    assert snap["monthly_surplus"] == 2832
    assert snap["extra_available"] == 2732
    assert snap["available"] is True


def test_debt_plan_api_and_presets(client):
    headers = _ready(client)
    for debt in SAMPLE_DEBTS:
        created = client.post(
            "/api/debts",
            headers=headers,
            json={
                "name": debt["name"],
                "balance": debt["balance"],
                "apr": debt["apr"],
                "min_payment": debt["min_payment"],
                "put_min_on_calendar": False,
            },
        )
        assert created.status_code == 200, created.text

    presets = client.get("/api/debts/plans", headers=headers)
    assert presets.status_code == 200, presets.text
    body = presets.json()
    assert body["card_count"] == 3
    ids = {p["id"] for p in body["plans"]}
    assert {"mins", "av100", "sn100", "hy100"} <= ids
    assert "monthly_surplus" in body
    hybrid_preset = next(p for p in body["plans"] if p["id"] == "hy100")
    assert hybrid_preset["strategy"] == "hybrid"
    mins_preset = next(p for p in body["plans"] if p["id"] == "mins")
    assert mins_preset["strategy"] == "minimums"

    plan = client.post(
        "/api/debts/plan",
        headers=headers,
        json={"strategy": "hybrid", "extra_monthly": 100},
    )
    assert plan.status_code == 200, plan.text
    data = plan.json()
    assert data["strategy"] == "hybrid"
    assert data["paid_off"] is True
    assert data["payoff_sequence"]
    assert data["payoff_sequence"][0]["apr"] is not None
    assert data["payoff_sequence"][0]["balance"] > 0
    assert data["payoff_sequence"][0]["payoff_label"]
    compare = data["compare"]
    for key in ("minimums", "avalanche", "snowball", "hybrid"):
        assert key in compare
        assert "total_interest" in compare[key]
        assert "first_paid_off" in compare[key]
        assert "interest_saved_vs_minimums" in compare[key]
    assert data["compare"]["minimums"]["months"] >= data["months"]

    bad = client.post(
        "/api/debts/plan",
        headers=headers,
        json={"strategy": "cashflow", "extra_monthly": 50},
    )
    assert bad.status_code == 422


def test_debt_plan_ui_has_hybrid_compare_and_surplus_controls():
    index = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    css = (ROOT / "frontend" / "css" / "app.css").read_text(encoding="utf-8")

    assert 'value="hybrid"' in index
    assert 'id="plan-extra-slider"' in index
    assert 'id="btn-use-surplus"' in index
    assert "onclick=" not in index.lower()
    assert "Quick-Win Avalanche" in js
    assert "Use monthly surplus" in js
    assert "interest_saved_vs_minimums" in js
    assert "plan-sequence-table" in js
    assert 'data-label="Paid off"' in js
    assert ".plan-extra-slider" in css
    assert "::-webkit-slider-runnable-track" in css
    assert "repeat(auto-fit, minmax(180px, 1fr))" in css
