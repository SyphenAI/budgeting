from __future__ import annotations

from datetime import date

from backend.app.cashflow import (
    bill_due_dates,
    clamp_day,
    forecast_windows,
    last_day_of_month,
    pay_windows,
    semi_monthly_paydays,
)
from tests.conftest import NEW_PASSWORD, auth_header, finish_password_change, login


class _Bill:
    def __init__(self, **kwargs):
        self.id = kwargs.get("id", 1)
        self.name = kwargs.get("name", "Rent")
        self.amount = kwargs.get("amount", 100)
        self.due_day = kwargs.get("due_day", 1)
        self.due_month = kwargs.get("due_month")
        self.cadence = kwargs.get("cadence", "monthly")
        self.category = kwargs.get("category", "")
        self.active = kwargs.get("active", True)
        self.anchor_date = kwargs.get("anchor_date")


def test_semi_monthly_paydays_handle_month_lengths():
    assert last_day_of_month(2025, 2) == 28
    assert last_day_of_month(2024, 2) == 29
    assert last_day_of_month(2026, 4) == 30
    assert last_day_of_month(2026, 1) == 31

    assert semi_monthly_paydays(2025, 2) == (date(2025, 2, 15), date(2025, 2, 28))
    assert semi_monthly_paydays(2024, 2) == (date(2024, 2, 15), date(2024, 2, 29))
    assert semi_monthly_paydays(2026, 4) == (date(2026, 4, 15), date(2026, 4, 30))
    assert semi_monthly_paydays(2026, 1) == (date(2026, 1, 15), date(2026, 1, 31))


def test_semi_monthly_windows_split_on_the_fifteenth():
    first_half = pay_windows(date(2026, 2, 10), "semi_monthly", 2000, count=2)
    assert first_half[0]["start"] == date(2026, 2, 1)
    assert first_half[0]["end"] == date(2026, 2, 15)
    assert first_half[0]["payday"] == date(2026, 2, 15)
    assert first_half[1]["start"] == date(2026, 2, 16)
    assert first_half[1]["end"] == date(2026, 2, 28)
    assert first_half[1]["payday"] == date(2026, 2, 28)

    leap = pay_windows(date(2024, 2, 20), "semi_monthly", 2000, count=2)
    assert leap[0]["end"] == date(2024, 2, 29)
    assert leap[0]["payday"] == date(2024, 2, 29)
    assert leap[1]["start"] == date(2024, 3, 1)
    assert leap[1]["end"] == date(2024, 3, 15)

    thirty = pay_windows(date(2026, 4, 16), "semi_monthly", 1800, count=1)
    assert thirty[0]["payday"] == date(2026, 4, 30)

    thirty_one = pay_windows(date(2026, 1, 31), "semi_monthly", 1800, count=2)
    assert thirty_one[0]["payday"] == date(2026, 1, 31)
    assert thirty_one[1]["start"] == date(2026, 2, 1)
    assert thirty_one[1]["end"] == date(2026, 2, 15)


def test_bill_due_day_clamps_to_short_months():
    assert clamp_day(2025, 2, 31) == date(2025, 2, 28)
    assert clamp_day(2024, 2, 31) == date(2024, 2, 29)
    dues = bill_due_dates(
        cadence="monthly",
        due_day=31,
        start=date(2025, 2, 1),
        end=date(2025, 2, 28),
    )
    assert dues == [date(2025, 2, 28)]


def test_forecast_subtracts_bills_in_each_window():
    bills = [
        _Bill(name="Rent", amount=1400, due_day=1),
        _Bill(name="Car", amount=300, due_day=18),
        _Bill(name="Paused", amount=50, due_day=10, active=False),
    ]
    windows = forecast_windows(
        date(2026, 4, 5),
        "semi_monthly",
        2200,
        bills,
        count=2,
    )
    assert windows[0]["label"].endswith("1–15")
    assert windows[0]["paycheck"] == 2200
    assert windows[0]["bills_total"] == 1400
    assert windows[0]["leftover"] == 800
    assert [b["name"] for b in windows[0]["bills"]] == ["Rent"]
    assert windows[1]["bills_total"] == 300
    assert windows[1]["leftover"] == 1900
    assert windows[1]["payday"] == "2026-04-30"


def test_biweekly_and_monthly_windows():
    biweekly = pay_windows(
        date(2026, 3, 20),
        "biweekly",
        1500,
        anchor=date(2026, 3, 6),
        count=2,
    )
    assert biweekly[0]["payday"] == date(2026, 3, 20)
    assert biweekly[0]["end"] == date(2026, 4, 2)
    assert biweekly[1]["payday"] == date(2026, 4, 3)

    monthly = pay_windows(date(2026, 3, 10), "monthly", 4000, pay_day=31, count=2)
    assert monthly[0]["payday"] == date(2026, 2, 28)
    assert monthly[0]["end"] == date(2026, 3, 30)
    assert monthly[1]["payday"] == date(2026, 3, 31)


def test_paycheck_forecast_api(client):
    login(client)
    finish_password_change(client)
    headers = auth_header()

    saved = client.put(
        "/api/pay-schedule",
        headers=headers,
        json={
            "pay_frequency": "semi_monthly",
            "pay_amount": 2100,
            "pay_day": 15,
        },
    )
    assert saved.status_code == 200, saved.text

    created = client.post(
        "/api/recurring-bills",
        headers=headers,
        json={
            "name": "Rent",
            "amount": 1200,
            "due_day": 1,
            "cadence": "monthly",
            "category": "Housing",
            "active": True,
        },
    )
    assert created.status_code == 200, created.text

    forecast = client.get("/api/paycheck-forecast?windows=4", headers=headers)
    assert forecast.status_code == 200, forecast.text
    body = forecast.json()
    assert body["needs_schedule"] is False
    assert body["pay_frequency"] == "semi_monthly"
    assert len(body["windows"]) == 4
    assert "leftover" in body["windows"][0]
    assert "paycheck" in body["windows"][0]
