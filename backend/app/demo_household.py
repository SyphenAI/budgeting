"""Safe sample household loader for newcomers exploring the app."""

from __future__ import annotations

from calendar import monthrange
from datetime import date

from sqlalchemy.orm import Session

from .models import (
    BudgetItem,
    CardTransaction,
    Debt,
    Goal,
    Household,
    ItemName,
    RecurringBill,
)

SAMPLE_BILLS = [
    ("Rent", 1450.00, 1, "Housing"),
    ("Electric", 118.00, 12, "Utilities"),
    ("Internet", 70.00, 20, "Utilities"),
    ("Car payment", 285.00, 18, "Transportation"),
    ("Car insurance", 96.00, 22, "Insurance"),
    ("Phone", 48.00, 8, "Utilities"),
    ("Groceries", 420.00, 5, "Food"),
    ("Water", 42.00, 28, "Utilities"),
]

SAMPLE_CATEGORIES = [
    ("Housing", "bill"),
    ("Utilities", "bill"),
    ("Transportation", "bill"),
    ("Insurance", "bill"),
    ("Food", "estimate"),
    ("Paycheck", "income"),
]

# Synthetic cards so Debt plan can be tried without real statements.
SAMPLE_DEBTS = [
    ("Everyday card", 380.00, 24.90, 25.00),
    ("Rewards card", 1240.00, 19.90, 35.00),
    ("Promo card", 460.00, 0.00, 40.00),
]


def household_has_real_data(db: Session, household_id: int) -> bool:
    if db.query(BudgetItem).filter(BudgetItem.household_id == household_id).first():
        return True
    if db.query(RecurringBill).filter(RecurringBill.household_id == household_id).first():
        return True
    if db.query(Goal).filter(Goal.household_id == household_id).first():
        return True
    if db.query(Debt).filter(Debt.household_id == household_id).first():
        return True
    return False


def _ensure_names(db: Session, household_id: int) -> None:
    existing = {
        (n.name or "").strip().lower()
        for n in db.query(ItemName).filter(ItemName.household_id == household_id).all()
    }
    for name, kind in SAMPLE_CATEGORIES:
        if name.lower() in existing:
            continue
        db.add(ItemName(household_id=household_id, name=name, kind=kind, is_default=False))
        existing.add(name.lower())


def load_sample_household(
    db: Session,
    household: Household,
    *,
    overwrite: bool = False,
    today: date | None = None,
) -> dict:
    today = today or date.today()
    hid = household.id
    if household_has_real_data(db, hid) and not overwrite:
        raise ValueError("HAS_DATA")

    if overwrite:
        db.query(BudgetItem).filter(BudgetItem.household_id == hid).delete()
        db.query(RecurringBill).filter(RecurringBill.household_id == hid).delete()
        db.query(Goal).filter(Goal.household_id == hid).delete()
        db.query(CardTransaction).filter(CardTransaction.household_id == hid).delete()
        db.query(Debt).filter(Debt.household_id == hid).delete()

    household.name = "Sample Household"
    household.starting_balance = 1850.00
    household.pay_frequency = "semi_monthly"
    household.pay_amount = 2200.00
    household.pay_day = 15
    household.pay_anchor_date = date(today.year, today.month, 15)
    household.onboarding_done = True

    _ensure_names(db, hid)

    for name, amount, due_day, category in SAMPLE_BILLS:
        db.add(
            RecurringBill(
                household_id=hid,
                name=name,
                amount=amount,
                due_day=due_day,
                cadence="monthly",
                category=category,
                active=True,
            )
        )
        last = monthrange(today.year, today.month)[1]
        due = date(today.year, today.month, min(due_day, last))
        db.add(
            BudgetItem(
                household_id=hid,
                name=name,
                item_type="bill",
                amount=amount,
                is_income=False,
                due_date=due,
                frequency="monthly",
                category=category,
                is_paid=due < today,
            )
        )

    # Semi-monthly paychecks this month (15th and last day).
    last = monthrange(today.year, today.month)[1]
    for payday in (date(today.year, today.month, 15), date(today.year, today.month, last)):
        db.add(
            BudgetItem(
                household_id=hid,
                name="Paycheck",
                item_type="paycheck",
                amount=2200.00,
                is_income=True,
                due_date=payday,
                frequency="once",
                category="Paycheck",
                is_paid=payday <= today,
            )
        )

    db.add(
        BudgetItem(
            household_id=hid,
            name="Bank balance",
            item_type="balance",
            amount=1850.00,
            is_income=False,
            due_date=today,
            frequency="once",
            category="",
            notes="Sample starting cash",
        )
    )
    db.add(
        BudgetItem(
            household_id=hid,
            name="Grocery run",
            item_type="actual",
            amount=86.40,
            is_income=False,
            due_date=today,
            frequency="once",
            category="Food",
        )
    )
    db.add(
        Goal(
            household_id=hid,
            name="Emergency fund",
            target_amount=3000.00,
            current_amount=450.00,
            monthly_contribution=150.00,
            notes="Sample savings goal",
        )
    )
    for name, balance, apr, min_payment in SAMPLE_DEBTS:
        db.add(
            Debt(
                household_id=hid,
                name=name,
                balance=balance,
                apr=apr,
                min_payment=min_payment,
                kind="card",
                notes="Sample debt",
            )
        )
    db.commit()
    return {
        "ok": True,
        "household": household.name,
        "pay_frequency": household.pay_frequency,
        "bills": len(SAMPLE_BILLS),
        "debts": len(SAMPLE_DEBTS),
        "message": "Sample household loaded. You can edit or delete anything.",
    }
