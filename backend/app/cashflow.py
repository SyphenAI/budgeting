"""Pay schedules, recurring-bill due dates, and paycheck cash-flow windows.

Semi-monthly pay is the 15th and the last calendar day of the month, including
28/29-day Februaries and 30/31-day months.
"""

from __future__ import annotations

from calendar import monthrange
from datetime import date, timedelta
from typing import Any, Iterable, Optional

PAY_FREQUENCIES = ("semi_monthly", "biweekly", "monthly")
BILL_CADENCES = ("monthly", "biweekly", "weekly", "yearly", "semi_monthly")


def last_day_of_month(year: int, month: int) -> int:
    return monthrange(year, month)[1]


def clamp_day(year: int, month: int, day: int) -> date:
    last = last_day_of_month(year, month)
    return date(year, month, min(max(int(day or 1), 1), last))


def add_months(d: date, months: int, day: Optional[int] = None) -> date:
    y = d.year + (d.month - 1 + months) // 12
    m = (d.month - 1 + months) % 12 + 1
    return clamp_day(y, m, day if day is not None else d.day)


def semi_monthly_paydays(year: int, month: int) -> tuple[date, date]:
    """15th and the last day of the month (handles Feb / 30 / 31)."""
    return date(year, month, 15), date(year, month, last_day_of_month(year, month))


def _month_iter(start: date, end: date) -> Iterable[tuple[int, int]]:
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        yield y, m
        m += 1
        if m > 12:
            m = 1
            y += 1


def _window(
    start: date,
    end: date,
    payday: date,
    label: str,
    pay_amount: float,
    pay_count: int = 1,
) -> dict[str, Any]:
    return {
        "start": start,
        "end": end,
        "payday": payday,
        "label": label,
        "pay_amount": round(float(pay_amount) * pay_count, 2),
        "pay_count": pay_count,
    }


def _semi_monthly_window_containing(d: date, pay_amount: float) -> dict[str, Any]:
    last = last_day_of_month(d.year, d.month)
    if d.day <= 15:
        start, end = date(d.year, d.month, 1), date(d.year, d.month, 15)
        payday = date(d.year, d.month, 15)
        label = f"{start.strftime('%b')} 1–15"
    else:
        start, end = date(d.year, d.month, 16), date(d.year, d.month, last)
        payday = date(d.year, d.month, last)
        label = f"{start.strftime('%b')} 16–{last}"
    return _window(start, end, payday, label, pay_amount)


def _next_semi_monthly_window(current: dict[str, Any], pay_amount: float) -> dict[str, Any]:
    nxt = current["end"] + timedelta(days=1)
    return _semi_monthly_window_containing(nxt, pay_amount)


def _biweekly_payday_on_or_before(d: date, anchor: date) -> date:
    delta = (d - anchor).days
    if delta >= 0:
        return anchor + timedelta(days=(delta // 14) * 14)
    steps = (-delta + 13) // 14
    return anchor - timedelta(days=steps * 14)


def _biweekly_window_containing(d: date, anchor: date, pay_amount: float) -> dict[str, Any]:
    payday = _biweekly_payday_on_or_before(d, anchor)
    start = payday
    end = payday + timedelta(days=13)
    label = f"{start.isoformat()} – {end.isoformat()}"
    return _window(start, end, payday, label, pay_amount)


def _monthly_payday(year: int, month: int, pay_day: int) -> date:
    return clamp_day(year, month, pay_day)


def _monthly_window_containing(d: date, pay_day: int, pay_amount: float) -> dict[str, Any]:
    this_pay = _monthly_payday(d.year, d.month, pay_day)
    if d >= this_pay:
        start = this_pay
        nxt = add_months(this_pay, 1, pay_day)
        end = nxt - timedelta(days=1)
        payday = this_pay
    else:
        prev = add_months(this_pay, -1, pay_day)
        start = prev
        end = this_pay - timedelta(days=1)
        payday = prev
    label = f"{start.isoformat()} – {end.isoformat()}"
    return _window(start, end, payday, label, pay_amount)


def pay_windows(
    today: date,
    frequency: str,
    pay_amount: float,
    *,
    pay_day: Optional[int] = None,
    anchor: Optional[date] = None,
    count: int = 4,
) -> list[dict[str, Any]]:
    """Current pay window plus the next ``count - 1`` windows."""
    freq = (frequency or "").strip().lower()
    n = max(1, min(int(count or 4), 12))
    amount = float(pay_amount or 0)
    windows: list[dict[str, Any]] = []

    if freq == "semi_monthly":
        cur = _semi_monthly_window_containing(today, amount)
        windows.append(cur)
        for _ in range(n - 1):
            cur = _next_semi_monthly_window(cur, amount)
            windows.append(cur)
        return windows

    if freq == "biweekly":
        start_anchor = anchor or today
        cur = _biweekly_window_containing(today, start_anchor, amount)
        windows.append(cur)
        for _ in range(n - 1):
            nxt_day = cur["end"] + timedelta(days=1)
            cur = _biweekly_window_containing(nxt_day, start_anchor, amount)
            windows.append(cur)
        return windows

    if freq == "monthly":
        day = int(pay_day or (anchor.day if anchor else 1))
        cur = _monthly_window_containing(today, day, amount)
        windows.append(cur)
        for _ in range(n - 1):
            nxt_day = cur["end"] + timedelta(days=1)
            cur = _monthly_window_containing(nxt_day, day, amount)
            windows.append(cur)
        return windows

    return []


def bill_due_dates(
    *,
    cadence: str,
    due_day: int,
    start: date,
    end: date,
    anchor: Optional[date] = None,
    due_month: Optional[int] = None,
) -> list[date]:
    """Due dates for one recurring bill that fall inside [start, end]."""
    cad = (cadence or "monthly").strip().lower()
    day = int(due_day or 1)
    dates: list[date] = []

    if cad == "monthly":
        for y, m in _month_iter(start, end):
            due = clamp_day(y, m, day)
            if start <= due <= end:
                dates.append(due)
        return dates

    if cad == "semi_monthly":
        for y, m in _month_iter(start, end):
            for due in semi_monthly_paydays(y, m):
                if start <= due <= end:
                    dates.append(due)
        return dates

    if cad == "yearly":
        month = int(due_month or (anchor.month if anchor else 1))
        for y in range(start.year, end.year + 1):
            due = clamp_day(y, month, day)
            if start <= due <= end:
                dates.append(due)
        return dates

    step = 14 if cad == "biweekly" else 7 if cad == "weekly" else 0
    if step <= 0:
        return dates
    origin = anchor or start
    cur = origin
    if cur > start:
        while cur - timedelta(days=step) >= start - timedelta(days=step * 2):
            prev = cur - timedelta(days=step)
            if prev < start and cur >= start:
                break
            cur = prev
            if cur < start - timedelta(days=step * 4):
                break
    while cur < start:
        cur += timedelta(days=step)
    while cur <= end:
        dates.append(cur)
        cur += timedelta(days=step)
    return dates


def forecast_windows(
    today: date,
    frequency: str,
    pay_amount: float,
    bills: list[Any],
    *,
    pay_day: Optional[int] = None,
    anchor: Optional[date] = None,
    count: int = 4,
) -> list[dict[str, Any]]:
    windows = pay_windows(
        today,
        frequency,
        pay_amount,
        pay_day=pay_day,
        anchor=anchor,
        count=count,
    )
    out: list[dict[str, Any]] = []
    for win in windows:
        due_rows = []
        bills_total = 0.0
        for bill in bills:
            if not bool(getattr(bill, "active", True)):
                continue
            dates = bill_due_dates(
                cadence=getattr(bill, "cadence", "monthly") or "monthly",
                due_day=int(getattr(bill, "due_day", 1) or 1),
                start=win["start"],
                end=win["end"],
                anchor=getattr(bill, "anchor_date", None),
                due_month=getattr(bill, "due_month", None),
            )
            for due in dates:
                amount = float(getattr(bill, "amount", 0) or 0)
                bills_total += amount
                due_rows.append(
                    {
                        "id": getattr(bill, "id", None),
                        "name": getattr(bill, "name", ""),
                        "amount": round(amount, 2),
                        "due_date": due.isoformat(),
                        "category": getattr(bill, "category", "") or "",
                        "cadence": getattr(bill, "cadence", "monthly") or "monthly",
                    }
                )
        due_rows.sort(key=lambda r: (r["due_date"], r["name"].lower()))
        paycheck = float(win["pay_amount"])
        leftover = round(paycheck - bills_total, 2)
        out.append(
            {
                "start": win["start"].isoformat(),
                "end": win["end"].isoformat(),
                "payday": win["payday"].isoformat(),
                "label": win["label"],
                "paycheck": round(paycheck, 2),
                "pay_count": win["pay_count"],
                "bills": due_rows,
                "bills_total": round(bills_total, 2),
                "leftover": leftover,
            }
        )
    return out
