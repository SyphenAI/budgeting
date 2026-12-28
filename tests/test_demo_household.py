from __future__ import annotations

from tests.conftest import NEW_PASSWORD, add_user, auth_header, finish_password_change, login


def test_sample_load_requires_confirm_and_owner_or_partner(client):
    login(client)
    finish_password_change(client)
    headers = auth_header()

    missing = client.post("/api/demo/load", headers=headers, json={"confirm": False})
    assert missing.status_code == 400

    add_user("memberz", NEW_PASSWORD, "member")
    login(client, "memberz", NEW_PASSWORD)
    blocked = client.post(
        "/api/demo/load",
        headers=auth_header(),
        json={"confirm": True},
    )
    assert blocked.status_code == 403

    login(client, password=NEW_PASSWORD)
    loaded = client.post(
        "/api/demo/load",
        headers=auth_header(),
        json={"confirm": True},
    )
    assert loaded.status_code == 200, loaded.text
    body = loaded.json()
    assert body["ok"] is True
    assert body["pay_frequency"] == "semi_monthly"

    bills = client.get("/api/recurring-bills")
    assert bills.status_code == 200
    assert len(bills.json()) >= 5

    items = client.get("/api/items")
    assert items.status_code == 200
    assert len(items.json()) >= 5

    debts = client.get("/api/debts")
    assert debts.status_code == 200
    names = {row["name"] for row in debts.json()}
    assert {"Everyday card", "Rewards card", "Promo card"} <= names

    again = client.post(
        "/api/demo/load",
        headers=auth_header(),
        json={"confirm": True, "overwrite": False},
    )
    assert again.status_code == 409

    overwritten = client.post(
        "/api/demo/load",
        headers=auth_header(),
        json={"confirm": True, "overwrite": True},
    )
    assert overwritten.status_code == 200
