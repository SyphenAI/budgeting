"""CSV export helpers with formula-injection neutralization."""

from __future__ import annotations

import csv
import io
from calendar import monthrange
from datetime import date
from typing import Iterable, Sequence

from sqlalchemy.orm import Session

from .models import BudgetItem

FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def sanitize_csv_cell(value: object) -> str:
    """Prefix spreadsheet formula starters so Excel/Sheets treat them as text."""
    if value is None:
        text = ""
    else:
        text = str(value)
    if text[:1] in FORMULA_PREFIXES:
        return "'" + text
    return text


def _write_csv(headers: Sequence[str], rows: Iterable[Sequence[object]]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow([sanitize_csv_cell(h) for h in headers])
    for row in rows:
        writer.writerow([sanitize_csv_cell(cell) for cell in row])
    return buf.getvalue()


def transactions_csv(db: Session, household_id: int) -> str:
    items = (
        db.query(BudgetItem)
        .filter(BudgetItem.household_id == household_id)
        .order_by(BudgetItem.due_date, BudgetItem.id)
        .all()
    )
    rows = []
    for item in items:
        rows.append(
            [
                item.due_date.isoformat() if item.due_date else "",
                item.name or "",
                item.item_type or "",
                f"{float(item.amount):.2f}",
                "income" if item.is_income else "expense",
                item.category or "",
                item.frequency or "once",
                "yes" if item.is_paid else "no",
                item.notes or "",
            ]
        )
    return _write_csv(
        [
            "date",
            "name",
            "type",
            "amount",
            "direction",
            "category",
            "frequency",
            "paid",
            "notes",
        ],
        rows,
    )


def monthly_summary_csv(db: Session, household_id: int) -> str:
    items = (
        db.query(BudgetItem)
        .filter(BudgetItem.household_id == household_id)
        .order_by(BudgetItem.due_date, BudgetItem.id)
        .all()
    )
    buckets: dict[tuple[int, int], dict[str, float]] = {}
    for item in items:
        if not item.due_date or item.item_type == "balance":
            continue
        key = (item.due_date.year, item.due_date.month)
        bucket = buckets.setdefault(
            key,
            {"income": 0.0, "expenses": 0.0, "bills": 0.0, "actuals": 0.0, "count": 0},
        )
        amount = float(item.amount or 0)
        bucket["count"] += 1
        if item.is_income:
            bucket["income"] += amount
        else:
            bucket["expenses"] += amount
            if item.item_type == "bill":
                bucket["bills"] += amount
            elif item.item_type == "actual":
                bucket["actuals"] += amount

    rows = []
    for year, month in sorted(buckets):
        b = buckets[(year, month)]
        last = monthrange(year, month)[1]
        rows.append(
            [
                f"{year:04d}-{month:02d}",
                date(year, month, 1).isoformat(),
                date(year, month, last).isoformat(),
                f"{b['income']:.2f}",
                f"{b['expenses']:.2f}",
                f"{b['income'] - b['expenses']:.2f}",
                f"{b['bills']:.2f}",
                f"{b['actuals']:.2f}",
                int(b["count"]),
            ]
        )
    return _write_csv(
        [
            "month",
            "start",
            "end",
            "income",
            "expenses",
            "net",
            "bills",
            "actuals",
            "item_count",
        ],
        rows,
    )
