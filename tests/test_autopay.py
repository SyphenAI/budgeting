from __future__ import annotations

from datetime import date, timedelta

from backend.app.db import SessionLocal
from backend.app.models import BudgetItem
from tests.conftest import auth_header, finish_password_change, login


def _ready(client):
    login(client)
    finish_password_change(client)
    return auth_header()


def _iso(d: date) -> str:
    return d.isoformat()


def _create_bill(client, headers, **overrides):
    payload = {
        "name": "Sample Electric",
        "item_type": "bill",
        "amount": 42.50,
        "due_date": _iso(date.today() + timedelta(days=12)),
        "frequency": "once",
        "auto_pay": True,
        "retain_name": False,
    }
    payload.update(overrides)
    response = client.post("/api/items", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def test_create_one_time_autopay_persists_and_reloads(client):
    headers = _ready(client)
    created = _create_bill(client, headers)
    assert created["auto_pay"] is True
    assert created["is_paid"] is False

    loaded = client.get(f"/api/items/{created['id']}", headers=headers)
    assert loaded.status_code == 200, loaded.text
    body = loaded.json()
    assert body["auto_pay"] is True
    assert body["name"] == "Sample Electric"

    listed = client.get("/api/items", headers=headers)
    assert listed.status_code == 200, listed.text
    match = next(row for row in listed.json() if row["id"] == created["id"])
    assert match["auto_pay"] is True


def test_create_due_autopay_marks_paid(client):
    headers = _ready(client)
    created = _create_bill(
        client,
        headers,
        name="Sample Water",
        due_date=_iso(date.today() - timedelta(days=1)),
        amount=18.00,
    )
    assert created["auto_pay"] is True
    assert created["is_paid"] is True


def test_edit_one_time_autopay_persists(client):
    headers = _ready(client)
    created = _create_bill(client, headers, auto_pay=False, name="Sample Internet")
    assert created["auto_pay"] is False

    patched = client.patch(
        f"/api/items/{created['id']}?scope=this",
        headers=headers,
        json={"auto_pay": True},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["auto_pay"] is True

    reloaded = client.get(f"/api/items/{created['id']}", headers=headers)
    assert reloaded.status_code == 200, reloaded.text
    assert reloaded.json()["auto_pay"] is True


def test_edit_due_item_enabling_autopay_marks_paid(client):
    headers = _ready(client)
    created = _create_bill(
        client,
        headers,
        name="Sample Phone",
        auto_pay=False,
        due_date=_iso(date.today()),
        amount=33.00,
    )
    assert created["is_paid"] is False

    patched = client.patch(
        f"/api/items/{created['id']}",
        headers=headers,
        json={"auto_pay": True},
    )
    assert patched.status_code == 200, patched.text
    body = patched.json()
    assert body["auto_pay"] is True
    assert body["is_paid"] is True


def test_create_monthly_autopay_copies_to_series(client):
    headers = _ready(client)
    due = date.today().replace(day=min(date.today().day, 28))
    created = _create_bill(
        client,
        headers,
        name="Sample Rent",
        amount=900.00,
        due_date=_iso(due),
        frequency="monthly",
    )
    assert created["auto_pay"] is True

    db = SessionLocal()
    try:
        rows = (
            db.query(BudgetItem)
            .filter(BudgetItem.name == "Sample Rent")
            .order_by(BudgetItem.due_date, BudgetItem.id)
            .all()
        )
        assert len(rows) >= 2
        assert all(bool(row.auto_pay) for row in rows)
    finally:
        db.close()

    listed = client.get("/api/recurring", headers=headers)
    assert listed.status_code == 200, listed.text
    series = next(row for row in listed.json()["items"] if row["name"] == "Sample Rent")
    assert series["auto_pay"] is True


def test_edit_recurring_autopay_scope_this_and_future(client):
    headers = _ready(client)
    due = date.today().replace(day=min(15, 28))
    created = _create_bill(
        client,
        headers,
        name="Sample Car",
        amount=210.00,
        due_date=_iso(due),
        frequency="monthly",
        auto_pay=False,
    )

    db = SessionLocal()
    try:
        rows = (
            db.query(BudgetItem)
            .filter(BudgetItem.name == "Sample Car")
            .order_by(BudgetItem.due_date, BudgetItem.id)
            .all()
        )
        assert len(rows) >= 3
        first_id = rows[0].id
        second_id = rows[1].id
        later_ids = [row.id for row in rows[1:]]
    finally:
        db.close()

    this_only = client.patch(
        f"/api/items/{first_id}?scope=this",
        headers=headers,
        json={"auto_pay": True},
    )
    assert this_only.status_code == 200, this_only.text
    assert this_only.json()["auto_pay"] is True

    first = client.get(f"/api/items/{first_id}", headers=headers).json()
    second = client.get(f"/api/items/{second_id}", headers=headers).json()
    assert first["auto_pay"] is True
    assert second["auto_pay"] is False

    future = client.patch(
        f"/api/items/{second_id}?scope=future",
        headers=headers,
        json={"auto_pay": True},
    )
    assert future.status_code == 200, future.text
    assert future.json()["auto_pay"] is True

    for item_id in later_ids:
        row = client.get(f"/api/items/{item_id}", headers=headers)
        assert row.status_code == 200, row.text
        assert row.json()["auto_pay"] is True

    still_first = client.get(f"/api/items/{first_id}", headers=headers).json()
    assert still_first["auto_pay"] is True


def test_calendar_reload_applies_autopay_for_due_items(client):
    headers = _ready(client)
    created = _create_bill(
        client,
        headers,
        name="Sample Insurance",
        auto_pay=False,
        due_date=_iso(date.today()),
        amount=55.00,
    )
    db = SessionLocal()
    try:
        row = db.query(BudgetItem).filter(BudgetItem.id == created["id"]).one()
        row.auto_pay = True
        row.is_paid = False
        db.commit()
    finally:
        db.close()

    today = date.today()
    calendar = client.get(
        f"/api/calendar?year={today.year}&month={today.month}",
        headers=headers,
    )
    assert calendar.status_code == 200, calendar.text
    found = None
    for day in calendar.json()["days"]:
        for item in day["items"]:
            if item["id"] == created["id"]:
                found = item
    assert found is not None
    assert found["auto_pay"] is True
    assert found["is_paid"] is True

    listed = client.get(
        f"/api/items?year={today.year}&month={today.month}",
        headers=headers,
    )
    match = next(row for row in listed.json() if row["id"] == created["id"])
    assert match["auto_pay"] is True
    assert match["is_paid"] is True
