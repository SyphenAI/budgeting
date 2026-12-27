from __future__ import annotations

from backend.app.card_statement import (
    card_preview_has_data,
    order_card_statements_for_apply,
    parse_card_summary,
)
from backend.app.db import SessionLocal
from backend.app.models import CardTransaction, Debt
from tests.conftest import CSRF, auth_header, finish_password_change, login


CHASE_LIKE_STATEMENT = """
Chase Sapphire
Account Number: XXXX XXXX XXXX 4242
Late Payment Warning: If we do not receive your minimum payment by the date
listed above, you may have to pay a late fee of up to $40.00 and your APRs may
be subject to increase to the Penalty APR of 29.99%.
Statement Date: 12/18/26
Opening/Closing Date 11/19/26 - 12/18/26
New Balance $1,234.56
Minimum Payment Due $35.00
Payment Due Date 01/15/27
Interest Charged +$42.15
TOTAL INTEREST FOR THIS PERIOD $42.15
Purchases 21.49%(v)(d) $1,234.56 $25.10
Cash Advances 28.99%(v)(d) - 0 - - 0 -
Balance Transfers 21.49%(v)(d) - 0 - - 0 -
"""


def _clear_cards() -> None:
    db = SessionLocal()
    try:
        db.query(CardTransaction).delete()
        db.query(Debt).delete()
        db.commit()
    finally:
        db.close()


def _ready(client):
    login(client)
    finish_password_change(client)
    _clear_cards()
    return auth_header()


def test_chase_purchase_apr_ignores_penalty_apr():
    summary = parse_card_summary(CHASE_LIKE_STATEMENT)
    assert summary["apr"] == 21.49
    penalty_first = parse_card_summary(
        "Penalty APR 29.99%\nPurchases 21.49%(v)(d) $10.00 $1.00"
    )
    assert penalty_first["apr"] == 21.49
    labeled = parse_card_summary("Purchase APR 24.99%\nPenalty APR of 29.99%")
    assert labeled["apr"] == 24.99


def test_chase_statement_date_and_opening_closing_range():
    summary = parse_card_summary(CHASE_LIKE_STATEMENT)
    assert summary["statement_date"] == "2026-12-18"
    only_statement_date = parse_card_summary("Statement Date: 12/18/26")
    assert only_statement_date["statement_date"] == "2026-12-18"
    four_digit = parse_card_summary("Statement Date: 12/18/2026")
    assert four_digit["statement_date"] == "2026-12-18"
    only_range = parse_card_summary("Opening/Closing Date 11/19/26 - 12/18/26")
    assert only_range["statement_date"] == "2026-12-18"
    closing = parse_card_summary("Statement Closing Date 03/15/2026")
    assert closing["statement_date"] == "2026-03-15"
    closing_short = parse_card_summary("Closing Date 04/02/26")
    assert closing_short["statement_date"] == "2026-04-02"


def test_chase_interest_charged_plus_and_period_total():
    plus = parse_card_summary("Interest Charged +$42.15")
    assert plus["interest_charged"] == 42.15
    period = parse_card_summary("TOTAL INTEREST FOR THIS PERIOD $42.15")
    assert period["interest_charged"] == 42.15
    legacy = parse_card_summary("PURCHASE INTEREST CHARGE 42.15")
    assert legacy["interest_charged"] == 42.15
    both = parse_card_summary(CHASE_LIKE_STATEMENT)
    assert both["interest_charged"] == 42.15


def test_legacy_summary_patterns_still_parse():
    text = """
    Purchase APR 24.99%
    Statement Closing Date 03/15/2026
    PURCHASE INTEREST CHARGE 12.34
    New Balance $500.00
    Minimum Payment Due $25.00
    Payment Due Date 04/12/2026
    """
    summary = parse_card_summary(text)
    assert summary["apr"] == 24.99
    assert summary["statement_date"] == "2026-03-15"
    assert summary["interest_charged"] == 12.34
    assert summary["new_balance"] == 500.00
    assert summary["min_payment"] == 25.00
    assert summary["due_date"] == "2026-04-12"


def test_order_same_card_statements_oldest_to_newest():
    rows = [
        {"last4": "4242", "statement_date": "2026-12-18", "name": "newer"},
        {"last4": "1111", "statement_date": "2026-10-20", "name": "other"},
        {"last4": "4242", "due_date": "2026-12-15", "name": "older-due"},
        {"last4": "4242", "statement_date": "2026-11-18", "name": "older"},
    ]
    ordered = order_card_statements_for_apply(rows)
    assert [r["name"] for r in ordered] == ["older", "older-due", "newer", "other"]


def test_batch_apply_keeps_newest_summary_and_dedupes_charges(client):
    headers = _ready(client)
    newer = {
        "name": "Chase Sapphire",
        "last4": "4242",
        "new_balance": 1234.56,
        "apr": 21.49,
        "min_payment": 35.00,
        "due_date": "2027-01-15",
        "statement_date": "2026-12-18",
        "last_interest": 42.15,
        "put_min_on_calendar": False,
        "transactions": [
            {
                "date": "2026-12-02",
                "description": "SAMPLE MARKET",
                "amount": 18.40,
                "is_credit": False,
                "category": "Groceries",
            },
            {
                "date": "2026-12-10",
                "description": "SAMPLE TRANSIT",
                "amount": 6.50,
                "is_credit": False,
                "category": "Transport",
            },
        ],
    }
    older = {
        "name": "Chase Sapphire",
        "last4": "4242",
        "new_balance": 980.10,
        "apr": 21.49,
        "min_payment": 30.00,
        "due_date": "2026-12-15",
        "statement_date": "2026-11-18",
        "last_interest": 11.05,
        "put_min_on_calendar": False,
        "transactions": [
            {
                "date": "2026-11-04",
                "description": "SAMPLE CAFE",
                "amount": 4.25,
                "is_credit": False,
                "category": "Dining / coffee",
            },
            {
                "date": "2026-12-02",
                "description": "SAMPLE MARKET",
                "amount": 18.40,
                "is_credit": False,
                "category": "Groceries",
            },
        ],
    }
    response = client.post(
        "/api/cards/apply-batch",
        headers=headers,
        json={"statements": [newer, older], "put_min_on_calendar": False},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["saved_statements"] == 2
    assert body["cards"] == 1
    assert body["added_transactions"] == 3

    debts = client.get("/api/debts", headers=headers)
    assert debts.status_code == 200
    cards = [d for d in debts.json() if d.get("last4") == "4242"]
    assert len(cards) == 1
    card = cards[0]
    assert card["balance"] == 1234.56
    assert card["apr"] == 21.49
    assert card["min_payment"] == 35.00
    assert card["due_date"] == "2027-01-15"
    assert card["statement_date"] == "2026-12-18"
    assert card["last_interest"] == 42.15
    assert card["txn_count"] == 3

    again = client.post(
        "/api/cards/apply-batch",
        headers=headers,
        json={"statements": [older, newer], "put_min_on_calendar": False},
    )
    assert again.status_code == 200, again.text
    assert again.json()["added_transactions"] == 0
    debts_again = client.get("/api/debts", headers=headers)
    card_again = [d for d in debts_again.json() if d.get("last4") == "4242"][0]
    assert card_again["balance"] == 1234.56
    assert card_again["txn_count"] == 3


def _minimal_pdf(lines: list[str]) -> bytes:
    def esc(text: str) -> str:
        return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    content = ["BT", "/F1 10 Tf", "50 760 Td", "12 TL"]
    for idx, line in enumerate(lines):
        if idx:
            content.append("T*")
        content.append(f"({esc(line)}) Tj")
    content.append("ET")
    stream = "\n".join(content).encode("latin-1", "replace")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for i, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs)+1}\n".encode()
    out += b"0000000000 65535 f \n"
    for off in offsets[1:]:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def test_preview_rejects_pdf_with_no_card_statement_fields(client):
    headers = _ready(client)
    empty = parse_card_summary("hello from a scanned note")
    assert card_preview_has_data({"summary": empty, "transactions": []}) is False
    pdf = _minimal_pdf(["hello from a scanned note"])
    response = client.post(
        "/api/cards/preview",
        headers=headers,
        files={"file": ("notes.pdf", pdf, "application/pdf")},
    )
    assert response.status_code == 400
    assert "credit-card statement" in response.json()["detail"].lower()


def test_single_card_apply_still_saves_one_statement(client):
    headers = _ready(client)
    response = client.post(
        "/api/cards/apply",
        headers=headers,
        json={
            "name": "Chase Freedom",
            "last4": "1111",
            "new_balance": 220.00,
            "apr": 19.99,
            "min_payment": 25.00,
            "due_date": "2026-05-12",
            "statement_date": "2026-04-18",
            "last_interest": 3.10,
            "put_min_on_calendar": False,
            "transactions": [
                {
                    "date": "2026-04-03",
                    "description": "SAMPLE BOOKS",
                    "amount": 12.00,
                    "is_credit": False,
                    "category": "Shopping",
                }
            ],
        },
    )
    assert response.status_code == 200, response.text
    debt = response.json()["debt"]
    assert debt["balance"] == 220.00
    assert debt["txn_count"] == 1
    assert CSRF["X-Requested-With"] == "XMLHttpRequest"
