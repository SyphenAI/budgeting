"""Auth, upload, and deployment security helpers."""

from __future__ import annotations

import os
from typing import Optional

from fastapi import HTTPException, Request, UploadFile

MIN_PASSWORD_LENGTH = 12
PASSWORD_TOO_SHORT = f"New password must be at least {MIN_PASSWORD_LENGTH} characters"

# Household SQLite backups stay small; keep a generous cap against memory exhaustion.
MAX_RESTORE_BYTES = 64 * 1024 * 1024
# Bank CSVs and text PDFs for a household statement.
MAX_IMPORT_BYTES = 20 * 1024 * 1024

BACKUP_ROLES = frozenset({"owner", "partner", "admin"})
MUST_CHANGE_PASSWORD_ALLOWED_PATHS = frozenset(
    {
        "/api/me",
        "/api/me/password",
        "/api/logout",
    }
)
MUST_CHANGE_PASSWORD_DETAIL = "Change your password before using the rest of the app."
BACKUP_ROLE_DETAIL = "Only the owner or partner login can download or restore a backup file."
UPLOAD_TOO_LARGE_DETAIL = "That file is too large."

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; "
        "font-src 'self'; "
        "connect-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'self'; "
        "form-action 'self'"
    ),
}

# Swagger / ReDoc load assets from a CDN when docs are explicitly enabled.
DOCS_SECURITY_HEADERS = {
    **SECURITY_HEADERS,
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self' https://cdn.jsdelivr.net; "
        "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
        "img-src 'self' data: https://cdn.jsdelivr.net https://fastapi.tiangolo.com; "
        "font-src 'self' https://cdn.jsdelivr.net; "
        "connect-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'self'; "
        "form-action 'self'"
    ),
}


def env_flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


def docs_enabled() -> bool:
    return env_flag("BUDGET_ENABLE_DOCS")


def updater_disabled() -> bool:
    return env_flag("BUDGET_DISABLE_UPDATER")


def request_path(request: Request) -> str:
    """Use the ASGI path, not request.url.path (Host-header reconstruction)."""
    path = request.scope.get("path") or "/"
    if not isinstance(path, str) or not path:
        path = "/"
    return path.rstrip("/") or "/"


def password_meets_policy(password: str) -> bool:
    return len((password or "").strip()) >= MIN_PASSWORD_LENGTH


def require_new_password(password: str) -> str:
    cleaned = (password or "").strip()
    if len(cleaned) < MIN_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail=PASSWORD_TOO_SHORT)
    return cleaned


def can_manage_backup_file(role: Optional[str]) -> bool:
    return (role or "").strip().lower() in BACKUP_ROLES


def reject_oversized_content_length(request: Request, max_bytes: int) -> None:
    raw = (request.headers.get("content-length") or "").strip()
    if not raw.isdigit():
        return
    # Multipart framing adds a little overhead beyond the file bytes.
    if int(raw) > max_bytes + (1024 * 1024):
        raise HTTPException(status_code=413, detail=UPLOAD_TOO_LARGE_DETAIL)


async def read_upload_limited(file: UploadFile, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(status_code=413, detail=UPLOAD_TOO_LARGE_DETAIL)
        chunks.append(chunk)
    return b"".join(chunks)
