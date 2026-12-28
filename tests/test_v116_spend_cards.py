from __future__ import annotations

from backend.app.bank_pdf import _parse_chase_statement
from backend.app.card_statement import (
    parse_capital_one_transactions,
    parse_card_pdf,
    parse_card_summary,
)
from backend.app.categorize import suggest_category
from backend.app.db import SessionLocal
from backend.app.models import BudgetItem, CardTransaction, Debt
from tests.conftest import auth_header, finish_password_change, login
from tests.test_card_statement import _minimal_pdf


CAPITAL_ONE_SAVOR = """
Capital One
Savor Credit Card | World Elite Mastercard ending in 1234
Nov 10, 2026 - Dec 10, 2026 | 31 days in Billing Cycle
Payment Due Date
Jan 04, 2027
New Balance
$412.55
Minimum Payment Due
$25.00
Interest Charged
$0.00
Purchases 24.74% P
JANE DOE #1234: Transactions
Trans Date Post Date Description Amount
Nov 16 Nov 18 SAMPLE MARKET $114.02
Dec 8 Dec 9 SAMPLE CAFE $12.50
Payments, Credits and Adjustments
Dec 1 Dec 1 CAPITAL ONE AUTOPAY PYMT - $200.00
OTHER NAME #5678: Transactions
Nov 20 Nov 21 SAMPLE BOOKS $18.00
Dec 3 Dec 4 SAMPLE REFUND -$5.00
"""

CAPITAL_ONE_ROLLOVER = """
Capital One
Venture Credit Card | Visa Signature ending in 9999
Dec 10, 2026 - Jan 10, 2027 | 31 days in Billing Cycle
Payment Due Date
Feb 04, 2027
New Balance $88.10
Minimum Payment Due $25.00
JANE DOE #9999: Transactions
Dec 16 Dec 17 SAMPLE SHOP $10.00
Jan 8 Jan 9 SAMPLE CAFE $5.00
"""

CITI_LIKE_STATEMENT = """
Citi Simplicity Card
Account number ending in 9999
Payment Due Date 01/15/27
New Balance $100.00
Minimum Payment Due $25.00
12/02 12/03 SAMPLE MARKET $18.40
12/10 12/11 SAMPLE CAFE $6.25
"""


def _clear_cards() -> None:
    db = SessionLocal()
    try:
        db.query(CardTransaction).delete()
        db.query(Debt).delete()
        db.query(BudgetItem).filter(BudgetItem.name.like("Card min:%")).delete(
            synchronize_session=False
        )
        db.commit()
    finally:
        db.close()


def _ready(client):
    login(client)
    finish_password_change(client)
    _clear_cards()
    return auth_header()


def test_spend_month_filter_and_available_months(client):
    headers = _ready(client)
    applied = client.post(
        "/api/cards/apply",
        headers=headers,
        json={
            "name": "Sample Rewards",
            "last4": "1234",
            "new_balance": 80.00,
            "apr": 19.99,
            "min_payment": 25.00,
            "due_date": "2026-05-12",
            "statement_date": "2026-04-18",
            "put_min_on_calendar": False,
            "transactions": [
                {
                    "date": "2026-04-03",
                    "description": "SAMPLE BOOKS",
                    "amount": 12.00,
                    "is_credit": False,
                    "category": "Shopping",
                },
                {
                    "date": "2026-05-08",
                    "description": "SAMPLE CAFE",
                    "amount": 6.50,
                    "is_credit": False,
                    "category": "Dining / coffee",
                },
            ],
        },
    )
    assert applied.status_code == 200, applied.text

    checking = client.post(
        "/api/items",
        headers=headers,
        json={
            "name": "SAMPLE HARDWARE",
            "item_type": "actual",
            "amount": 18.00,
            "due_date": "2026-04-06",
            "frequency": "once",
            "category": "Shopping",
        },
    )
    assert checking.status_code == 200, checking.text

    all_spend = client.get("/api/cards/spend", headers=headers)
    assert all_spend.status_code == 200, all_spend.text
    all_body = all_spend.json()
    assert all_body["selected_month"] == "all"
    assert all_body["available_months"] == ["2026-05", "2026-04"]
    assert all_body["count"] >= 3

    april = client.get("/api/cards/spend?month=2026-04", headers=headers)
    assert april.status_code == 200, april.text
    april_body = april.json()
    assert april_body["selected_month"] == "2026-04"
    assert april_body["available_months"] == ["2026-05", "2026-04"]
    april_desc = {row["description"] for row in april_body["items"]}
    assert "SAMPLE BOOKS" in april_desc
    assert "SAMPLE HARDWARE" in april_desc
    assert "SAMPLE CAFE" not in april_desc

    may = client.get("/api/cards/spend?month=2026-05", headers=headers)
    assert may.status_code == 200, may.text
    may_body = may.json()
    assert may_body["selected_month"] == "2026-05"
    may_desc = {row["description"] for row in may_body["items"]}
    assert may_desc == {"SAMPLE CAFE"}

    explicit_all = client.get("/api/cards/spend?month=all", headers=headers)
    assert explicit_all.status_code == 200
    assert explicit_all.json()["selected_month"] == "all"
    assert explicit_all.json()["count"] == all_body["count"]


def test_reimport_preserves_custom_card_name_and_autopay(client):
    headers = _ready(client)
    first = client.post(
        "/api/cards/apply",
        headers=headers,
        json={
            "name": "Sample Travel Card",
            "last4": "1234",
            "new_balance": 210.00,
            "apr": 18.99,
            "min_payment": 35.00,
            "due_date": "2027-01-15",
            "statement_date": "2026-12-18",
            "put_min_on_calendar": True,
            "transactions": [
                {
                    "date": "2026-12-02",
                    "description": "SAMPLE MARKET",
                    "amount": 18.40,
                    "is_credit": False,
                    "category": "Groceries / Food",
                }
            ],
        },
    )
    assert first.status_code == 200, first.text
    debt = first.json()["debt"]
    assert "Sample Travel Card" in debt["name"]
    debt_id = debt["id"]

    db = SessionLocal()
    try:
        item = (
            db.query(BudgetItem)
            .filter(BudgetItem.name.like("Card min:%"))
            .order_by(BudgetItem.id.desc())
            .first()
        )
        assert item is not None
        item.auto_pay = True
        db.commit()
        item_id = item.id
    finally:
        db.close()

    again = client.post(
        "/api/cards/apply",
        headers=headers,
        json={
            "debt_id": debt_id,
            "name": "Credit card …1234",
            "last4": "1234",
            "new_balance": 240.00,
            "apr": 18.99,
            "min_payment": 40.00,
            "due_date": "2027-02-15",
            "statement_date": "2027-01-18",
            "put_min_on_calendar": True,
            "transactions": [
                {
                    "date": "2027-01-04",
                    "description": "SAMPLE CAFE",
                    "amount": 5.25,
                    "is_credit": False,
                    "category": "Dining / coffee",
                }
            ],
        },
    )
    assert again.status_code == 200, again.text
    saved = again.json()["debt"]
    assert "Sample Travel Card" in saved["name"]
    assert "Credit card" not in saved["name"]
    assert "Chase card" not in saved["name"]

    db = SessionLocal()
    try:
        row = db.query(BudgetItem).filter(BudgetItem.id == item_id).first()
        assert row is not None
        assert bool(row.auto_pay) is True
        renamed = (
            db.query(BudgetItem)
            .filter(BudgetItem.name.like("Card min:%Sample Travel Card%"))
            .all()
        )
        assert renamed
        assert all(bool(r.auto_pay) for r in renamed)
    finally:
        db.close()

    generic_again = client.post(
        "/api/cards/apply",
        headers=headers,
        json={
            "name": "Chase card …1234",
            "last4": "1234",
            "new_balance": 240.00,
            "min_payment": 40.00,
            "due_date": "2027-02-15",
            "statement_date": "2027-01-18",
            "put_min_on_calendar": False,
            "transactions": [],
        },
    )
    assert generic_again.status_code == 200, generic_again.text
    assert "Sample Travel Card" in generic_again.json()["debt"]["name"]


def test_capital_one_summary_and_transactions_including_rollover():
    summary = parse_card_summary(CAPITAL_ONE_SAVOR)
    assert summary["card_name"] == "Capital One Savor"
    assert summary["last4"] == "1234"
    assert summary["new_balance"] == 412.55
    assert summary["min_payment"] == 25.00
    assert summary["due_date"] == "2027-01-04"
    assert summary["statement_date"] == "2026-12-10"
    assert summary["apr"] == 24.74
    assert summary["interest_charged"] == 0.0

    rows = parse_capital_one_transactions(CAPITAL_ONE_SAVOR)
    by_desc = {row.description: row for row in rows}
    assert by_desc["SAMPLE MARKET"].date.isoformat() == "2026-11-16"
    assert by_desc["SAMPLE MARKET"].amount == 114.02
    assert by_desc["SAMPLE MARKET"].is_income is False
    assert by_desc["SAMPLE CAFE"].date.isoformat() == "2026-12-08"
    assert by_desc["SAMPLE BOOKS"].date.isoformat() == "2026-11-20"
    assert by_desc["CAPITAL ONE AUTOPAY PYMT"].is_income is True
    assert by_desc["SAMPLE REFUND"].is_income is True
    assert by_desc["SAMPLE REFUND"].amount == 5.00

    rolled = parse_capital_one_transactions(CAPITAL_ONE_ROLLOVER)
    rolled_dates = {row.description: row.date.isoformat() for row in rolled}
    assert rolled_dates["SAMPLE SHOP"] == "2026-12-16"
    assert rolled_dates["SAMPLE CAFE"] == "2027-01-08"
    rolled_summary = parse_card_summary(CAPITAL_ONE_ROLLOVER)
    assert rolled_summary["card_name"] == "Capital One Venture"
    assert rolled_summary["statement_date"] == "2027-01-10"
    assert rolled_summary["due_date"] == "2027-02-04"


def test_capital_one_pdf_preview_and_citi_chase_parsers_still_work(client):
    headers = _ready(client)
    pdf = _minimal_pdf(CAPITAL_ONE_SAVOR.strip().splitlines())
    parsed = parse_card_pdf(pdf)
    assert parsed["summary"]["last4"] == "1234"
    assert parsed["summary"]["card_name"] == "Capital One Savor"
    descriptions = {row["description"] for row in parsed["transactions"]}
    assert "SAMPLE MARKET" in descriptions
    assert "SAMPLE BOOKS" in descriptions
    payments = [row for row in parsed["transactions"] if row["is_credit"]]
    assert payments

    preview = client.post(
        "/api/cards/preview",
        headers=headers,
        files={"file": ("savor.pdf", pdf, "application/pdf")},
    )
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["summary"]["last4"] == "1234"
    assert len(body["transactions"]) >= 3

    citi_rows = _parse_chase_statement(CITI_LIKE_STATEMENT, credit_like=True)
    citi_desc = {row.description: row for row in citi_rows}
    assert "SAMPLE MARKET" in citi_desc
    assert citi_desc["SAMPLE MARKET"].amount == 18.40
    citi_summary = parse_card_summary(CITI_LIKE_STATEMENT)
    assert citi_summary["last4"] == "9999"
    assert citi_summary["new_balance"] == 100.00
    assert citi_summary["due_date"] == "2027-01-15"

    chase = parse_card_summary(
        """
        Chase Sapphire
        Account Number: XXXX XXXX XXXX 4242
        Statement Date: 12/18/26
        Opening/Closing Date 11/19/26 - 12/18/26
        New Balance $1,234.56
        Minimum Payment Due $35.00
        Payment Due Date 01/15/27
        Purchases 21.49%(v)(d) $1,234.56 $25.10
        """
    )
    assert chase["card_name"] == "Chase Sapphire"
    assert chase["apr"] == 21.49
    assert chase["statement_date"] == "2026-12-18"


def test_guess_card_name_products_and_generic_fallback():
    from backend.app.card_statement import _guess_card_name

    assert _guess_card_name("Capital One Quicksilver ending in 1234") == "Capital One Quicksilver"
    assert _guess_card_name("Capital One Venture X ending in 1234") == "Capital One Venture X"
    assert _guess_card_name("Costco Anywhere Visa ending in 9999") == "Costco Anywhere Visa"
    assert _guess_card_name("Chase Sapphire Preferred") == "Chase Sapphire Preferred"
    assert _guess_card_name("Chase Sapphire Reserve") == "Chase Sapphire Reserve"
    assert _guess_card_name("Chase Freedom Flex") == "Chase Freedom Flex"
    assert _guess_card_name("Chase Freedom Unlimited") == "Chase Freedom Unlimited"
    assert _guess_card_name("Chase Disney Premier Visa") == "Chase Disney Premier Visa"
    assert _guess_card_name("Chase Marriott Bonvoy Boundless") == "Chase Marriott Bonvoy Boundless"
    assert _guess_card_name("Amazon Prime Visa") == "Amazon Prime Visa"
    assert _guess_card_name("Account ending in 1234") == "Credit card …1234"
    assert "Chase card" not in _guess_card_name("Account ending in 1234")


def test_categorizer_fuel_before_wholesale_and_dining_chains():
    assert suggest_category("COSTCO GAS #1234", False) == "Gas / Transport"
    assert suggest_category("BJS FUEL 0881", False) == "Gas / Transport"
    assert suggest_category("BJ'S FUEL", False) == "Gas / Transport"
    assert suggest_category("SAM'S FUEL", False) == "Gas / Transport"
    assert suggest_category("WAWA 123", False) == "Gas / Transport"
    assert suggest_category("WALMART SUPERCENTER", False) == "Groceries / Food"
    assert suggest_category("WM SUPERCENTER", False) == "Groceries / Food"
    assert suggest_category("WAL-MART", False) == "Groceries / Food"
    assert suggest_category("PUBLIX #445", False) == "Groceries / Food"
    assert suggest_category("COSTCO WHSE #0999", False) == "Groceries / Food"
    assert suggest_category("SONNYS BBQ", False) == "Dining / coffee"
    assert suggest_category("IHOP 221", False) == "Dining / coffee"
    assert suggest_category("CHICK-FIL-A", False) == "Dining / coffee"
    assert suggest_category("DUNKIN #12", False) == "Dining / coffee"
    assert suggest_category("OLIVE GARDEN", False) == "Dining / coffee"


def test_checking_and_card_payment_patterns_classify_as_credit_card_payment():
    assert suggest_category("AMERICAN EXPRESS ACH PMT", False) == "Credit card payment"
    assert suggest_category("AMEX ACH PMT", False) == "Credit card payment"
    assert suggest_category("BANK OF AMERICA PAYMENT", False) == "Credit card payment"
    assert suggest_category("CITI AUTOPAY", False) == "Credit card payment"
    assert suggest_category("AUTOPAY 1234 AUTO-PMT", False) == "Credit card payment"
    assert suggest_category("AUTOPAY PAYMENT", False) == "Credit card payment"
    assert suggest_category("PAYMENT - THANK YOU", False) in ("Credit card payment", "Payment")
    assert suggest_category("ONLINE PAYMENT", False) == "Credit card payment"


def test_card_spend_excludes_autopay_and_checking_card_payments(client):
    headers = _ready(client)
    applied = client.post(
        "/api/cards/apply",
        headers=headers,
        json={
            "name": "Sample Rewards",
            "last4": "1234",
            "new_balance": 90.00,
            "min_payment": 25.00,
            "put_min_on_calendar": False,
            "transactions": [
                {
                    "date": "2026-12-04",
                    "description": "SAMPLE CAFE",
                    "amount": 8.50,
                    "is_credit": False,
                    "category": "Dining / coffee",
                },
                {
                    "date": "2026-12-05",
                    "description": "AUTOPAY 1234 AUTO-PMT",
                    "amount": 90.00,
                    "is_credit": False,
                    "category": "Other",
                },
                {
                    "date": "2026-12-06",
                    "description": "PAYMENT - THANK YOU",
                    "amount": 40.00,
                    "is_credit": False,
                    "category": "Other",
                },
                {
                    "date": "2026-12-07",
                    "description": "ONLINE PAYMENT",
                    "amount": 15.00,
                    "is_credit": False,
                    "category": "Other",
                },
            ],
        },
    )
    assert applied.status_code == 200, applied.text

    for name, amount, day in (
        ("AMERICAN EXPRESS ACH PMT", 120.00, "2026-12-08"),
        ("BANK OF AMERICA PAYMENT", 75.00, "2026-12-09"),
        ("SAMPLE HARDWARE", 18.00, "2026-12-10"),
    ):
        created = client.post(
            "/api/items",
            headers=headers,
            json={
                "name": name,
                "item_type": "actual",
                "amount": amount,
                "due_date": day,
                "frequency": "once",
                "category": "Other",
            },
        )
        assert created.status_code == 200, created.text

    spend = client.get("/api/cards/spend?month=all", headers=headers)
    assert spend.status_code == 200, spend.text
    body = spend.json()
    descriptions = {row["description"] for row in body["items"]}
    assert "SAMPLE CAFE" in descriptions
    assert "SAMPLE HARDWARE" in descriptions
    assert "AUTOPAY 1234 AUTO-PMT" not in descriptions
    assert "PAYMENT - THANK YOU" not in descriptions
    assert "ONLINE PAYMENT" not in descriptions
    assert "AMERICAN EXPRESS ACH PMT" not in descriptions
    assert "BANK OF AMERICA PAYMENT" not in descriptions
    hardware = [row for row in body["items"] if row["description"] == "SAMPLE HARDWARE"]
    assert hardware and hardware[0]["category"] == "Other"
    assert body["total"] == 26.50

    db = SessionLocal()
    try:
        autopay = (
            db.query(CardTransaction)
            .filter(CardTransaction.description == "AUTOPAY 1234 AUTO-PMT")
            .first()
        )
        assert autopay is not None
        assert bool(autopay.is_credit) is True
        assert autopay.category in ("Credit card payment", "Payment")
    finally:
        db.close()


def test_card_spend_heals_miscategorized_fuel(client):
    headers = _ready(client)
    applied = client.post(
        "/api/cards/apply",
        headers=headers,
        json={
            "name": "Sample Cashback",
            "last4": "9999",
            "new_balance": 42.00,
            "min_payment": 25.00,
            "put_min_on_calendar": False,
            "transactions": [
                {
                    "date": "2026-12-04",
                    "description": "COSTCO GAS #1234",
                    "amount": 42.00,
                    "is_credit": False,
                    "category": "Groceries / Food",
                }
            ],
        },
    )
    assert applied.status_code == 200, applied.text

    spend = client.get("/api/cards/spend?month=all", headers=headers)
    assert spend.status_code == 200, spend.text
    items = spend.json()["items"]
    fuel = [row for row in items if "COSTCO GAS" in row["description"]]
    assert fuel
    assert fuel[0]["category"] == "Gas / Transport"

    db = SessionLocal()
    try:
        stored = (
            db.query(CardTransaction)
            .filter(CardTransaction.description == "COSTCO GAS #1234")
            .first()
        )
        assert stored is not None
        assert stored.category == "Gas / Transport"
    finally:
        db.close()
