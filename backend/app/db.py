from __future__ import annotations

import os
from pathlib import Path

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

DATA_DIR = Path(os.environ.get("BUDGET_DATA_DIR", Path(__file__).resolve().parents[2] / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
if not os.access(DATA_DIR, os.W_OK):
    raise RuntimeError(
        f"Cannot write to data folder {DATA_DIR}. "
        "If you are using Docker, make that folder writable by uid 10001."
    )

DB_PATH = DATA_DIR / "budget.db"
DATABASE_URL = f"sqlite:///{DB_PATH}"

engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False},
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def migrate_sqlite(bind=None) -> None:
    """Lightweight column adds for existing local DBs."""
    bind = bind or engine
    insp = inspect(bind)
    if "users" not in insp.get_table_names():
        return
    with bind.begin() as conn:
        if "users" in insp.get_table_names():
            cols = {c["name"] for c in insp.get_columns("users")}
            if "must_change_password" not in cols:
                conn.execute(
                    text(
                        "ALTER TABLE users ADD COLUMN must_change_password "
                        "BOOLEAN NOT NULL DEFAULT 0"
                    )
                )
        if "sessions" in insp.get_table_names():
            scols = {c["name"] for c in insp.get_columns("sessions")}
            if "last_seen" not in scols:
                # SQLite rejects non-constant defaults on ADD COLUMN
                conn.execute(text("ALTER TABLE sessions ADD COLUMN last_seen DATETIME"))
                conn.execute(
                    text(
                        "UPDATE sessions SET last_seen = created_at "
                        "WHERE last_seen IS NULL"
                    )
                )
            if "expires_at" not in scols:
                conn.execute(text("ALTER TABLE sessions ADD COLUMN expires_at DATETIME"))
                # Old rows stored the raw token. Drop them so nobody stays signed
                # in with a plaintext secret after the hash upgrade.
                conn.execute(text("DELETE FROM sessions"))
        if "households" in insp.get_table_names():
            hcols = {c["name"] for c in insp.get_columns("households")}
            if "safety_threshold" not in hcols:
                conn.execute(
                    text(
                        "ALTER TABLE households ADD COLUMN safety_threshold "
                        "FLOAT NOT NULL DEFAULT 0"
                    )
                )
            if "onboarding_done" not in hcols:
                conn.execute(
                    text(
                        "ALTER TABLE households ADD COLUMN onboarding_done "
                        "BOOLEAN NOT NULL DEFAULT 0"
                    )
                )
            if "primary_age" not in hcols:
                conn.execute(
                    text("ALTER TABLE households ADD COLUMN primary_age INTEGER")
                )
            if "partner_age" not in hcols:
                conn.execute(
                    text("ALTER TABLE households ADD COLUMN partner_age INTEGER")
                )
            if "state" not in hcols:
                conn.execute(
                    text(
                        "ALTER TABLE households ADD COLUMN state "
                        "VARCHAR(2) NOT NULL DEFAULT ''"
                    )
                )
            if "idle_minutes" not in hcols:
                conn.execute(
                    text(
                        "ALTER TABLE households ADD COLUMN idle_minutes "
                        "INTEGER NOT NULL DEFAULT 30"
                    )
                )
            if "recovery_key_hash" not in hcols:
                conn.execute(
                    text(
                        "ALTER TABLE households ADD COLUMN recovery_key_hash "
                        "VARCHAR(255) NOT NULL DEFAULT ''"
                    )
                )
            if "pay_frequency" not in hcols:
                conn.execute(
                    text(
                        "ALTER TABLE households ADD COLUMN pay_frequency "
                        "VARCHAR(32) NOT NULL DEFAULT ''"
                    )
                )
            if "pay_amount" not in hcols:
                conn.execute(
                    text(
                        "ALTER TABLE households ADD COLUMN pay_amount "
                        "FLOAT NOT NULL DEFAULT 0"
                    )
                )
            if "pay_day" not in hcols:
                conn.execute(text("ALTER TABLE households ADD COLUMN pay_day INTEGER"))
            if "pay_anchor_date" not in hcols:
                conn.execute(text("ALTER TABLE households ADD COLUMN pay_anchor_date DATE"))
        if "budget_items" in insp.get_table_names():
            icols = {c["name"] for c in insp.get_columns("budget_items")}
            if "repeat_until" not in icols:
                conn.execute(text("ALTER TABLE budget_items ADD COLUMN repeat_until DATE"))
            if "is_subscription" not in icols:
                conn.execute(text("ALTER TABLE budget_items ADD COLUMN is_subscription BOOLEAN"))
            if "auto_pay" not in icols:
                conn.execute(
                    text(
                        "ALTER TABLE budget_items ADD COLUMN auto_pay BOOLEAN NOT NULL DEFAULT 0"
                    )
                )
        if "debts" in insp.get_table_names():
            dcols = {c["name"] for c in insp.get_columns("debts")}
            if "last4" not in dcols:
                conn.execute(text("ALTER TABLE debts ADD COLUMN last4 VARCHAR(8) NOT NULL DEFAULT ''"))
            if "due_date" not in dcols:
                conn.execute(text("ALTER TABLE debts ADD COLUMN due_date DATE"))
            if "statement_date" not in dcols:
                conn.execute(text("ALTER TABLE debts ADD COLUMN statement_date DATE"))
            if "last_interest" not in dcols:
                conn.execute(
                    text("ALTER TABLE debts ADD COLUMN last_interest FLOAT NOT NULL DEFAULT 0")
                )
            if "kind" not in dcols:
                conn.execute(
                    text("ALTER TABLE debts ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'card'")
                )
        _migrate_emergency_fund(conn, insp)


def _migrate_emergency_fund(conn, insp) -> None:
    """Create or widen the emergency_fund table on existing SQLite files."""
    tables = set(insp.get_table_names())
    if "emergency_fund" not in tables:
        conn.execute(
            text(
                """
                CREATE TABLE emergency_fund (
                    id INTEGER NOT NULL PRIMARY KEY,
                    household_id INTEGER NOT NULL UNIQUE,
                    balance FLOAT NOT NULL DEFAULT 0,
                    target FLOAT NOT NULL DEFAULT 0,
                    monthly_contribution FLOAT NOT NULL DEFAULT 0,
                    deduct_from_eom BOOLEAN NOT NULL DEFAULT 1,
                    FOREIGN KEY(household_id) REFERENCES households (id)
                )
                """
            )
        )
        conn.execute(
            text(
                "CREATE INDEX IF NOT EXISTS ix_emergency_fund_household_id "
                "ON emergency_fund (household_id)"
            )
        )
        return
    cols = {c["name"] for c in insp.get_columns("emergency_fund")}
    if "balance" not in cols:
        conn.execute(
            text("ALTER TABLE emergency_fund ADD COLUMN balance FLOAT NOT NULL DEFAULT 0")
        )
    if "target" not in cols:
        conn.execute(
            text("ALTER TABLE emergency_fund ADD COLUMN target FLOAT NOT NULL DEFAULT 0")
        )
    if "monthly_contribution" not in cols:
        conn.execute(
            text(
                "ALTER TABLE emergency_fund ADD COLUMN monthly_contribution "
                "FLOAT NOT NULL DEFAULT 0"
            )
        )
    if "deduct_from_eom" not in cols:
        conn.execute(
            text(
                "ALTER TABLE emergency_fund ADD COLUMN deduct_from_eom "
                "BOOLEAN NOT NULL DEFAULT 1"
            )
        )
    if "household_id" not in cols:
        conn.execute(
            text(
                "ALTER TABLE emergency_fund ADD COLUMN household_id "
                "INTEGER NOT NULL DEFAULT 1"
            )
        )


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
