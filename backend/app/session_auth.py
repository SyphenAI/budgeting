"""HttpOnly cookie sessions, token hashing, and CSRF checks."""

from __future__ import annotations

import hashlib
import os
from datetime import datetime, timedelta
from typing import Optional
from urllib.parse import urlparse

from fastapi import HTTPException, Request, Response

SESSION_COOKIE = "hm_session"
CSRF_HEADER = "x-requested-with"
CSRF_HEADER_VALUE = "xmlhttprequest"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
DEFAULT_ABSOLUTE_HOURS = 12
MIN_ABSOLUTE_HOURS = 1
MAX_ABSOLUTE_HOURS = 168
CSRF_DETAIL = "This request was blocked. Refresh the page and try again."


def hash_session_token(token: str) -> str:
    return hashlib.sha256((token or "").encode("utf-8")).hexdigest()


def absolute_session_hours() -> int:
    raw = os.environ.get("BUDGET_SESSION_HOURS", "").strip()
    try:
        hours = int(raw) if raw else DEFAULT_ABSOLUTE_HOURS
    except ValueError:
        hours = DEFAULT_ABSOLUTE_HOURS
    return max(MIN_ABSOLUTE_HOURS, min(MAX_ABSOLUTE_HOURS, hours))


def session_expiry(now: Optional[datetime] = None) -> datetime:
    now = now or datetime.utcnow()
    return now + timedelta(hours=absolute_session_hours())


def request_is_https(request: Request) -> bool:
    if (request.url.scheme or "").lower() == "https":
        return True
    forwarded = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    return forwarded == "https"


def set_session_cookie(response: Response, request: Request, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        httponly=True,
        samesite="lax",
        secure=request_is_https(request),
        path="/",
        max_age=absolute_session_hours() * 3600,
    )


def clear_session_cookie(response: Response, request: Request) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE,
        path="/",
        httponly=True,
        samesite="lax",
        secure=request_is_https(request),
    )


def session_token_from_request(request: Request) -> Optional[str]:
    cookie = (request.cookies.get(SESSION_COOKIE) or "").strip()
    if cookie:
        return cookie
    # Tests and older clients may still send a Bearer token.
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        token = auth.split(" ", 1)[1].strip()
        return token or None
    return None


def _host_of(url: str) -> str:
    try:
        parsed = urlparse(url)
    except Exception:
        return ""
    return (parsed.netloc or "").lower()


def origin_matches_request(request: Request) -> bool:
    host = (request.headers.get("host") or "").lower()
    origin = (request.headers.get("origin") or "").strip()
    if origin:
        return _host_of(origin) == host
    referer = (request.headers.get("referer") or "").strip()
    if referer:
        return _host_of(referer) == host
    return True


def enforce_csrf(request: Request) -> None:
    method = (request.method or "GET").upper()
    if method in SAFE_METHODS:
        return
    path = request.scope.get("path") or ""
    if not str(path).startswith("/api/"):
        return
    header = (request.headers.get(CSRF_HEADER) or "").strip().lower()
    if header != CSRF_HEADER_VALUE:
        raise HTTPException(status_code=403, detail=CSRF_DETAIL)
    if not origin_matches_request(request):
        raise HTTPException(status_code=403, detail=CSRF_DETAIL)
