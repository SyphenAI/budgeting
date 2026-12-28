from __future__ import annotations

from datetime import date
from pathlib import Path

from backend.app.card_statement import analyze_card_spend
from tests.conftest import auth_header, finish_password_change, login

ROOT = Path(__file__).resolve().parents[1]


def _ready(client):
    login(client)
    finish_password_change(client)
    return auth_header()


def test_version_is_1_16_0():
    version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    assert version == "1.16.0"
    index = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert "v=1.16.0" in index
    assert "v=1.15.0" not in index


def test_spend_tile_markup_is_compact_and_drillable():
    index = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "frontend" / "css" / "app.css").read_text(encoding="utf-8")
    js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")

    assert 'id="spend-tile"' in index
    assert 'id="spend-legend"' in index
    assert 'id="chart-category"' in index
    assert 'id="spend-tab-legend"' in index
    assert 'id="spend-tab-detail"' in index
    assert 'id="spend-month"' in index
    assert "spend-month-pill" in index
    assert "spend-donut-wrap" in index
    assert "onclick=" not in index.lower()
    assert "onkeydown=" not in index.lower()

    assert ".spend-donut-wrap" in css
    assert "width: 200px" in css
    assert "max-width: 220px" in css
    assert ".charts-row" in css
    assert ".chart-card" in css

    assert "← All categories" in js
    assert "closeHomeSpendDrill" in js
    assert "closeSpendTabDrill" in js
    assert 'e.key !== "Escape"' in js or 'e.key === "Escape"' in js
    assert "Group payees" in js
    assert "Highest amount" in js
    assert "data-home-spend-cat" in js
    assert "cutout: \"62%\"" in js
    assert "legend: { display: false }" in js
    assert "/api/cards/spend?month=" in js
    assert "All months" in js
    assert "spend-month" in js


def test_analyze_card_spend_includes_item_rows_for_drilldown():
    payload = analyze_card_spend(
        [
            {
                "date": "2026-04-03",
                "description": "SAMPLE MARKET",
                "amount": 42.50,
                "is_credit": False,
                "category": "Groceries",
                "card_name": "Sample Card",
                "last4": "0000",
                "source": "card",
            },
            {
                "date": "2026-04-04",
                "description": "SAMPLE CAFE",
                "amount": 6.25,
                "is_credit": False,
                "category": "Dining / coffee",
                "card_name": "Sample Card",
                "last4": "0000",
                "source": "card",
            },
            {
                "date": "2026-04-05",
                "description": "PAYMENT THANK YOU",
                "amount": 100.00,
                "is_credit": True,
                "category": "Payment",
                "card_name": "Sample Card",
                "last4": "0000",
                "source": "card",
            },
            {
                "date": "2026-04-06",
                "description": "SAMPLE HARDWARE",
                "amount": 18.00,
                "is_credit": False,
                "category": "Shopping",
                "card_name": "Checking / bank",
                "last4": "",
                "source": "checking",
            },
        ]
    )
    assert payload["count"] == 3
    assert payload["total"] == 66.75
    assert "items" in payload
    assert len(payload["items"]) == 3
    cats = {row["category"] for row in payload["items"]}
    assert cats == {"Groceries", "Dining / coffee", "Shopping"}
    checking = [row for row in payload["items"] if row["source"] == "checking"]
    assert len(checking) == 1
    assert checking[0]["description"] == "SAMPLE HARDWARE"
    groceries = next(c for c in payload["by_category"] if c["category"] == "Groceries")
    assert groceries["amount"] == 42.50
    assert groceries["count"] == 1


def test_sample_household_metrics_include_spend_categories(client):
    headers = _ready(client)
    loaded = client.post(
        "/api/demo/load",
        headers=headers,
        json={"confirm": True},
    )
    assert loaded.status_code == 200, loaded.text

    today = date.today()
    metrics = client.get(
        f"/api/metrics?year={today.year}&month={today.month}",
        headers=headers,
    )
    assert metrics.status_code == 200, metrics.text
    body = metrics.json()
    cats = body["by_category"]
    assert cats["Housing"] == 1450.00
    assert cats["Food"] == 506.40
    assert "Utilities" in cats
    assert body["month_expenses"] == round(sum(cats.values()), 2)

    calendar = client.get(
        f"/api/calendar?year={today.year}&month={today.month}",
        headers=headers,
    )
    assert calendar.status_code == 200
    food_items = []
    for day in calendar.json()["days"]:
        for item in day["items"]:
            if item.get("is_income") or item.get("item_type") == "balance":
                continue
            if (item.get("category") or item.get("name")) == "Food":
                food_items.append(item)
    names = {item["name"] for item in food_items}
    assert "Groceries" in names
    assert "Grocery run" in names


def test_card_spend_api_returns_items_for_category_drilldown(client):
    headers = _ready(client)
    applied = client.post(
        "/api/cards/apply",
        headers=headers,
        json={
            "name": "Sample Rewards",
            "last4": "0000",
            "new_balance": 48.75,
            "apr": 19.99,
            "min_payment": 25.00,
            "due_date": "2026-05-12",
            "statement_date": "2026-04-18",
            "last_interest": 0,
            "put_min_on_calendar": False,
            "transactions": [
                {
                    "date": "2026-04-03",
                    "description": "SAMPLE BOOKS",
                    "amount": 12.00,
                    "is_credit": False,
                    "category": "Shopping",
                },
                {
                    "date": "2026-04-08",
                    "description": "SAMPLE BOOKS",
                    "amount": 9.50,
                    "is_credit": False,
                    "category": "Shopping",
                },
                {
                    "date": "2026-04-09",
                    "description": "SAMPLE CAFE",
                    "amount": 5.25,
                    "is_credit": False,
                    "category": "Dining / coffee",
                },
            ],
        },
    )
    assert applied.status_code == 200, applied.text

    spend = client.get("/api/cards/spend", headers=headers)
    assert spend.status_code == 200, spend.text
    body = spend.json()
    assert body["count"] >= 3
    assert "items" in body
    shopping = [row for row in body["items"] if row["category"] == "Shopping"]
    assert len(shopping) >= 2
    assert all("description" in row and "amount" in row and "date" in row for row in shopping)
    assert all(row.get("source") == "card" for row in shopping)
    dining = next(c for c in body["by_category"] if c["category"] == "Dining / coffee")
    assert dining["count"] >= 1
