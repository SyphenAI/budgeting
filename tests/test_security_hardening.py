from __future__ import annotations

import io
import os
import zipfile
from pathlib import Path

from backend.app.updater import _safe_extract_zip
from tests.conftest import (
    NEW_PASSWORD,
    add_user,
    auth_header,
    finish_password_change,
    login,
)


def test_seed_admin_login_still_works(client):
    data = login(client)
    assert data["must_change_password"] is True
    assert data["username"] == "admin"


def test_must_change_password_blocks_other_api_calls(client):
    token = login(client)["token"]
    headers = auth_header(token)

    me = client.get("/api/me", headers=headers)
    assert me.status_code == 200
    assert me.json()["must_change_password"] is True

    blocked = client.get("/api/household", headers=headers)
    assert blocked.status_code == 403
    assert "password" in blocked.json()["detail"].lower()

    items = client.get("/api/items", headers=headers)
    assert items.status_code == 403

    changed = client.post(
        "/api/me/password",
        headers=headers,
        json={"current_password": "admin", "new_password": NEW_PASSWORD},
    )
    assert changed.status_code == 200

    allowed = client.get("/api/household", headers=headers)
    assert allowed.status_code == 200


def test_must_change_password_allows_logout(client):
    token = login(client)["token"]
    response = client.post("/api/logout", headers=auth_header(token))
    assert response.status_code == 200
    me = client.get("/api/me", headers=auth_header(token))
    assert me.status_code == 401


def test_password_minimum_is_twelve_characters(client):
    token = login(client)["token"]
    headers = auth_header(token)

    too_short = client.post(
        "/api/me/password",
        headers=headers,
        json={"current_password": "admin", "new_password": "elevenchars"},
    )
    assert too_short.status_code in (400, 422)

    ok = client.post(
        "/api/me/password",
        headers=headers,
        json={"current_password": "admin", "new_password": NEW_PASSWORD},
    )
    assert ok.status_code == 200

    again = login(client, password=NEW_PASSWORD)
    assert again["must_change_password"] is False


def test_member_password_must_be_twelve_characters(client):
    token = login(client)["token"]
    finish_password_change(client, token)
    headers = auth_header(token)
    short = client.post(
        "/api/members",
        headers=headers,
        json={
            "username": "kid",
            "password": "short",
            "display_name": "Kid",
            "role": "viewer",
        },
    )
    assert short.status_code == 422

    created = client.post(
        "/api/members",
        headers=headers,
        json={
            "username": "kid",
            "password": NEW_PASSWORD,
            "display_name": "Kid",
            "role": "viewer",
        },
    )
    assert created.status_code == 200


def test_viewer_cannot_write_or_download_backup(client):
    token = login(client)["token"]
    finish_password_change(client, token)
    add_user("viewer1", NEW_PASSWORD, "viewer")
    viewer = login(client, "viewer1", NEW_PASSWORD)
    headers = auth_header(viewer["token"])

    look = client.get("/api/items", headers=headers)
    assert look.status_code == 200

    write = client.post(
        "/api/items",
        headers=headers,
        json={
            "name": "Nope",
            "item_type": "bill",
            "amount": 10,
            "due_date": "2026-12-01",
        },
    )
    assert write.status_code == 403

    backup = client.get("/api/backup", headers=headers)
    assert backup.status_code == 403

    plan = client.post(
        "/api/debts/plan",
        headers=headers,
        json={"strategy": "avalanche", "extra_monthly": 0},
    )
    assert plan.status_code == 200


def test_viewer_enforcement_uses_asgi_path_not_host_header(client):
    token = login(client)["token"]
    finish_password_change(client, token)
    add_user("viewer2", NEW_PASSWORD, "viewer")
    viewer = login(client, "viewer2", NEW_PASSWORD)
    headers = {
        **auth_header(viewer["token"]),
        "Host": "example.com/api/logout?x=",
    }
    write = client.post(
        "/api/items",
        headers=headers,
        json={
            "name": "Nope",
            "item_type": "bill",
            "amount": 10,
            "due_date": "2026-12-01",
        },
    )
    assert write.status_code == 403


def test_backup_and_restore_are_owner_or_partner_only(client):
    token = login(client)["token"]
    finish_password_change(client, token)
    add_user("member1", NEW_PASSWORD, "member")
    add_user("partner1", NEW_PASSWORD, "partner")

    member = login(client, "member1", NEW_PASSWORD)
    member_headers = auth_header(member["token"])
    assert client.get("/api/backup", headers=member_headers).status_code == 403
    restore = client.post(
        "/api/restore",
        headers=member_headers,
        files={"file": ("budget.db", b"SQLite format 3" + b"\x00" * 120, "application/octet-stream")},
    )
    assert restore.status_code == 403

    owner_backup = client.get("/api/backup", headers=auth_header(token))
    assert owner_backup.status_code == 200
    assert owner_backup.content.startswith(b"SQLite format 3")

    partner = login(client, "partner1", NEW_PASSWORD)
    partner_backup = client.get("/api/backup", headers=auth_header(partner["token"]))
    assert partner_backup.status_code == 200


def test_restore_rejects_oversized_upload(client):
    token = login(client)["token"]
    finish_password_change(client, token)
    huge = b"SQLite format 3" + b"\x00" * (64 * 1024 * 1024)
    response = client.post(
        "/api/restore",
        headers=auth_header(token),
        files={"file": ("budget.db", huge, "application/octet-stream")},
    )
    assert response.status_code == 413


def test_updater_disable_blocks_apply_and_reports_status(client, monkeypatch):
    token = login(client)["token"]
    finish_password_change(client, token)
    headers = auth_header(token)

    monkeypatch.setenv("BUDGET_DISABLE_UPDATER", "1")
    status = client.get("/api/update/status", headers=headers)
    assert status.status_code == 200
    body = status.json()
    assert body["updater_enabled"] is False
    assert body["can_update"] is False

    apply = client.post("/api/update/apply", headers=headers)
    assert apply.status_code == 403
    assert "turned off" in apply.json()["detail"].lower()


def test_docs_are_disabled_by_default(client):
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_security_headers_on_homepage(client):
    response = client.get("/")
    assert response.status_code == 200
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert response.headers["Referrer-Policy"] == "no-referrer"
    csp = response.headers["Content-Security-Policy"]
    assert "default-src 'self'" in csp
    assert "frame-ancestors 'none'" in csp
    assert "Household Money" in response.text


def test_safe_extract_rejects_symlink_and_zip_slip(tmp_path: Path):
    symlink_zip = tmp_path / "symlink.zip"
    with zipfile.ZipFile(symlink_zip, "w") as zf:
        info = zipfile.ZipInfo("link")
        info.create_system = 3
        info.external_attr = 0o120777 << 16
        zf.writestr(info, "target")
    dest = tmp_path / "out-symlink"
    with zipfile.ZipFile(symlink_zip, "r") as zf:
        try:
            _safe_extract_zip(zf, dest)
            raised = False
        except RuntimeError as exc:
            raised = True
            assert "symlink" in str(exc).lower()
    assert raised

    slip_zip = tmp_path / "slip.zip"
    with zipfile.ZipFile(slip_zip, "w") as zf:
        zf.writestr("../escape.txt", "nope")
    dest2 = tmp_path / "out-slip"
    with zipfile.ZipFile(slip_zip, "r") as zf:
        try:
            _safe_extract_zip(zf, dest2)
            raised = False
        except RuntimeError as exc:
            raised = True
            assert "unsafe" in str(exc).lower()
    assert raised
    assert not (tmp_path / "escape.txt").exists()


def test_import_statement_accepts_small_csv(client):
    token = login(client)["token"]
    finish_password_change(client, token)
    csv_bytes = b"Date,Description,Amount\n2026-12-01,Coffee,-4.50\n"
    response = client.post(
        "/api/import/statement",
        headers=auth_header(token),
        files={"file": ("chase.csv", io.BytesIO(csv_bytes), "text/csv")},
    )
    assert response.status_code == 200
    assert "rows" in response.json()
