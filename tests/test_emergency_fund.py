from __future__ import annotations

import sqlite3
from datetime import date
from pathlib import Path

from sqlalchemy import create_engine, inspect, text

from backend.app.db import migrate_sqlite
from tests.conftest import (
    NEW_PASSWORD,
    add_user,
    auth_header,
    finish_password_change,
    login,
)

ROOT = Path(__file__).resolve().parents[1]


def _ready(client):
    login(client)
    finish_password_change(client)
    return auth_header()


def test_emergency_fund_markup_and_version():
    version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    assert version == "1.17.0"
    index = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "frontend" / "css" / "app.css").read_text(encoding="utf-8")
    js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")

    assert 'id="emergency-fund-modal"' in index
    assert "Deduct monthly reserve from End-of-month cash" in index
    assert "+ Add to fund" in index
    assert "v=1.17.0" in index

    assert ".snap-after-ef" in css
    assert ".ef-progress" in css
    assert "After emergency fund:" in js
    assert "/api/emergency-fund" in js
    assert "Set a reserve target" in js
    assert "End of month" in js


def test_auto_migration_adds_emergency_fund_without_data_loss(tmp_path):
    path = tmp_path / "legacy-budget.db"
    raw = sqlite3.connect(path)
    raw.executescript(
        """
        CREATE TABLE users (
            id INTEGER PRIMARY KEY,
            username VARCHAR(64),
            password_hash VARCHAR(255),
            display_name VARCHAR(120),
            role VARCHAR(32),
            created_at DATETIME
        );
        CREATE TABLE households (
            id INTEGER PRIMARY KEY,
            name VARCHAR(120),
            starting_balance FLOAT,
            currency VARCHAR(8),
            created_at DATETIME
        );
        CREATE TABLE budget_items (
            id INTEGER PRIMARY KEY,
            household_id INTEGER,
            name VARCHAR(120),
            item_type VARCHAR(32),
            amount FLOAT,
            is_income BOOLEAN,
            due_date DATE,
            frequency VARCHAR(32),
            notes TEXT,
            is_paid BOOLEAN,
            category VARCHAR(64),
            created_at DATETIME
        );
        INSERT INTO households (id, name, starting_balance, currency)
            VALUES (1, 'My Household', 2500.00, 'USD');
        INSERT INTO budget_items (
            id, household_id, name, item_type, amount, is_income,
            due_date, frequency, notes, is_paid, category
        ) VALUES (
            1, 1, 'Sample bill', 'bill', 40.00, 0,
            '2026-04-01', 'once', '', 0, 'Other'
        );
        """
    )
    raw.commit()
    raw.close()

    engine = create_engine(f"sqlite:///{path}")
    migrate_sqlite(bind=engine)

    insp = inspect(engine)
    assert "emergency_fund" in insp.get_table_names()
    cols = {c["name"] for c in insp.get_columns("emergency_fund")}
    assert {"balance", "target", "monthly_contribution", "deduct_from_eom"} <= cols

    with engine.connect() as conn:
        household = conn.execute(
            text("SELECT name, starting_balance FROM households WHERE id = 1")
        ).one()
        item = conn.execute(
            text("SELECT name, amount FROM budget_items WHERE id = 1")
        ).one()
    assert household[0] == "My Household"
    assert float(household[1]) == 2500.00
    assert item[0] == "Sample bill"
    assert float(item[1]) == 40.00

    migrate_sqlite(bind=engine)
    with engine.connect() as conn:
        again = conn.execute(
            text("SELECT starting_balance FROM households WHERE id = 1")
        ).scalar()
    assert float(again) == 2500.00


def test_get_put_and_contribute_emergency_fund(client):
    headers = _ready(client)

    empty = client.get("/api/emergency-fund", headers=headers)
    assert empty.status_code == 200, empty.text
    body = empty.json()
    assert body["balance"] == 0.0
    assert body["target"] == 0.0
    assert body["monthly_contribution"] == 0.0
    assert body["deduct_from_eom"] is True
    assert body["pct_funded"] == 0.0

    saved = client.put(
        "/api/emergency-fund",
        headers=headers,
        json={
            "balance": 400.00,
            "target": 1000.00,
            "monthly_contribution": 50.00,
            "deduct_from_eom": True,
        },
    )
    assert saved.status_code == 200, saved.text
    updated = saved.json()
    assert updated["balance"] == 400.00
    assert updated["target"] == 1000.00
    assert updated["monthly_contribution"] == 50.00
    assert updated["pct_funded"] == 40.0

    contributed = client.post(
        "/api/emergency-fund/contribute",
        headers=headers,
        json={"amount": 25.50},
    )
    assert contributed.status_code == 200, contributed.text
    assert contributed.json()["balance"] == 425.50

    withdrawn = client.post(
        "/api/emergency-fund/contribute",
        headers=headers,
        json={"amount": -25.50},
    )
    assert withdrawn.status_code == 200, withdrawn.text
    assert withdrawn.json()["balance"] == 400.00

    bad = client.put(
        "/api/emergency-fund",
        headers=headers,
        json={
            "balance": -1,
            "target": 1000.00,
            "monthly_contribution": 50.00,
            "deduct_from_eom": True,
        },
    )
    assert bad.status_code == 422

    zero = client.post(
        "/api/emergency-fund/contribute",
        headers=headers,
        json={"amount": 0},
    )
    assert zero.status_code == 422


def test_emergency_fund_writes_require_csrf(client):
    _ready(client)
    blocked = client.put(
        "/api/emergency-fund",
        json={
            "balance": 10.00,
            "target": 20.00,
            "monthly_contribution": 5.00,
            "deduct_from_eom": True,
        },
    )
    assert blocked.status_code == 403


def test_viewer_cannot_update_or_contribute_emergency_fund(client):
    login(client)
    finish_password_change(client)
    add_user("viewer-ef", NEW_PASSWORD, "viewer")
    login(client, "viewer-ef", NEW_PASSWORD)
    headers = auth_header()

    look = client.get("/api/emergency-fund", headers=headers)
    assert look.status_code == 200, look.text

    write = client.put(
        "/api/emergency-fund",
        headers=headers,
        json={
            "balance": 10.00,
            "target": 20.00,
            "monthly_contribution": 5.00,
            "deduct_from_eom": True,
        },
    )
    assert write.status_code == 403

    contribute = client.post(
        "/api/emergency-fund/contribute",
        headers=headers,
        json={"amount": 5.00},
    )
    assert contribute.status_code == 403


def test_metrics_include_emergency_fund_without_changing_spend(client):
    headers = _ready(client)
    today = date.today()
    month_q = f"year={today.year}&month={today.month}"

    before = client.get(f"/api/metrics?{month_q}", headers=headers)
    assert before.status_code == 200, before.text
    baseline = before.json()
    assert "end_of_month_cash" in baseline
    assert "cash_after_emergency_fund" in baseline
    assert baseline["emergency_fund"]["balance"] == 0.0

    bill = client.post(
        "/api/items",
        headers=headers,
        json={
            "name": "Sample groceries",
            "item_type": "estimate",
            "amount": 80.00,
            "due_date": today.isoformat(),
            "category": "Food",
        },
    )
    assert bill.status_code == 200, bill.text

    client.put(
        "/api/emergency-fund",
        headers=headers,
        json={
            "balance": 300.00,
            "target": 600.00,
            "monthly_contribution": 40.00,
            "deduct_from_eom": True,
        },
    )
    client.post(
        "/api/emergency-fund/contribute",
        headers=headers,
        json={"amount": 15.00},
    )

    after = client.get(f"/api/metrics?{month_q}", headers=headers)
    assert after.status_code == 200, after.text
    body = after.json()
    assert body["month_expenses"] == 80.00
    assert body["by_category"]["Food"] == 80.00
    assert "Emergency" not in "".join(body["by_category"].keys())
    assert body["emergency_fund"]["balance"] == 315.00
    assert body["emergency_fund"]["monthly_contribution"] == 40.00
    assert body["end_of_month_cash"] == round(
        client.get(f"/api/calendar?{month_q}", headers=headers).json()[
            "ending_balance_est"
        ],
        2,
    )
    assert body["cash_after_emergency_fund"] == round(
        body["end_of_month_cash"] - 40.00, 2
    )

    client.put(
        "/api/emergency-fund",
        headers=headers,
        json={
            "balance": 315.00,
            "target": 600.00,
            "monthly_contribution": 40.00,
            "deduct_from_eom": False,
        },
    )
    skipped = client.get(f"/api/metrics?{month_q}", headers=headers).json()
    assert skipped["end_of_month_cash"] == body["end_of_month_cash"]
    assert skipped["cash_after_emergency_fund"] == skipped["end_of_month_cash"]
    assert skipped["month_expenses"] == 80.00
    assert skipped["by_category"] == body["by_category"]
