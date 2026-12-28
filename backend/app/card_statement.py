"""Credit-card statement helpers — summary fields, charges, recurring merchants.

Does not write to the calendar. Used by the Cards tracker.
"""

from __future__ import annotations

import re
from collections import defaultdict
from datetime import date
from typing import Any, Optional

from .bank_import import ParsedRow, _parse_amount, _parse_date
from .bank_pdf import _normalize_statement_text, _parse_chase_statement, parse_statement_pdf
from .categorize import looks_like_subscription, suggest_category

SKIP_SPEND_CATS = {"Payment", "Transfer", "Credit card payment", "Income"}

_CARD_PAYMENT_DESC = re.compile(
    r"auto-?pmt|autopay|payment\s*-?\s*thank(?:\s+you)?|online payment|"
    r"payment thank|payment received|statement credit|refund",
    re.I,
)


def looks_like_card_payment(description: str) -> bool:
    return bool(_CARD_PAYMENT_DESC.search(description or ""))


_SKIP_TXN = (
    "purchase interest charge",
    "interest charged",
    "late fee",
    "minimum payment",
    "new balance",
    "previous balance",
    "past due",
)


def parse_card_pdf(raw: bytes) -> dict[str, Any]:
    """Parse a credit-card PDF into summary + transactions (local text only)."""
    from .paystub import extract_pdf_text
    from .bank_pdf import _pdf_to_text

    text = _pdf_to_text(raw) or extract_pdf_text(raw)
    text = _normalize_statement_text(text or "")
    summary = parse_card_summary(text)
    rows: list[Any] = []
    if looks_like_capital_one_statement(text):
        rows = parse_capital_one_transactions(text)
    if not rows:
        rows = _parse_chase_statement(text, credit_like=True)
    if not rows:
        parsed, _detected, _msg = parse_statement_pdf(raw, bank="chase_credit")
        rows = parsed
    txns = []
    for r in rows:
        desc = (r.description or "").strip()
        if not r.date or not r.amount:
            continue
        low = desc.lower()
        if any(s in low for s in _SKIP_TXN):
            if "interest" in low and summary.get("interest_charged") in (None, 0):
                summary["interest_charged"] = round(float(r.amount), 2)
            continue
        is_credit = bool(r.is_income) or looks_like_card_payment(desc)
        txns.append(
            {
                "date": r.date.isoformat(),
                "description": desc[:200],
                "amount": round(float(r.amount), 2),
                "is_credit": is_credit,
                "category": "Payment"
                if is_credit
                else suggest_category(desc, is_income=False),
            }
        )
    recurring = find_recurring_charges(txns)
    return {
        "summary": summary,
        "transactions": txns,
        "recurring": recurring,
        "message": (
            f"Found {len(txns)} card charge(s). "
            + (
                f"New balance {summary.get('new_balance')} · "
                if summary.get("new_balance") is not None
                else ""
            )
            + (
                f"min pay {summary.get('min_payment')} · "
                if summary.get("min_payment") is not None
                else ""
            )
            + (f"APR {summary.get('apr')}%." if summary.get("apr") else "")
        ).strip(),
    }


def card_preview_has_data(parsed: dict[str, Any] | None) -> bool:
    """True when a PDF parse found a card identity, totals, or charges."""
    data = parsed or {}
    summary = data.get("summary") or {}
    if data.get("transactions"):
        return True
    return any(
        summary.get(key) not in (None, "", [])
        for key in (
            "last4",
            "new_balance",
            "min_payment",
            "due_date",
            "statement_date",
            "apr",
            "interest_charged",
        )
    )


def parse_card_summary(text: str) -> dict[str, Any]:
    t = text or ""
    out: dict[str, Any] = {
        "card_name": _guess_card_name(t),
        "last4": _find_last4(t),
        "new_balance": _money_near(
            t, r"(?:new\s+balance|current\s+balance|statement\s+balance)"
        ),
        "previous_balance": _money_near(t, r"previous\s+balance"),
        "min_payment": _money_near(t, r"minimum\s+payment(?:\s+due)?"),
        "due_date": _date_near(t, r"payment\s+due\s+date"),
        "statement_date": _statement_date(t),
        "apr": _apr_near(t),
        "interest_charged": _interest_charged(t),
    }
    return out


def _guess_card_name(text: str) -> str:
    low = text.lower()
    if "venture x" in low:
        return "Capital One Venture X"
    if "venture" in low and ("capital one" in low or "credit card" in low):
        return "Capital One Venture"
    if "quicksilver" in low:
        return "Capital One Quicksilver"
    if "savor" in low:
        return "Capital One Savor"
    if "costco anywhere" in low:
        return "Costco Anywhere Visa"
    if "sapphire reserve" in low:
        return "Chase Sapphire Reserve"
    if "sapphire preferred" in low:
        return "Chase Sapphire Preferred"
    if "sapphire" in low:
        return "Chase Sapphire"
    if "freedom unlimited" in low:
        return "Chase Freedom Unlimited"
    if "freedom flex" in low:
        return "Chase Freedom Flex"
    if "freedom" in low:
        return "Chase Freedom"
    if "disney premier" in low:
        return "Chase Disney Premier Visa"
    if "disney" in low and "visa" in low:
        return "Chase Disney Visa"
    if "marriott" in low and "boundless" in low:
        return "Chase Marriott Bonvoy Boundless"
    if "amazon" in low and "prime" in low:
        return "Amazon Prime Visa"
    if "ink business" in low or "ink cash" in low:
        return "Chase Ink"
    if "slate" in low:
        return "Chase Slate"
    last4 = _find_last4(text)
    if last4:
        return f"Credit card …{last4}"
    return "Credit card"


def _find_last4(text: str) -> str:
    patterns = (
        r"ending\s+in\s+(\d{4})",
        r"account(?:\s+number)?[:\s]+(?:[\dXx*]{4}[\s-]*){3}(\d{4})",
        r"xxxx[\s-]*xxxx[\s-]*xxxx[\s-]*(\d{4})",
        r"x{4,}\s*(\d{4})\b",
        r"#(\d{4})\s*:\s*transactions",
    )
    for p in patterns:
        m = re.search(p, text, re.I)
        if m:
            return m.group(1)
    return ""


_DATE_TOKEN = r"(\d{1,2}/\d{1,2}/\d{2,4}|\w+\s+\d{1,2},\s*\d{4})"


def _iso_date(raw: str) -> Optional[str]:
    text = (raw or "").strip().replace(".", "")
    d = _parse_date(text)
    if d:
        return d.isoformat()
    parsed = _parse_month_name_date(text)
    return parsed.isoformat() if parsed else None


def _money_near(text: str, label: str) -> Optional[float]:
    m = re.search(label + r"[:\s]*\+?\$?\s*([\d,]+\.\d{2})", text, re.I)
    if not m:
        m = re.search(r"\+?\$?\s*([\d,]+\.\d{2})[:\s]*" + label, text, re.I)
    if m:
        return _parse_amount(m.group(1))
    nearby = _lines_after_label(text, label, 4)
    for line in nearby:
        found = re.search(r"\+?\$?\s*([\d,]+\.\d{2})", line)
        if found:
            return _parse_amount(found.group(1))
    return None


def _interest_charged(text: str) -> Optional[float]:
    for label in (
        r"total\s+interest\s+for\s+this\s+period",
        r"interest\s+charged",
        r"purchase\s+interest\s+charge",
        r"interest\s+charge",
    ):
        val = _money_near(text, label)
        if val is not None:
            return val
    return None


def _apr_value(raw: str) -> Optional[float]:
    try:
        val = float(raw)
    except ValueError:
        return None
    if 0 < val < 80:
        return round(val, 2)
    return None


def _apr_match_is_penalty(text: str, match: re.Match) -> bool:
    window = text[max(0, match.start() - 32) : match.start()].lower()
    return "penalty" in window


def _apr_near(text: str) -> Optional[float]:
    purchase_row = re.search(
        r"purchases\s+([\d]{1,2}(?:\.\d{1,4})?)\s*%",
        text,
        re.I,
    )
    if purchase_row:
        val = _apr_value(purchase_row.group(1))
        if val is not None:
            return val
    for pat in (
        r"purchase\s+apr[:\s]*([\d.]+)\s*%",
        r"purchase\s+apr[\s\S]{0,80}?([\d]{1,2}\.[\d]{1,2})\s*%",
        r"annual\s+percentage\s+rate\s*\(?\s*apr\s*\)?[:\s]*([\d.]+)\s*%",
        r"variable\s+apr[:\s]*([\d.]+)\s*%",
        r"apr[:\s]*([\d.]+)\s*%",
        r"([\d.]+)\s*%\s*(?:purchase|variable)",
    ):
        for m in re.finditer(pat, text, re.I):
            if _apr_match_is_penalty(text, m):
                continue
            val = _apr_value(m.group(1))
            if val is not None:
                return val
    return None


def _statement_date(text: str) -> Optional[str]:
    t = text or ""
    cycle = _capital_one_billing_cycle(t)
    if cycle:
        return cycle[1].isoformat()
    m = re.search(r"statement\s+closing\s+date[:\s]*" + _DATE_TOKEN, t, re.I)
    if m:
        iso = _iso_date(m.group(1))
        if iso:
            return iso
    m = re.search(
        r"opening\s*/\s*closing\s+date[:\s]*"
        + _DATE_TOKEN
        + r"\s*[-–—]\s*"
        + _DATE_TOKEN,
        t,
        re.I,
    )
    if m:
        iso = _iso_date(m.group(2))
        if iso:
            return iso
    m = re.search(r"(?<!closing\s)statement\s+date[:\s]*" + _DATE_TOKEN, t, re.I)
    if m:
        iso = _iso_date(m.group(1))
        if iso:
            return iso
    # "Opening/Closing Date" contains "Closing Date"; skip that pair so the
    # opening day is not treated as the statement date.
    m = re.search(
        r"(?<!opening/)closing\s+date[:\s]*" + _DATE_TOKEN,
        t,
        re.I,
    )
    if m:
        iso = _iso_date(m.group(1))
        if iso:
            return iso
    return None


def _date_near(text: str, label: str) -> Optional[str]:
    m = re.search(
        label + r"[:\s]*" + _DATE_TOKEN,
        text,
        re.I,
    )
    if m:
        iso = _iso_date(m.group(1))
        if iso:
            return iso
    nearby = _lines_after_label(text, label, 4)
    for line in nearby:
        found = re.search(_DATE_TOKEN, line, re.I)
        if found:
            iso = _iso_date(found.group(1))
            if iso:
                return iso
        loose = re.search(
            r"((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},\s*\d{4})",
            line,
            re.I,
        )
        if loose:
            iso = _iso_date(loose.group(1).replace(".", ""))
            if iso:
                return iso
    return None


def _lines_after_label(text: str, label: str, count: int = 4) -> list[str]:
    m = re.search(label, text or "", re.I)
    if not m:
        return []
    rest = (text or "")[m.end() :]
    lines = rest.splitlines()
    out: list[str] = []
    if lines:
        first = lines[0].strip(" :\t")
        if first:
            out.append(first)
        for line in lines[1 : count + 1]:
            cleaned = line.strip()
            if cleaned:
                out.append(cleaned)
    return out[:count]


_CAPONE_MONTHS = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}

_CAPONE_MON = (
    r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|"
    r"Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
)

_CAPONE_CYCLE = re.compile(
    rf"({_CAPONE_MON})\.?\s+(\d{{1,2}}),\s*(\d{{4}})"
    rf"\s*[-–—]\s*"
    rf"({_CAPONE_MON})\.?\s+(\d{{1,2}}),\s*(\d{{4}})",
    re.I,
)

_CAPONE_TXN = re.compile(
    rf"^({_CAPONE_MON})\.?\s+(\d{{1,2}})"
    rf"(?:\s+({_CAPONE_MON})\.?\s+(\d{{1,2}}))?"
    rf"\s+(.+?)\s+"
    rf"(-?\s*\$\s*[\d,]+\.\d{{2}}|\$?\s*-[\d,]+\.\d{{2}}|\(\s*\$?[\d,]+\.\d{{2}}\s*\))\s*$",
    re.I,
)

_CAPONE_DATE_PREFIX = re.compile(
    rf"^({_CAPONE_MON})\.?\s+(\d{{1,2}})"
    rf"(?:\s+({_CAPONE_MON})\.?\s+(\d{{1,2}}))?"
    rf"\s+(.+)$",
    re.I,
)

_CAPONE_AMOUNT_ONLY = re.compile(
    r"^(-?\s*\$\s*[\d,]+\.\d{2}|\$?\s*-[\d,]+\.\d{2}|\(\s*\$?[\d,]+\.\d{2}\s*\))$"
)


def _parse_month_name_date(raw: str) -> Optional[date]:
    m = re.match(
        rf"^({_CAPONE_MON})\.?\s+(\d{{1,2}}),?\s*(\d{{4}})$",
        (raw or "").strip(),
        re.I,
    )
    if not m:
        return None
    month = _CAPONE_MONTHS.get(m.group(1).lower().rstrip("."))
    if not month:
        return None
    try:
        return date(int(m.group(3)), month, int(m.group(2)))
    except ValueError:
        return None


def looks_like_capital_one_statement(text: str) -> bool:
    low = (text or "").lower()
    if "capital one" in low or "capitalone.com" in low:
        return True
    if "days in billing cycle" in low:
        return True
    if re.search(
        r"\b(savor|venture x|venture|quicksilver)\b.{0,80}ending in \d{4}",
        low,
    ):
        return True
    return False


def _capital_one_billing_cycle(text: str) -> Optional[tuple[date, date]]:
    m = _CAPONE_CYCLE.search(text or "")
    if not m:
        return None
    start = _parse_month_name_date(f"{m.group(1)} {m.group(2)}, {m.group(3)}")
    end = _parse_month_name_date(f"{m.group(4)} {m.group(5)}, {m.group(6)}")
    if start and end:
        return start, end
    return None


def _capital_one_year_for_month(month: int, start: Optional[date], end: Optional[date]) -> int:
    if start and end:
        if start.year != end.year:
            return start.year if month >= start.month else end.year
        return end.year
    if end:
        return end.year
    if start:
        return start.year
    return date.today().year


def _capital_one_txn_date(
    mon: str,
    day: str,
    start: Optional[date],
    end: Optional[date],
) -> Optional[date]:
    month = _CAPONE_MONTHS.get((mon or "").lower().rstrip("."))
    if not month:
        return None
    year = _capital_one_year_for_month(month, start, end)
    try:
        return date(year, month, int(day))
    except ValueError:
        return None


def _capital_one_amount(raw: str) -> tuple[Optional[float], bool]:
    text = (raw or "").strip()
    is_credit = bool(re.search(r"^-|\(\s*\$?", text) or text.startswith("-") or "- $" in text or "-$" in text)
    cleaned = text.replace("(", "").replace(")", "").replace("$", "").replace(",", "").replace(" ", "")
    try:
        value = float(cleaned)
    except ValueError:
        parsed = _parse_amount(text.replace("(", "").replace(")", ""))
        if parsed is None:
            return None, False
        value = float(parsed)
        is_credit = is_credit or value < 0
    if value < 0:
        is_credit = True
    return abs(value), is_credit


def parse_capital_one_transactions(text: str) -> list[ParsedRow]:
    """Parse Capital One card charges from extracted statement text."""
    cycle = _capital_one_billing_cycle(text)
    start, end = cycle if cycle else (None, None)
    rows: list[ParsedRow] = []
    in_payments = False
    pending: Optional[dict[str, Any]] = None
    amount_re = re.compile(
        r"(-?\s*\$\s*[\d,]+\.\d{2}|\$?\s*-[\d,]+\.\d{2}|\(\s*\$?[\d,]+\.\d{2}\s*\))"
    )

    def add_row(dval: Optional[date], desc: str, amount_raw: str, raw_line: str) -> None:
        amount, credit_amt = _capital_one_amount(amount_raw)
        desc = (desc or "").strip()
        if not dval or not amount or not desc:
            return
        low = desc.lower()
        if any(s in low for s in _SKIP_TXN) or low.startswith("total "):
            return
        is_credit = bool(
            in_payments
            or credit_amt
            or re.search(r"payment|autopay|thank you|statement credit|refund", low)
        )
        rows.append(
            ParsedRow(
                date=dval,
                description=desc[:200],
                amount=round(float(amount), 2),
                is_income=is_credit,
                raw=raw_line,
            )
        )

    skip_headers = (
        "trans date",
        "post date",
        "visit capitalone.com",
        "page ",
    )

    for line in (text or "").splitlines():
        line = re.sub(r"\s+", " ", line).strip()
        if not line:
            continue
        low = line.lower()
        if "payments, credits and adjustments" in low:
            pending = None
            in_payments = True
            continue
        if re.search(r"#\d{4}\s*:\s*transactions", low) or low.endswith(": transactions"):
            pending = None
            in_payments = False
            continue
        if low in ("fees", "interest charged", "interest charge"):
            pending = None
            continue
        if any(low.startswith(h) for h in skip_headers) and not _CAPONE_DATE_PREFIX.match(line):
            continue

        if pending and (
            _CAPONE_AMOUNT_ONLY.match(line) or _CAPONE_AMOUNT_ONLY.match(line.replace(" ", ""))
        ):
            add_row(pending["date"], pending["desc"], line, pending.get("raw") or line)
            pending = None
            continue

        matched = _CAPONE_TXN.match(line)
        if matched:
            pending = None
            dval = _capital_one_txn_date(matched.group(1), matched.group(2), start, end)
            add_row(dval, matched.group(5), matched.group(6), line)
            continue

        prefix = _CAPONE_DATE_PREFIX.match(line)
        if prefix:
            dval = _capital_one_txn_date(prefix.group(1), prefix.group(2), start, end)
            rest = prefix.group(5) or ""
            amounts = list(amount_re.finditer(rest))
            if amounts and dval:
                pick = amounts[-1]
                add_row(dval, rest[: pick.start()].strip(), pick.group(1), line)
                pending = None
            elif dval:
                pending = {"date": dval, "desc": rest, "raw": line}
            continue

        if pending:
            extra_amt = re.search(amount_re.pattern + r"\s*$", line)
            if extra_amt:
                pending["desc"] = (
                    (pending.get("desc") or "") + " " + line[: extra_amt.start()]
                ).strip()
                add_row(
                    pending["date"],
                    pending["desc"],
                    extra_amt.group(1),
                    pending.get("raw") or line,
                )
                pending = None
            else:
                pending["desc"] = ((pending.get("desc") or "") + " " + line).strip()

    return rows


def card_apply_group_key(
    last4: str = "",
    debt_id: Optional[int] = None,
    name: str = "",
) -> str:
    digits = (last4 or "").strip()[-4:]
    if digits:
        return f"last4:{digits}"
    if debt_id:
        return f"debt:{int(debt_id)}"
    return f"name:{(name or '').strip().lower()}"


def card_apply_sort_date(statement_date: Any = None, due_date: Any = None) -> str:
    for raw in (statement_date, due_date):
        if raw is None or raw == "":
            continue
        if hasattr(raw, "isoformat"):
            return raw.isoformat()
        text = str(raw).strip()
        if text:
            return text[:10]
    return ""


def order_card_statements_for_apply(items: list[Any]) -> list[Any]:
    """Oldest-to-newest within each card so the newest summary is applied last."""

    def _field(item: Any, *names: str) -> Any:
        for name in names:
            if isinstance(item, dict) and name in item and item.get(name) not in (None, ""):
                return item.get(name)
            if hasattr(item, name):
                val = getattr(item, name)
                if val not in (None, ""):
                    return val
        return None

    grouped: dict[str, list[tuple[str, int, Any]]] = {}
    order: list[str] = []
    for idx, item in enumerate(items):
        summary = item.get("summary") if isinstance(item, dict) else None
        last4 = _field(item, "last4") or (summary or {}).get("last4") or ""
        debt_id = _field(item, "debt_id", "matched_debt_id")
        name = _field(item, "name", "card_name") or (summary or {}).get("card_name") or ""
        key = card_apply_group_key(str(last4 or ""), debt_id, str(name or ""))
        stmt = _field(item, "statement_date") or (summary or {}).get("statement_date")
        due = _field(item, "due_date") or (summary or {}).get("due_date")
        sort_date = card_apply_sort_date(stmt, due) or "0000-00-00"
        if key not in grouped:
            grouped[key] = []
            order.append(key)
        grouped[key].append((sort_date, idx, item))
    out: list[Any] = []
    for key in order:
        rows = grouped[key]
        rows.sort(key=lambda row: (row[0], row[1]))
        out.extend(row[2] for row in rows)
    return out


def merchant_key(description: str, amount: float | None = None) -> str:
    d = (description or "").upper()
    d = re.sub(r"AMZN\.COM/BILL\S*", "AMAZON", d)
    d = re.sub(r"AMAZON\s+MKTPL\S*", "AMAZON MARKETPLACE", d)
    d = re.sub(r"AMAZON\.COM\S*", "AMAZON", d)
    # Apple bills the same APPLE.COM/BILL for iCloud, Apple One, etc. — keep amount so they don't merge.
    if "APPLE" in d and ("BILL" in d or "ITUNES" in d or "APPLE.COM" in d):
        if amount is not None:
            return f"APPLE.COM/BILL {float(amount):.2f}"
        return "APPLE.COM/BILL"
    d = re.sub(r"APPLE\.COM/\S*", "APPLE", d)
    d = re.sub(r"\b\d{4,}\b", " ", d)
    d = re.sub(r"[^A-Z0-9 &+]", " ", d)
    d = re.sub(r"\s+", " ", d).strip()
    tokens = [
        t
        for t in d.split()
        if t not in {"THE", "AND", "WWW", "COM", "BILL"} and not re.fullmatch(r"\d{3,}", t)
    ]
    return " ".join(tokens[:4]) or d[:40]


def find_recurring_charges(txns: list[dict]) -> list[dict[str, Any]]:
    """Group similar merchants that show up more than once (or look like a sub)."""
    groups: dict[str, list[dict]] = defaultdict(list)
    for t in txns:
        if t.get("is_credit"):
            continue
        key = merchant_key(t.get("description") or "", t.get("amount"))
        if not key:
            continue
        groups[key].append(t)

    out: list[dict[str, Any]] = []
    for key, rows in groups.items():
        months = {(r.get("date") or "")[:7] for r in rows if r.get("date")}
        amounts = [float(r["amount"]) for r in rows]
        avg = round(sum(amounts) / len(amounts), 2)
        looks_sub = looks_like_subscription(key, rows[0].get("category") or "")
        if len(months) < 2 and not looks_sub and len(rows) < 2:
            continue
        if len(rows) == 1 and not looks_sub:
            continue
        last = max(rows, key=lambda r: r.get("date") or "")
        out.append(
            {
                "merchant": key.title(),
                "count": len(rows),
                "months": len(months),
                "typical_amount": avg,
                "last_date": last.get("date"),
                "last_description": last.get("description"),
                "key": key,
                "looks_like_subscription": looks_sub,
                "guessed": len(months) >= 2 or looks_sub,
            }
        )
    out.sort(key=lambda r: (-r["count"], -r["typical_amount"]))
    return out


def analyze_card_spend(rows: list[dict]) -> dict:
    """rows: date, description, amount, is_credit, category, card_name, last4"""
    spend = []
    for r in rows:
        if r.get("is_credit"):
            continue
        cat = r.get("category") or suggest_category(r.get("description") or "", False)
        if cat in SKIP_SPEND_CATS:
            continue
        desc = (r.get("description") or "").lower()
        if "thank you" in desc or "automatic payment" in desc or looks_like_card_payment(desc):
            continue
        spend.append({**r, "category": cat, "key": merchant_key(r.get("description") or "", r.get("amount"))})

    total = round(sum(float(r["amount"]) for r in spend), 2)
    by_cat: dict[str, dict] = {}
    by_card: dict[str, dict] = {}
    by_merch: dict[str, dict] = {}
    for r in spend:
        amt = float(r["amount"])
        cat = r["category"] or "Other"
        card = r.get("card_name") or "Card"
        last4 = r.get("last4") or ""
        ck = f"{card}|{last4}"
        mk = r.get("key") or (r.get("description") or "Unknown")[:40]
        by_cat.setdefault(cat, {"category": cat, "amount": 0.0, "count": 0})
        by_cat[cat]["amount"] += amt
        by_cat[cat]["count"] += 1
        by_card.setdefault(ck, {"name": card, "last4": last4, "amount": 0.0, "count": 0})
        by_card[ck]["amount"] += amt
        by_card[ck]["count"] += 1
        by_merch.setdefault(mk, {"merchant": mk.title() if mk == mk.upper() else mk, "amount": 0.0, "count": 0, "category": cat, "cards": set()})
        by_merch[mk]["amount"] += amt
        by_merch[mk]["count"] += 1
        by_merch[mk]["cards"].add(card)

    def _pct(n):
        return round(100.0 * n / total, 1) if total else 0.0

    cats = sorted(by_cat.values(), key=lambda x: -x["amount"])
    for c in cats:
        c["amount"] = round(c["amount"], 2)
        c["pct"] = _pct(c["amount"])
    cards = sorted(by_card.values(), key=lambda x: -x["amount"])
    for c in cards:
        c["amount"] = round(c["amount"], 2)
        c["pct"] = _pct(c["amount"])
    merchants = []
    for m in sorted(by_merch.values(), key=lambda x: -x["amount"])[:40]:
        merchants.append(
            {
                "merchant": m["merchant"],
                "amount": round(m["amount"], 2),
                "count": m["count"],
                "category": m["category"],
                "cards": sorted(m["cards"]),
                "pct": _pct(m["amount"]),
            }
        )
    dining = next((c for c in cats if c["category"] == "Dining / coffee"), None)
    items = []
    for r in sorted(
        spend,
        key=lambda x: (x.get("date") or "", x.get("description") or ""),
        reverse=True,
    ):
        card_name = r.get("card_name") or "Card"
        source = r.get("source") or (
            "checking" if card_name == "Checking / bank" else "card"
        )
        items.append(
            {
                "date": r.get("date") or "",
                "description": r.get("description") or "",
                "amount": round(float(r["amount"]), 2),
                "category": r.get("category") or "Other",
                "card_name": card_name,
                "last4": r.get("last4") or "",
                "source": source,
            }
        )
    return {
        "total": total,
        "count": len(spend),
        "by_category": cats,
        "by_card": cards,
        "merchants": merchants,
        "items": items,
        "dining_total": dining["amount"] if dining else 0,
        "dining_count": dining["count"] if dining else 0,
    }
