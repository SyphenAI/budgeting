from __future__ import annotations

from backend.app.db import SessionLocal
from backend.app.models import BudgetItem, CardTransaction, Debt
from tests.conftest import auth_header, finish_password_change, login


def _clear_cards() -> None:
    db = SessionLocal()
    try:
        db.query(CardTransaction).delete()
        db.query(Debt).delete()
        db.query(BudgetItem).filter(BudgetItem.name.like("Card min:%")).delete(
            synchronize_session=False
        )
        db.commit()
    finally:
        db.close()


def _ready(client):
    login(client)
    finish_password_change(client)
    _clear_cards()
    return auth_header()


def _add_card(client, headers, *, name: str, last4: str, min_payment: float, due_date: str):
    response = client.post(
        "/api/debts",
        headers=headers,
        json={
            "name": name,
            "balance": 400.00,
            "apr": 19.99,
            "min_payment": min_payment,
            "last4": last4,
            "kind": "card",
            "due_date": due_date,
            "put_min_on_calendar": False,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def _cards_by_name(client, headers) -> dict:
    response = client.get("/api/cards", headers=headers)
    assert response.status_code == 200, response.text
    return {row["name"]: row for row in response.json()["cards"]}


def _min_item_rows(name: str) -> list[tuple[int, object]]:
    db = SessionLocal()
    try:
        rows = (
            db.query(BudgetItem)
            .filter(BudgetItem.name == f"Card min: {name}")
            .order_by(BudgetItem.due_date, BudgetItem.id)
            .all()
        )
        return [(row.id, row.due_date) for row in rows]
    finally:
        db.close()


def test_cards_report_min_on_calendar_from_live_items(client):
    headers = _ready(client)
    travel = _add_card(
        client,
        headers,
        name="Sample Travel Card",
        last4="4242",
        min_payment=35.00,
        due_date="2027-01-15",
    )
    store = _add_card(
        client,
        headers,
        name="Sample Store Card",
        last4="1111",
        min_payment=25.00,
        due_date="2027-01-20",
    )

    before = _cards_by_name(client, headers)
    assert before["Sample Travel Card"]["min_on_calendar"] is False
    assert before["Sample Store Card"]["min_on_calendar"] is False

    put = client.post(
        f"/api/cards/{travel['id']}/min-to-calendar",
        headers=headers,
    )
    assert put.status_code == 200, put.text
    body = put.json()
    assert body["created"] is True
    assert body["on_calendar"] is True

    after = _cards_by_name(client, headers)
    assert after["Sample Travel Card"]["min_on_calendar"] is True
    assert after["Sample Store Card"]["min_on_calendar"] is False
    assert store["id"] == after["Sample Store Card"]["id"]


def test_put_min_on_calendar_is_idempotent(client):
    headers = _ready(client)
    card = _add_card(
        client,
        headers,
        name="Sample Rewards Card",
        last4="5555",
        min_payment=40.00,
        due_date="2027-02-12",
    )

    first = client.post(f"/api/cards/{card['id']}/min-to-calendar", headers=headers)
    assert first.status_code == 200, first.text
    assert first.json()["created"] is True

    second = client.post(f"/api/cards/{card['id']}/min-to-calendar", headers=headers)
    assert second.status_code == 200, second.text
    again = second.json()
    assert again["created"] is False
    assert again["on_calendar"] is True
    assert "Updated" in again["message"]

    items = _min_item_rows("Sample Rewards Card")
    due_dates = [due for _id, due in items]
    assert due_dates
    assert len(due_dates) == len(set(due_dates))
    assert _cards_by_name(client, headers)["Sample Rewards Card"]["min_on_calendar"] is True


def test_min_on_calendar_clears_when_calendar_items_are_removed(client):
    headers = _ready(client)
    card = _add_card(
        client,
        headers,
        name="Sample Cashback Card",
        last4="9999",
        min_payment=30.00,
        due_date="2027-03-08",
    )
    put = client.post(f"/api/cards/{card['id']}/min-to-calendar", headers=headers)
    assert put.status_code == 200, put.text
    assert _cards_by_name(client, headers)["Sample Cashback Card"]["min_on_calendar"] is True

    items = _min_item_rows("Sample Cashback Card")
    assert items
    deleted = client.delete(
        f"/api/items/{items[0][0]}?scope=future",
        headers=headers,
    )
    assert deleted.status_code == 200, deleted.text

    leftover = _min_item_rows("Sample Cashback Card")
    assert leftover == []
    assert _cards_by_name(client, headers)["Sample Cashback Card"]["min_on_calendar"] is False


def test_put_min_on_calendar_without_amount_stays_off(client):
    headers = _ready(client)
    card = _add_card(
        client,
        headers,
        name="Sample Zero Min Card",
        last4="0000",
        min_payment=0,
        due_date="2027-04-01",
    )
    put = client.post(f"/api/cards/{card['id']}/min-to-calendar", headers=headers)
    assert put.status_code == 200, put.text
    body = put.json()
    assert body["created"] is False
    assert body["on_calendar"] is False
    assert _cards_by_name(client, headers)["Sample Zero Min Card"]["min_on_calendar"] is False
