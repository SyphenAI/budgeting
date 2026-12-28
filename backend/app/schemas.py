from __future__ import annotations

import math
from datetime import date as Date
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator


ItemType = Literal["bill", "estimate", "paycheck", "actual", "balance"]
Frequency = Literal["once", "weekly", "biweekly", "monthly", "yearly"]


class LoginRequest(BaseModel):
    username: str
    password: str


class LoginResponse(BaseModel):
    display_name: str
    username: str
    role: str
    must_change_password: bool = False
    idle_minutes: int = 30


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1)
    new_password: str = Field(min_length=12, max_length=128)


class RescueResetRequest(BaseModel):
    rescue_code: str = Field(min_length=8, max_length=64)
    new_password: str = Field(min_length=12, max_length=128)
    username: Optional[str] = None


class HouseholdOut(BaseModel):
    id: int
    name: str
    starting_balance: float
    safety_threshold: float = 0.0
    onboarding_done: bool = False
    currency: str
    primary_age: Optional[int] = None
    partner_age: Optional[int] = None
    state: str = ""
    idle_minutes: int = 30
    has_recovery_key: bool = False
    pay_frequency: str = ""
    pay_amount: float = 0.0
    pay_day: Optional[int] = None
    pay_anchor_date: Optional[Date] = None

    class Config:
        from_attributes = True


class HouseholdUpdate(BaseModel):
    name: Optional[str] = None
    starting_balance: Optional[float] = None
    safety_threshold: Optional[float] = None
    onboarding_done: Optional[bool] = None
    primary_age: Optional[int] = None
    partner_age: Optional[int] = None
    state: Optional[str] = None
    idle_minutes: Optional[int] = None
    pay_frequency: Optional[str] = None
    pay_amount: Optional[float] = None
    pay_day: Optional[int] = None
    pay_anchor_date: Optional[Date] = None


class RecurringBillCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    amount: float = Field(gt=0)
    due_day: int = Field(default=1, ge=1, le=31)
    due_month: Optional[int] = Field(default=None, ge=1, le=12)
    cadence: Literal["monthly", "biweekly", "weekly", "yearly", "semi_monthly"] = "monthly"
    category: str = ""
    active: bool = True
    anchor_date: Optional[Date] = None


class RecurringBillUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    amount: Optional[float] = Field(default=None, gt=0)
    due_day: Optional[int] = Field(default=None, ge=1, le=31)
    due_month: Optional[int] = Field(default=None, ge=1, le=12)
    cadence: Optional[Literal["monthly", "biweekly", "weekly", "yearly", "semi_monthly"]] = None
    category: Optional[str] = None
    active: Optional[bool] = None
    anchor_date: Optional[Date] = None


class RecurringBillOut(BaseModel):
    id: int
    name: str
    amount: float
    due_day: int
    due_month: Optional[int] = None
    cadence: str
    category: str
    active: bool
    anchor_date: Optional[Date] = None

    class Config:
        from_attributes = True


class PayScheduleUpdate(BaseModel):
    pay_frequency: Literal["semi_monthly", "biweekly", "monthly"]
    pay_amount: float = Field(ge=0)
    pay_day: Optional[int] = Field(default=None, ge=1, le=31)
    pay_anchor_date: Optional[Date] = None


class DemoLoadRequest(BaseModel):
    confirm: bool = False
    overwrite: bool = False


class ItemNameOut(BaseModel):
    id: int
    name: str
    kind: str
    is_default: bool

    class Config:
        from_attributes = True


class ItemNameCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: str = "general"


class BudgetItemOut(BaseModel):
    id: int
    name: str
    item_type: str
    amount: float
    is_income: bool
    due_date: Date
    frequency: str
    notes: str
    is_paid: bool
    auto_pay: bool = False
    category: str
    is_subscription: Optional[bool] = None

    class Config:
        from_attributes = True


class BudgetItemCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    item_type: ItemType = "bill"
    amount: float
    is_income: bool = False
    due_date: Date
    frequency: Frequency = "once"
    notes: str = ""
    is_paid: bool = False
    auto_pay: bool = False
    category: str = ""
    retain_name: bool = True
    is_subscription: Optional[bool] = None

    @model_validator(mode="after")
    def amount_matches_type(self):
        # Bank balance is a snapshot of cash that day — overdraft (negative) and $0 are valid.
        if self.item_type == "balance":
            return self
        if self.amount <= 0:
            raise ValueError("Amount must be greater than 0")
        return self


class BudgetItemUpdate(BaseModel):
    name: Optional[str] = None
    item_type: Optional[ItemType] = None
    amount: Optional[float] = None
    is_income: Optional[bool] = None
    due_date: Optional[Date] = None
    frequency: Optional[Frequency] = None
    notes: Optional[str] = None
    is_paid: Optional[bool] = None
    auto_pay: Optional[bool] = None
    category: Optional[str] = None
    is_subscription: Optional[bool] = None


class CalendarDay(BaseModel):
    date: Date
    items: list[BudgetItemOut]
    # Planned path (bills + estimates + pay + actuals); orange in UI
    running_balance_est: float
    day_delta_est: float
    # Confirmed path (bank balance anchors + paychecks + actuals); green in UI
    running_balance_actual: float
    day_delta_actual: float
    # True if a bank-balance entry reset the actual track on this day
    balance_anchored: bool = False
    # Safety threshold warnings (at or below user threshold)
    warn_est: bool = False
    warn_actual: bool = False
    # Legacy alias = estimate running (older clients)
    running_balance: float
    day_delta: float


class CalendarResponse(BaseModel):
    year: int
    month: int
    starting_balance: float
    ending_balance: float
    ending_balance_est: float
    ending_balance_actual: float
    safety_threshold: float = 0.0
    warn_days_est: int = 0
    warn_days_actual: int = 0
    days: list[CalendarDay]


class EmergencyFundOut(BaseModel):
    balance: float
    target: float
    monthly_contribution: float
    deduct_from_eom: bool
    pct_funded: float


class EmergencyFundUpdate(BaseModel):
    balance: float
    target: float
    monthly_contribution: float
    deduct_from_eom: bool = True

    @field_validator("balance", "target", "monthly_contribution")
    @classmethod
    def _nonneg_finite(cls, value: float) -> float:
        if not math.isfinite(value) or value < 0:
            raise ValueError("Must be a non-negative finite number")
        return float(value)


class EmergencyFundContribute(BaseModel):
    amount: float

    @field_validator("amount")
    @classmethod
    def _finite_nonzero(cls, value: float) -> float:
        if not math.isfinite(value) or value == 0:
            raise ValueError("Amount must be a non-zero finite number")
        return float(value)


class MetricsResponse(BaseModel):
    month_income: float
    month_expenses: float
    month_estimates: float
    month_bills: float
    month_actuals: float
    month_paid: float = 0.0
    month_still_due: float = 0.0
    net: float
    by_category: dict[str, float]
    by_type: dict[str, float]
    end_of_month_cash: float = 0.0
    emergency_fund: EmergencyFundOut | None = None
    cash_after_emergency_fund: float = 0.0


class UpcomingResponse(BaseModel):
    items: list[BudgetItemOut]


class StatementRow(BaseModel):
    date: Optional[Date] = None
    description: str
    amount: float
    is_income: bool
    raw: str = ""
    category: str = "Other"
    selected: bool = True
    possible_duplicate: bool = False


class StatementParseResponse(BaseModel):
    rows: list[StatementRow]
    imported: int = 0
    message: str = ""
    bank: str = "generic"
    bank_label: str = "Generic CSV"
    skipped: int = 0
    # Helps the UI jump the calendar to where imports landed
    first_date: Optional[Date] = None
    last_date: Optional[Date] = None
    categories: list[str] = []


class ImportCommitRow(BaseModel):
    date: Date
    description: str = Field(min_length=1, max_length=200)
    amount: float = Field(gt=0)
    is_income: bool = False
    category: str = "Other"
    item_type: str = "actual"  # actual | paycheck
    source: str = ""


class ImportDebtLink(BaseModel):
    """Optional credit-card debt for paydown math (APR etc.)."""

    name: str = Field(min_length=1, max_length=120)
    apr: float = Field(default=0, ge=0, le=100)  # annual % e.g. 22.9
    balance: float = Field(default=0, ge=0)  # remaining balance if known
    min_payment: float = Field(default=0, ge=0)
    # If true and debt exists, update APR/min/balance when provided
    update_existing: bool = True


class ImportCommitRequest(BaseModel):
    rows: list[ImportCommitRow]
    bank_label: str = "Import"
    debts: list[ImportDebtLink] = []


class ImportCommitResponse(BaseModel):
    imported: int
    message: str
    first_date: Optional[Date] = None
    last_date: Optional[Date] = None
    debts_updated: int = 0
    debts_created: int = 0


# ── Goals ──────────────────────────────────────────────────────────

class GoalCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    target_amount: float = Field(gt=0)
    current_amount: float = Field(default=0, ge=0)
    target_date: Optional[Date] = None
    monthly_contribution: float = Field(default=0, ge=0)
    notes: str = ""


class GoalUpdate(BaseModel):
    name: Optional[str] = None
    target_amount: Optional[float] = None
    current_amount: Optional[float] = None
    target_date: Optional[Date] = None
    monthly_contribution: Optional[float] = None
    notes: Optional[str] = None


class GoalSaveOut(BaseModel):
    id: int
    saved_on: Date
    amount: float
    note: str = ""

    class Config:
        from_attributes = True


class GoalSaveCreate(BaseModel):
    amount: float = Field(gt=0)
    year: Optional[int] = None
    month: Optional[int] = None
    note: str = ""


class GoalOut(BaseModel):
    id: int
    name: str
    target_amount: float
    current_amount: float
    target_date: Optional[Date] = None
    monthly_contribution: float
    notes: str
    remaining: float
    percent: float
    months_to_target: Optional[int] = None
    suggested_monthly: Optional[float] = None
    eta_date: Optional[Date] = None
    on_track: Optional[bool] = None
    saved_this_month: float = 0.0
    saves: list[GoalSaveOut] = []

    class Config:
        from_attributes = True


# ── Debts / paydown ────────────────────────────────────────────────

class DebtCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    balance: float = Field(ge=0)
    apr: float = Field(default=0, ge=0)
    min_payment: float = Field(default=0, ge=0)
    notes: str = ""
    last4: str = ""
    kind: str = "card"
    due_date: Optional[Date] = None
    put_min_on_calendar: bool = False


class DebtUpdate(BaseModel):
    name: Optional[str] = None
    balance: Optional[float] = None
    apr: Optional[float] = None
    min_payment: Optional[float] = None
    notes: Optional[str] = None
    last4: Optional[str] = None
    due_date: Optional[Date] = None
    kind: Optional[str] = None


class DebtOut(BaseModel):
    id: int
    name: str
    balance: float
    apr: float
    min_payment: float
    notes: str
    last4: str = ""
    due_date: Optional[Date] = None
    statement_date: Optional[Date] = None
    last_interest: float = 0.0
    kind: str = "card"
    txn_count: int = 0

    class Config:
        from_attributes = True


class CardTxnIn(BaseModel):
    date: Date
    description: str = ""
    amount: float = Field(gt=0)
    is_credit: bool = False
    category: str = ""


class CardApplyRequest(BaseModel):
    debt_id: Optional[int] = None
    name: str = "Credit card"
    last4: str = ""
    new_balance: float = Field(ge=0)
    apr: float = Field(default=0, ge=0)
    min_payment: float = Field(default=0, ge=0)
    due_date: Optional[Date] = None
    statement_date: Optional[Date] = None
    last_interest: float = Field(default=0, ge=0)
    transactions: list[CardTxnIn] = []
    put_min_on_calendar: bool = True


class CardApplyBatchRequest(BaseModel):
    statements: list[CardApplyRequest] = Field(min_length=1, max_length=24)
    put_min_on_calendar: bool = True


class DebtPlanRequest(BaseModel):
    strategy: Literal["avalanche", "snowball", "hybrid", "minimums"] = "avalanche"
    extra_monthly: float = Field(default=0, ge=0)
    quick_win_threshold: float = Field(default=500, ge=0)


class DebtPlanStep(BaseModel):
    month: int
    date_label: str
    payments: dict[str, float]
    balances: dict[str, float]
    total_paid: float
    total_interest: float
    paid_off: list[str] = []


class DebtPayoffItem(BaseModel):
    name: str
    apr: float
    balance: float
    min_payment: float
    extra_rank: int = 0
    payoff_month: Optional[int] = None
    payoff_label: str = "—"


class DebtPlanSummary(BaseModel):
    strategy: str
    strategy_label: str
    strategy_blurb: str
    extra_monthly: float
    total_min_payments: float
    monthly_budget: float
    months: int
    total_interest: float
    total_paid: float
    debt_free_label: str
    payoff_order: list[str]
    payoff_sequence: list[DebtPayoffItem] = []
    first_paid_off: str = ""
    first_extra_target: str = ""
    paid_off: bool = True
    stalled: bool = False
    remaining_balance: float = 0.0
    warning: str = ""
    quick_win_threshold: float = 500
    steps: list[DebtPlanStep]
    # Compare strategies at a glance
    compare: Optional[dict] = None
    monthly_surplus: Optional[dict] = None
    # Soft tips from age/state profile (not tax or legal advice)
    planning_notes: list[str] = []


# ── Investments (simple) ───────────────────────────────────────────

InvestmentType = Literal[
    "401k", "ira", "brokerage", "crypto", "529", "hsa", "savings", "other"
]


class InvestmentCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    account_type: InvestmentType = "other"
    current_value: float = Field(default=0, ge=0)
    cost_basis: float = Field(default=0, ge=0)
    monthly_contribution: float = Field(default=0, ge=0)
    notes: str = ""


class InvestmentUpdate(BaseModel):
    name: Optional[str] = None
    account_type: Optional[InvestmentType] = None
    current_value: Optional[float] = None
    cost_basis: Optional[float] = None
    monthly_contribution: Optional[float] = None
    notes: Optional[str] = None


class InvestmentOut(BaseModel):
    id: int
    name: str
    account_type: str
    current_value: float
    cost_basis: float
    monthly_contribution: float
    notes: str
    last_updated: Optional[Date] = None
    gain_loss: float = 0.0
    gain_loss_pct: Optional[float] = None

    class Config:
        from_attributes = True


class SnapshotOut(BaseModel):
    """One-screen family money picture."""

    household_name: str
    cash: float  # latest bank balance anchor or starting balance
    cash_as_of: Optional[Date] = None
    investments_total: float
    debts_total: float
    goals_saved: float
    goals_target: float
    net_worth: float  # cash + investments - debts
    monthly_invest_contrib: float
    members: list[dict]
    goal_count: int
    debt_count: int
    investment_count: int


RoleName = Literal["owner", "partner", "member", "viewer"]


class MemberOut(BaseModel):
    id: int
    username: str
    display_name: str
    role: str
    must_change_password: bool = False


class MemberCreate(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=12, max_length=128)
    display_name: str = Field(default="", max_length=120)
    # owner = full control; partner = same day-to-day for spouse;
    # member = money edits; viewer = read-only
    role: RoleName = "partner"
    require_password_change: bool = False


class SubscriptionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    amount: float = Field(gt=0)
    due_date: Date
    frequency: Literal["monthly", "yearly", "weekly"] = "monthly"
    notes: str = ""


# ── Pay stub / job pay ─────────────────────────────────────────────

class JobPayCreate(BaseModel):
    employer: str = ""
    employee_label: str = ""
    frequency: Literal["weekly", "biweekly", "semimonthly", "monthly"] = "biweekly"
    gross_pay: float = Field(default=0, ge=0)
    net_pay: float = Field(default=0, ge=0)
    last_pay_date: Optional[Date] = None
    monthly_net_estimate: float = Field(default=0, ge=0)
    notes: str = ""


class JobPayOut(BaseModel):
    id: int
    employer: str
    employee_label: str
    frequency: str
    gross_pay: float
    net_pay: float
    last_pay_date: Optional[Date] = None
    monthly_net_estimate: float
    notes: str
    next_pay_dates: list[Date] = []

    class Config:
        from_attributes = True


class PayStubApplyRequest(BaseModel):
    """Apply parsed/edited pay stub values into the household budget."""

    employer: str = "Paycheck"
    net_pay: float = Field(gt=0)
    gross_pay: float = Field(default=0, ge=0)
    pay_date: Date
    frequency: Literal["weekly", "biweekly", "semimonthly", "monthly"] = "biweekly"
    create_paycheck: bool = True
    save_job_profile: bool = True
    schedule_future: int = Field(default=0, ge=0, le=12)  # extra future paychecks
    employee_label: str = ""
    notes: str = ""
