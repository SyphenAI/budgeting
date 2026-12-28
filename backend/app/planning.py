"""
Rule-based planning helpers (no AI).

Goals: remaining, % complete, suggested monthly to hit a date, ETA from contribution.
Debts: avalanche, snowball, quick-win avalanche (hybrid), and minimums-only amortization.
"""

from __future__ import annotations

from calendar import monthrange
from copy import deepcopy
from datetime import date
from typing import Any

QUICK_WIN_THRESHOLD = 500.0
DEBT_STRATEGIES = ("avalanche", "snowball", "hybrid", "minimums")


def goal_metrics(
    target_amount: float,
    current_amount: float,
    target_date: date | None,
    monthly_contribution: float,
    today: date | None = None,
) -> dict[str, Any]:
    today = today or date.today()
    target = max(float(target_amount), 0.0)
    current = max(float(current_amount), 0.0)
    remaining = max(target - current, 0.0)
    percent = min(100.0, round((current / target) * 100, 1)) if target > 0 else 0.0

    months_to_target: int | None = None
    suggested_monthly: float | None = None
    if target_date and target_date > today and remaining > 0:
        # Whole months until target (at least 1)
        months_to_target = max(
            (target_date.year - today.year) * 12 + (target_date.month - today.month),
            1,
        )
        if target_date.day < today.day and months_to_target > 1:
            # partial month lag — keep simple: already counted
            pass
        suggested_monthly = round(remaining / months_to_target, 2)

    eta_date: date | None = None
    on_track: bool | None = None
    contrib = float(monthly_contribution or 0)
    if remaining <= 0:
        eta_date = today
        on_track = True
    elif contrib > 0:
        import math

        months_needed = max(1, math.ceil(remaining / contrib))
        eta_date = _add_months(today, months_needed)
        if target_date:
            on_track = eta_date <= target_date

    return {
        "remaining": round(remaining, 2),
        "percent": percent,
        "months_to_target": months_to_target,
        "suggested_monthly": suggested_monthly,
        "eta_date": eta_date,
        "on_track": on_track,
    }


def _add_months(d: date, n: int) -> date:
    y = d.year + (d.month - 1 + n) // 12
    m = (d.month - 1 + n) % 12 + 1
    last = monthrange(y, m)[1]
    return date(y, m, min(d.day, last))


def monthly_pay_income(pay_frequency: str, pay_amount: float) -> float:
    """Convert a paycheck amount + cadence into a typical monthly income figure."""
    freq = (pay_frequency or "").strip().lower().replace("-", "_")
    amount = max(float(pay_amount or 0), 0.0)
    if freq in ("semi_monthly", "semimonthly"):
        return round(amount * 2, 2)
    if freq == "biweekly":
        return round(amount * 26 / 12, 2)
    if freq == "weekly":
        return round(amount * 52 / 12, 2)
    if freq == "monthly":
        return round(amount, 2)
    return 0.0


def monthly_recurring_amount(amount: float, cadence: str) -> float:
    """Convert a recurring bill into a typical monthly cost."""
    cad = (cadence or "monthly").strip().lower().replace("-", "_")
    amt = max(float(amount or 0), 0.0)
    if cad == "weekly":
        return amt * 52 / 12
    if cad == "biweekly":
        return amt * 26 / 12
    if cad in ("semi_monthly", "semimonthly"):
        return amt * 2
    if cad == "yearly":
        return amt / 12
    return amt


def household_monthly_surplus(
    *,
    pay_frequency: str = "",
    pay_amount: float = 0.0,
    recurring_bills: list[Any] | None = None,
    debt_minimums: float = 0.0,
    fallback_month_income: float | None = None,
) -> dict[str, Any]:
    """
    Monthly income minus recurring bills.

    extra_available also subtracts listed debt minimums so the leftover can be
    used as the extra debt payment without covering mins twice.
    """
    income = monthly_pay_income(pay_frequency, pay_amount)
    income_source = "pay_schedule"
    if income <= 0 and fallback_month_income is not None:
        income = max(float(fallback_month_income or 0), 0.0)
        income_source = "this_month" if income > 0 else "none"

    bills_total = 0.0
    for bill in recurring_bills or []:
        if isinstance(bill, dict):
            active = bool(bill.get("active", True))
            amount = bill.get("amount", 0)
            cadence = bill.get("cadence", "monthly")
        else:
            active = bool(getattr(bill, "active", True))
            amount = getattr(bill, "amount", 0)
            cadence = getattr(bill, "cadence", "monthly")
        if not active:
            continue
        bills_total += monthly_recurring_amount(amount, cadence)
    bills_total = round(bills_total, 2)
    mins = round(max(float(debt_minimums or 0), 0.0), 2)
    surplus = round(income - bills_total, 2)
    extra_available = round(income - bills_total - mins, 2)
    return {
        "monthly_income": round(income, 2),
        "monthly_recurring_bills": bills_total,
        "monthly_debt_minimums": mins,
        "monthly_surplus": surplus,
        "extra_available": extra_available,
        "income_source": income_source,
        "available": income > 0,
    }


def simulate_debt_paydown(
    debts: list[dict[str, Any]],
    strategy: str = "avalanche",
    extra_monthly: float = 0.0,
    start: date | None = None,
    max_months: int = 600,
    quick_win_threshold: float = QUICK_WIN_THRESHOLD,
) -> dict[str, Any]:
    """
    debts: [{id, name, balance, apr, min_payment}, ...]
    strategy: avalanche | snowball | hybrid | minimums

    Each month: accrue interest, pay every stated minimum, then put leftover
    budget (extra plus any unused/freed minimums) onto one target debt.
    """
    start = start or date.today()
    strategy = (strategy or "avalanche").strip().lower()
    if strategy not in DEBT_STRATEGIES:
        strategy = "avalanche"
    extra_monthly = max(float(extra_monthly or 0), 0.0)
    if strategy == "minimums":
        extra_monthly = 0.0
    threshold = max(float(quick_win_threshold or QUICK_WIN_THRESHOLD), 0.0)

    books = []
    for d in debts:
        bal = float(d["balance"])
        if bal <= 0:
            continue
        books.append(
            {
                "id": d.get("id"),
                "name": str(d["name"]),
                "starting_balance": round(bal, 2),
                "balance": bal,
                "apr": max(float(d.get("apr") or 0), 0.0),
                "min_payment": max(float(d.get("min_payment") or 0), 0.0),
                "kind": str(d.get("kind") or "card"),
            }
        )
    _assign_labels(books)

    empty = {
        "strategy": strategy,
        "strategy_label": _label(strategy),
        "strategy_blurb": _blurb(strategy, threshold),
        "extra_monthly": extra_monthly,
        "total_min_payments": 0.0,
        "monthly_budget": extra_monthly,
        "months": 0,
        "total_interest": 0.0,
        "total_paid": 0.0,
        "debt_free_label": "No debts",
        "payoff_order": [],
        "payoff_sequence": [],
        "first_paid_off": "",
        "first_extra_target": "",
        "paid_off": True,
        "stalled": False,
        "remaining_balance": 0.0,
        "warning": "",
        "quick_win_threshold": threshold,
        "steps": [],
    }
    if not books:
        return empty

    total_min = sum(b["min_payment"] for b in books)
    monthly_budget = total_min + extra_monthly
    extra_rank = _extra_target_ranks(books, strategy, threshold)

    steps: list[dict] = []
    payoff_order: list[str] = []
    payoff_month: dict[str, int] = {}
    total_interest = 0.0
    total_paid = 0.0
    working = deepcopy(books)
    stalled = False
    warning = ""

    for month_i in range(1, max_months + 1):
        # Accrue interest: balance * (apr / 100) / 12
        for b in working:
            if b["balance"] <= 0:
                continue
            monthly_rate = b["apr"] / 100.0 / 12.0
            interest = round(b["balance"] * monthly_rate, 2)
            b["balance"] = round(b["balance"] + interest, 2)
            total_interest += interest

        active = [b for b in working if b["balance"] > 0.005]
        if not active:
            break

        payments: dict[str, float] = {b["label"]: 0.0 for b in working}
        paid_off_this: list[str] = []
        starting_balances = {b["label"]: b["balance"] for b in working}

        # Minimums first — never more than the current balance.
        for b in active:
            pay = min(b["min_payment"], b["balance"])
            if pay <= 0:
                continue
            b["balance"] = round(b["balance"] - pay, 2)
            payments[b["label"]] = round(payments[b["label"]] + pay, 2)
            total_paid += pay
            if b["balance"] <= 0.005:
                b["balance"] = 0.0
                if b["label"] not in payoff_order:
                    payoff_order.append(b["label"])
                    payoff_month[b["label"]] = month_i
                    paid_off_this.append(b["label"])

        # Extra pool = unused budget this month. When a debt is gone, its
        # minimum is no longer paid as a min, so that cash rolls forward.
        already = sum(payments.values())
        extra_pool = max(monthly_budget - already, 0.0)

        while extra_pool > 0.009:
            targets = [b for b in working if b["balance"] > 0.005]
            if not targets:
                break
            target = _pick_target(targets, strategy, threshold)
            pay = min(extra_pool, target["balance"])
            target["balance"] = round(target["balance"] - pay, 2)
            payments[target["label"]] = round(payments[target["label"]] + pay, 2)
            total_paid += pay
            extra_pool = round(extra_pool - pay, 2)
            if target["balance"] <= 0.005:
                target["balance"] = 0.0
                if target["label"] not in payoff_order:
                    payoff_order.append(target["label"])
                    payoff_month[target["label"]] = month_i
                    paid_off_this.append(target["label"])

        paid_this_month = round(sum(payments.values()), 2)
        label_date = _add_months(start, month_i - 1)
        steps.append(
            {
                "month": month_i,
                "date_label": label_date.strftime("%b %Y"),
                "payments": {k: round(v, 2) for k, v in payments.items() if v > 0},
                "balances": {
                    b["label"]: round(b["balance"], 2) for b in working if b["balance"] > 0
                },
                "total_paid": paid_this_month,
                "total_interest": round(total_interest, 2),
                "paid_off": paid_off_this,
            }
        )

        remaining_now = [b for b in working if b["balance"] > 0.005]
        if not remaining_now:
            break

        # No cash went out and balances did not fall — the plan cannot progress.
        progressed = any(
            b["balance"] + 0.001 < starting_balances.get(b["label"], b["balance"])
            for b in remaining_now
        )
        if paid_this_month <= 0.009 and not progressed:
            stalled = True
            warning = (
                "No payment is going out. Add a minimum payment or extra monthly "
                "amount so these balances can come down."
            )
            break

        # Interest is outrunning payments: keep going until max_months, then flag.
        if month_i == max_months:
            stalled = True
            warning = (
                "These payments never clear the debt within 50 years. "
                "Raise minimums or add extra each month."
            )
    else:
        if any(b["balance"] > 0.005 for b in working):
            stalled = True
            warning = (
                "These payments never clear the debt within 50 years. "
                "Raise minimums or add extra each month."
            )

    remaining_balance = round(sum(max(b["balance"], 0.0) for b in working), 2)
    paid_off = remaining_balance <= 0.005
    months = len(steps)
    if paid_off and months:
        free_date = _add_months(start, max(months - 1, 0))
        debt_free_label = free_date.strftime("%b %Y")
    elif not books:
        debt_free_label = "No debts"
    else:
        debt_free_label = "Not paid off"

    sequence = _payoff_sequence(
        books, extra_rank, payoff_month, start, paid_off, strategy=strategy
    )
    first_paid = payoff_order[0] if payoff_order else ""
    first_extra = ""
    ranked = sorted(extra_rank.items(), key=lambda kv: kv[1])
    if ranked:
        first_extra = ranked[0][0]

    if any(b["min_payment"] <= 0 for b in books) and extra_monthly <= 0 and not warning:
        warning = (
            "One or more debts have a $0 minimum. Without extra, those balances "
            "only fall if a minimum is set."
        )

    return {
        "strategy": strategy,
        "strategy_label": _label(strategy),
        "strategy_blurb": _blurb(strategy, threshold),
        "extra_monthly": round(extra_monthly, 2),
        "total_min_payments": round(total_min, 2),
        "monthly_budget": round(monthly_budget, 2),
        "months": months if paid_off else months,
        "total_interest": round(total_interest, 2),
        "total_paid": round(total_paid, 2),
        "debt_free_label": debt_free_label,
        "payoff_order": payoff_order,
        "payoff_sequence": sequence,
        "first_paid_off": first_paid,
        "first_extra_target": first_extra,
        "paid_off": paid_off,
        "stalled": stalled or not paid_off,
        "remaining_balance": remaining_balance if not paid_off else 0.0,
        "warning": warning,
        "quick_win_threshold": threshold,
        "steps": steps[:120],  # cap payload; summary stats still full
    }


def _assign_labels(books: list[dict[str, Any]]) -> None:
    counts: dict[str, int] = {}
    for b in books:
        counts[b["name"]] = counts.get(b["name"], 0) + 1
    for b in books:
        if counts[b["name"]] > 1 and b.get("id") is not None:
            b["label"] = f"{b['name']} (#{b['id']})"
        else:
            b["label"] = b["name"]


def _pick_target(
    active: list[dict],
    strategy: str,
    threshold: float = QUICK_WIN_THRESHOLD,
) -> dict:
    if strategy == "snowball":
        return sorted(active, key=lambda b: (b["balance"], -b["apr"], b["label"]))[0]
    payday = [b for b in active if b.get("kind") == "payday"]
    pool = payday or active
    if strategy == "hybrid" and not payday:
        small = [b for b in active if b["balance"] <= threshold + 0.005]
        if small:
            return sorted(small, key=lambda b: (b["balance"], -b["apr"], b["label"]))[0]
        pool = active
    # Avalanche, hybrid after small balances, and minimums leftover: payday first, then APR.
    return sorted(
        pool,
        key=lambda b: (0 if b.get("kind") == "payday" else 1, -b["apr"], b["balance"], b["label"]),
    )[0]


def _extra_target_ranks(
    books: list[dict[str, Any]],
    strategy: str,
    threshold: float,
) -> dict[str, int]:
    """Static extra-payment order from starting balances (for the sequence table)."""
    remaining = deepcopy(books)
    ranks: dict[str, int] = {}
    rank = 1
    while remaining:
        target = _pick_target(remaining, strategy, threshold)
        ranks[target["label"]] = rank
        remaining = [b for b in remaining if b["label"] != target["label"]]
        rank += 1
    return ranks


def _payoff_sequence(
    books: list[dict[str, Any]],
    extra_rank: dict[str, int],
    payoff_month: dict[str, int],
    start: date,
    plan_paid_off: bool,
    strategy: str = "avalanche",
) -> list[dict[str, Any]]:
    rows = []
    for b in books:
        month = payoff_month.get(b["label"])
        if month:
            label = _add_months(start, month - 1).strftime("%b %Y")
        elif plan_paid_off:
            label = "—"
        else:
            label = "Not paid off"
        rows.append(
            {
                "name": b["label"],
                "apr": round(b["apr"], 2),
                "balance": round(b["starting_balance"], 2),
                "min_payment": round(b["min_payment"], 2),
                "extra_rank": extra_rank.get(b["label"], 0),
                "payoff_month": month,
                "payoff_label": label,
            }
        )
    if strategy == "minimums":
        rows.sort(key=lambda r: (r["payoff_month"] or 10**9, r["name"]))
        for i, row in enumerate(rows, start=1):
            row["extra_rank"] = i
    else:
        rows.sort(key=lambda r: (r["extra_rank"] or 999, r["name"]))
    return rows


def _label(strategy: str) -> str:
    return {
        "avalanche": "Avalanche (highest interest first)",
        "snowball": "Snowball (smallest balance first)",
        "hybrid": "Quick-Win Avalanche (small balances, then highest APR)",
        "minimums": "Minimums only",
    }.get(strategy, "Avalanche (highest interest first)")


def _blurb(strategy: str, threshold: float = QUICK_WIN_THRESHOLD) -> str:
    if strategy == "snowball":
        return (
            "Pay minimums on everything, throw all extra at the smallest balance. "
            "Quick wins can feel motivating — may cost more interest than avalanche."
        )
    if strategy == "hybrid":
        cap = f"${threshold:,.0f}"
        return (
            f"Clear balances of {cap} or less first (smallest first) so those bills "
            "disappear and their minimums roll forward. Then switch to avalanche "
            "(highest APR first) to cut total interest."
        )
    if strategy == "minimums":
        return (
            "Pay only the stated minimums. When a debt is gone, its freed minimum "
            "rolls to the highest remaining APR."
        )
    return (
        "Pay minimums on everything, throw all extra at the highest APR. "
        "Usually costs the least interest over time."
    )


def _compare_row(plan: dict[str, Any], mins_interest: float, mins_paid_off: bool) -> dict[str, Any]:
    saved = None
    if plan.get("paid_off") and mins_paid_off:
        saved = round(mins_interest - float(plan.get("total_interest") or 0), 2)
    elif plan.get("paid_off") and not mins_paid_off:
        saved = None
    return {
        "months": plan["months"] if plan.get("paid_off") else None,
        "total_interest": plan["total_interest"],
        "debt_free_label": plan["debt_free_label"],
        "paid_off": bool(plan.get("paid_off")),
        "first_paid_off": plan.get("first_paid_off") or "",
        "first_extra_target": plan.get("first_extra_target") or "",
        "interest_saved_vs_minimums": saved,
        "remaining_balance": plan.get("remaining_balance") or 0.0,
        "strategy_label": plan.get("strategy_label") or "",
    }


def compare_strategies(
    debts: list[dict[str, Any]],
    extra_monthly: float = 0.0,
    quick_win_threshold: float = QUICK_WIN_THRESHOLD,
) -> dict[str, Any]:
    mins = simulate_debt_paydown(
        debts, "minimums", 0.0, quick_win_threshold=quick_win_threshold
    )
    av = simulate_debt_paydown(
        debts, "avalanche", extra_monthly, quick_win_threshold=quick_win_threshold
    )
    sn = simulate_debt_paydown(
        debts, "snowball", extra_monthly, quick_win_threshold=quick_win_threshold
    )
    hy = simulate_debt_paydown(
        debts, "hybrid", extra_monthly, quick_win_threshold=quick_win_threshold
    )
    mins_interest = float(mins["total_interest"] or 0)
    mins_paid = bool(mins.get("paid_off"))
    interest_saved = round(sn["total_interest"] - av["total_interest"], 2)
    months_diff = (sn["months"] or 0) - (av["months"] or 0)

    cheapest = min(
        (av, sn, hy),
        key=lambda p: (
            0 if p.get("paid_off") else 1,
            float(p.get("total_interest") or 0),
            int(p.get("months") or 10**9),
        ),
    )
    if not mins_paid and cheapest.get("paid_off"):
        recommendation = (
            "Minimums alone never clear these debts. Adding extra is what gets you debt-free."
        )
    elif cheapest is hy and hy.get("paid_off"):
        recommendation = (
            "Quick-Win Avalanche is competitive here: small balances go first, then highest APR."
        )
    elif interest_saved > 0:
        recommendation = "Avalanche usually saves more on interest."
    else:
        recommendation = "These plans look similar on interest — pick the one you will stick with."

    rows = {
        "minimums": _compare_row(mins, mins_interest, mins_paid),
        "avalanche": _compare_row(av, mins_interest, mins_paid),
        "snowball": _compare_row(sn, mins_interest, mins_paid),
        "hybrid": _compare_row(hy, mins_interest, mins_paid),
    }
    return {
        "minimums": rows["minimums"],
        "avalanche": rows["avalanche"],
        "snowball": rows["snowball"],
        "hybrid": rows["hybrid"],
        "interest_saved_with_avalanche": interest_saved,
        "months_diff": months_diff,
        "recommendation": recommendation,
        "quick_win_threshold": max(float(quick_win_threshold or QUICK_WIN_THRESHOLD), 0.0),
    }


# States with no broad state income tax (simplified; not legal advice).
# NH and TN have special cases historically; still commonly listed this way for planning hints.
_NO_STATE_INCOME_TAX = frozenset(
    {"AK", "FL", "NV", "NH", "SD", "TN", "TX", "WA", "WY"}
)

_STATE_NAMES = {
    "AL": "Alabama",
    "AK": "Alaska",
    "AZ": "Arizona",
    "AR": "Arkansas",
    "CA": "California",
    "CO": "Colorado",
    "CT": "Connecticut",
    "DE": "Delaware",
    "DC": "District of Columbia",
    "FL": "Florida",
    "GA": "Georgia",
    "HI": "Hawaii",
    "ID": "Idaho",
    "IL": "Illinois",
    "IN": "Indiana",
    "IA": "Iowa",
    "KS": "Kansas",
    "KY": "Kentucky",
    "LA": "Louisiana",
    "ME": "Maine",
    "MD": "Maryland",
    "MA": "Massachusetts",
    "MI": "Michigan",
    "MN": "Minnesota",
    "MS": "Mississippi",
    "MO": "Missouri",
    "MT": "Montana",
    "NE": "Nebraska",
    "NV": "Nevada",
    "NH": "New Hampshire",
    "NJ": "New Jersey",
    "NM": "New Mexico",
    "NY": "New York",
    "NC": "North Carolina",
    "ND": "North Dakota",
    "OH": "Ohio",
    "OK": "Oklahoma",
    "OR": "Oregon",
    "PA": "Pennsylvania",
    "RI": "Rhode Island",
    "SC": "South Carolina",
    "SD": "South Dakota",
    "TN": "Tennessee",
    "TX": "Texas",
    "UT": "Utah",
    "VT": "Vermont",
    "VA": "Virginia",
    "WA": "Washington",
    "WV": "West Virginia",
    "WI": "Wisconsin",
    "WY": "Wyoming",
}


def demographic_planning_notes(
    primary_age: int | None = None,
    partner_age: int | None = None,
    state: str | None = None,
    plan_months: int | None = None,
) -> list[str]:
    """
    Soft, non-advice context for debt / benefits timing from age + state.
    Always local/offline; never a substitute for a tax pro or benefits counselor.
    """
    notes: list[str] = []
    st = (state or "").strip().upper()[:2]
    ages = [a for a in (primary_age, partner_age) if a is not None and a > 0]
    min_age = min(ages) if ages else None
    max_age = max(ages) if ages else None

    if not ages and not st:
        notes.append(
            "Add age and US state under Household settings. "
            "That context can change how aggressive debt payoff feels next to taxes, "
            "Medicare, Social Security timing, and state benefits — later tips will use it."
        )
        return notes

    if st:
        name = _STATE_NAMES.get(st, st)
        if st in _NO_STATE_INCOME_TAX:
            notes.append(
                f"State profile: {name} ({st}) — often no broad state income tax. "
                "Federal tax still applies; state rules can still affect property tax, "
                "sales tax, and some benefits."
            )
        else:
            notes.append(
                f"State profile: {name} ({st}). State income tax and local rules can "
                "affect take-home pay and which debt interest is worth prioritizing — "
                "confirm with a tax pro before big moves."
            )

    if max_age is not None and max_age >= 62:
        notes.append(
            "Age 62+: Social Security claiming and Medicare (65) timing may matter soon. "
            "Keeping a stronger cash cushion alongside debt payoff is often wise; "
            "this app does not file for benefits."
        )
    elif max_age is not None and max_age >= 50:
        notes.append(
            "Age 50+: catch-up retirement contributions may be allowed (if you invest). "
            "High-APR consumer debt still usually comes first, but age raises the value "
            "of not raiding retirement to pay cards."
        )
    elif min_age is not None and min_age < 30:
        notes.append(
            "Under 30: long horizon favors killing high-interest debt early while "
            "still building a small emergency fund — benefits eligibility can also "
            "change with income and household size."
        )
    elif min_age is not None:
        notes.append(
            f"Ages on file: {', '.join(str(a) for a in ages)}. "
            "Life stage affects risk tolerance (kids, job stability) more than the "
            "avalanche math itself."
        )

    if plan_months and plan_months >= 60 and max_age and max_age >= 55:
        notes.append(
            f"This payoff plan is long (~{plan_months} months). Near mid/late career, "
            "revisit whether high-APR debt is worth accelerating vs protecting cash "
            "for health and income gaps — not a recommendation, just a checkpoint."
        )

    notes.append(
        "Not tax, legal, or benefits advice. Numbers stay on this computer only."
    )
    return notes
