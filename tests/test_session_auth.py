from __future__ import annotations

from datetime import datetime, timedelta

from backend.app.db import SessionLocal
from backend.app.models import Household, SessionToken
from backend.app.session_auth import hash_session_token
from tests.conftest import CSRF, auth_header, finish_password_change, login


def test_login_sets_httponly_cookie_and_stores_hash(client):
    response = client.post(
        "/api/login",
        json={"username": "admin", "password": "admin"},
        headers=CSRF,
    )
    assert response.status_code == 200
    cookie = response.cookies.get("hm_session")
    assert cookie
    set_cookie = response.headers.get("set-cookie", "")
    assert "HttpOnly" in set_cookie
    assert "SameSite=lax" in set_cookie or "samesite=lax" in set_cookie.lower()
    assert "Secure" not in set_cookie

    db = SessionLocal()
    try:
        rows = db.query(SessionToken).all()
        assert len(rows) == 1
        assert rows[0].token != cookie
        assert rows[0].token == hash_session_token(cookie)
        assert rows[0].expires_at is not None
    finally:
        db.close()

    me = client.get("/api/me")
    assert me.status_code == 200
    assert me.json()["username"] == "admin"


def test_secure_cookie_when_forwarded_https(client):
    response = client.post(
        "/api/login",
        json={"username": "admin", "password": "admin"},
        headers={**CSRF, "X-Forwarded-Proto": "https"},
    )
    assert response.status_code == 200
    set_cookie = response.headers.get("set-cookie", "")
    assert "Secure" in set_cookie
    assert "HttpOnly" in set_cookie


def test_csrf_blocks_cookie_post_without_header(client):
    login(client)
    finish_password_change(client)
    blocked = client.post(
        "/api/items",
        json={
            "name": "Nope",
            "item_type": "bill",
            "amount": 10,
            "due_date": "2026-12-01",
        },
    )
    assert blocked.status_code == 403

    ok = client.post(
        "/api/items",
        headers=auth_header(),
        json={
            "name": "Yes",
            "item_type": "bill",
            "amount": 10,
            "due_date": "2026-12-01",
        },
    )
    assert ok.status_code == 200, ok.text


def test_absolute_session_expiry(client):
    data = login(client)
    cookie = data["cookie"]
    db = SessionLocal()
    try:
        row = db.get(SessionToken, hash_session_token(cookie))
        assert row is not None
        row.expires_at = datetime.utcnow() - timedelta(minutes=1)
        db.commit()
    finally:
        db.close()

    me = client.get("/api/me")
    assert me.status_code == 401
    assert "expired" in me.json()["detail"].lower()


def test_idle_timeout_still_applies(client):
    data = login(client)
    cookie = data["cookie"]
    db = SessionLocal()
    try:
        hh = db.query(Household).first()
        hh.idle_minutes = 10
        row = db.get(SessionToken, hash_session_token(cookie))
        row.last_seen = datetime.utcnow() - timedelta(minutes=11)
        db.commit()
    finally:
        db.close()

    me = client.get("/api/me")
    assert me.status_code == 401
