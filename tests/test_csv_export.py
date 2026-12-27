from __future__ import annotations

from backend.app.csv_export import sanitize_csv_cell
from tests.conftest import NEW_PASSWORD, add_user, auth_header, finish_password_change, login


def test_sanitize_csv_formula_prefixes():
    assert sanitize_csv_cell("=1+1") == "'=1+1"
    assert sanitize_csv_cell("+SUM(A1)") == "'+SUM(A1)"
    assert sanitize_csv_cell("-2+3") == "'-2+3"
    assert sanitize_csv_cell("@cmd") == "'@cmd"
    assert sanitize_csv_cell("\tTAB") == "'\tTAB"
    assert sanitize_csv_cell("\rCR") == "'\rCR"
    assert sanitize_csv_cell("Coffee") == "Coffee"
    assert sanitize_csv_cell(12.5) == "12.5"


def test_csv_export_requires_login_and_sanitizes(client):
    denied = client.get("/api/export/transactions.csv")
    assert denied.status_code == 401

    login(client)
    finish_password_change(client)
    headers = auth_header()
    created = client.post(
        "/api/items",
        headers=headers,
        json={
            "name": "=HYPERLINK(\"http://evil\")",
            "item_type": "actual",
            "amount": 9.5,
            "due_date": "2026-12-02",
            "category": "+Food",
            "notes": "@leak",
        },
    )
    assert created.status_code == 200, created.text

    tx = client.get("/api/export/transactions.csv", headers=headers)
    assert tx.status_code == 200
    assert "text/csv" in tx.headers["content-type"]
    body = tx.text
    assert "'=HYPERLINK" in body
    assert "'+Food" in body
    assert "'@leak" in body
    assert "date,name,type,amount" in body.splitlines()[0]

    summary = client.get("/api/export/monthly-summary.csv", headers=headers)
    assert summary.status_code == 200
    assert "month,start,end,income,expenses,net" in summary.text.splitlines()[0]
    assert "2026-12" in summary.text


def test_viewer_can_export_csv(client):
    login(client)
    finish_password_change(client)
    add_user("viewerx", NEW_PASSWORD, "viewer")
    login(client, "viewerx", NEW_PASSWORD)
    tx = client.get("/api/export/transactions.csv")
    assert tx.status_code == 200
    summary = client.get("/api/export/monthly-summary.csv")
    assert summary.status_code == 200
