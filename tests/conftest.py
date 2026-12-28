from __future__ import annotations

import os
import tempfile
from pathlib import Path

_TEST_DATA = Path(tempfile.mkdtemp(prefix="household-money-test-"))
os.environ["BUDGET_DATA_DIR"] = str(_TEST_DATA)
os.environ.pop("BUDGET_ENABLE_DOCS", None)
os.environ.pop("BUDGET_DISABLE_UPDATER", None)

import pytest
from fastapi.testclient import TestClient

from backend.app.db import Base, SessionLocal, engine, migrate_sqlite
from backend.app.main import app, pwd
from backend.app.models import (
    BudgetItem,
    CardTransaction,
    Debt,
    EmergencyFund,
    Goal,
    Household,
    RecurringBill,
    SessionToken,
    User,
)
from backend.app.seed import seed_if_empty


NEW_PASSWORD = "twelve-chars!"
CSRF = {"X-Requested-With": "XMLHttpRequest"}


@pytest.fixture
def client():
    Base.metadata.create_all(bind=engine)
    migrate_sqlite()
    db = SessionLocal()
    try:
        seed_if_empty(db)
        db.query(SessionToken).delete()
        db.query(User).filter(User.username != "admin").delete()
        db.query(BudgetItem).delete()
        db.query(RecurringBill).delete()
        db.query(Goal).delete()
        db.query(CardTransaction).delete()
        db.query(Debt).delete()
        db.query(EmergencyFund).delete()
        hh = db.query(Household).first()
        if hh:
            hh.name = "My Household"
            hh.pay_frequency = ""
            hh.pay_amount = 0
            hh.pay_day = None
            hh.pay_anchor_date = None
            hh.onboarding_done = False
        admin = db.query(User).filter(User.username == "admin").first()
        assert admin is not None
        admin.password_hash = pwd.hash("admin")
        admin.must_change_password = True
        admin.role = "owner"
        db.commit()
    finally:
        db.close()

    with TestClient(app) as test_client:
        yield test_client


def auth_header(token: str | None = None) -> dict[str, str]:
    headers = dict(CSRF)
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def login(client: TestClient, username: str = "admin", password: str = "admin") -> dict:
    response = client.post(
        "/api/login",
        json={"username": username, "password": password},
        headers=CSRF,
    )
    assert response.status_code == 200, response.text
    data = response.json()
    data["cookie"] = response.cookies.get("hm_session") or client.cookies.get("hm_session")
    return data


def finish_password_change(client: TestClient, token: str | None = None, current: str = "admin") -> None:
    response = client.post(
        "/api/me/password",
        headers=auth_header(token),
        json={"current_password": current, "new_password": NEW_PASSWORD},
    )
    assert response.status_code == 200, response.text


def add_user(username: str, password: str, role: str, must_change: bool = False) -> None:
    db = SessionLocal()
    try:
        db.add(
            User(
                username=username,
                password_hash=pwd.hash(password),
                display_name=username,
                role=role,
                must_change_password=must_change,
            )
        )
        db.commit()
    finally:
        db.close()
