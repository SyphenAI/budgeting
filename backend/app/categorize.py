"""Suggest budget buckets for imported bank lines (local heuristics only)."""

from __future__ import annotations

import re


# Shown in Import UI
IMPORT_CATEGORIES = [
    "Income",
    "Housing",
    "Utilities",
    "Electric",
    "Water",
    "Gas",
    "Internet / Phone",
    "Insurance",
    "Groceries / Food",
    "Dining / coffee",
    "Gas / Transport",
    "Credit card payment",
    "Transfer",
    "Medical",
    "Shopping",
    "Subscriptions",
    "Kids",
    "Debt payment",
    "Savings / Investment",
    "Fees",
    "Other",
    "Imported",
]


def suggest_category(description: str, is_income: bool) -> str:
    d = (description or "").lower()
    if is_income:
        return "Income"

    rules: list[tuple[str, tuple[str, ...]]] = [
        (
            "Gas",
            (
                "natural gas",
                "dte gas",
                "consumers gas",
                "michcon",
                "gas bill",
                "gas utility",
                "gas co",
                "peoples gas",
                "spire energy",
            ),
        ),
        (
            "Electric",
            (
                "electric",
                "electrical",
                "power company",
                "utility electric",
                "dte energy",
                "dte edison",
                "consumers energy",
                "duke energy",
                "great lakes energy",
                "indiana michigan power",
                "upper peninsula power",
            ),
        ),
        (
            "Water",
            (
                "utility water",
                "water dept",
                "water bill",
                "water & sewer",
                "water and sewer",
                "sewer",
                "great lakes water",
                "glwa",
                "detroit water",
            ),
        ),
        ("Internet / Phone", ("verizon", "at&t", "att ", "t-mobile", "comcast", "xfinity", "spectrum", "wireless")),
        ("Insurance", ("insurance", "state farm", "geico", "progressive", "allstate", "farm bureau", "usaa fsb cc")),
        ("Housing", ("mortgage", "pennymac", "rent", "hoa", "property")),
        (
            "Dining / coffee",
            (
                "starbucks",
                "dunkin",
                "dutch bros",
                "dd/br",
                "baskin",
                "coffee",
                "cafe",
                "mcdonald",
                "wendy",
                "burger king",
                "taco bell",
                "chick-fil",
                "chipotle",
                "qdoba",
                "subway",
                "panera",
                "pizza",
                "domino",
                "papa john",
                "little caesar",
                "hungry howie",
                "wingstop",
                "whataburger",
                "doordash",
                "grubhub",
                "uber eats",
                "ubereats",
                "restaurant",
                "grill",
                "diner",
                "jalisco",
                "cantina",
                "bistro",
                "tavern",
                "bbq",
                "sushi",
                "thai",
                "tacos",
                "burger",
                "sonnys bbq",
                "sonny's",
                "miller s ale",
                "miller's ale",
                "bob evans",
                "ihop",
                "denny's",
                "dennys",
                "waffle house",
                "cracker barrel",
                "jersey mike",
                "firehouse sub",
                "jimmy john",
                "checkers",
                "rally's",
                "rallys",
                "arbys",
                "arby's",
                "hardees",
                "hardee's",
                "carl's jr",
                "carls jr",
                "popeyes",
                "zaxby",
                "culver",
                "five guys",
                "panda express",
                "outback",
                "longhorn",
                "texas roadhouse",
                "chili's",
                "chilis",
                "applebee",
                "olive garden",
                "red lobster",
                "frozen custa",
                "ice cream",
                "food & bev",
                "fruit stan",
                "bakery",
            ),
        ),
        (
            "Gas / Transport",
            (
                "costco gas",
                "bjs fuel",
                "bj's fuel",
                "sam's fuel",
                "sams fuel",
                "racetrac",
                "7-eleven",
                "7 eleven",
                "wawa",
                "circle k",
                "shell",
                "exxon",
                "mobil",
                "chevron",
                "bp ",
                "marathon",
                "speedway",
                "sunoco",
                "love's",
                "loves travel",
                "pilot ",
                "sheetz",
                "quiktrip",
                "buc-ee",
                "bucee",
                "sunpass",
                "e-pass",
                "epass",
                "ezpass",
                "e-zpass",
                "toll",
                "gas station",
                "uber",
                "lyft",
            ),
        ),
        (
            "Groceries / Food",
            (
                "publix",
                "kroger",
                "walmart",
                "wal-mart",
                "wm supercenter",
                "aldi",
                "costco whse",
                "costco",
                "sams club",
                "sam's club",
                "grocery",
                "wholefds",
                "whole foods",
                "trader joe",
                "bjs wholesale",
                "bj's wholesale",
                "bj's",
                "safeway",
                "heb",
                "meijer",
                "wegmans",
                "sprouts",
                "winn-dixie",
                "winn dixie",
            ),
        ),
        (
            "Credit card payment",
            (
                "payment to chase card",
                "credit crd",
                "crcardpmt",
                "citi autopay",
                "capital one",
                "synchrony",
                "card ending",
                "american express ach pmt",
                "amex ach pmt",
                "bank of america payment",
                "auto-pmt",
                "auto pmt",
                "autopay payment",
                "autopay",
                "online payment",
            ),
        ),
        ("Transfer", ("online transfer", "trnsfer", "transfer to", "zelle payment to", "paypal")),
        ("Savings / Investment", ("fidelity", "vanguard", "schwab", "moneyline", "brokerage", "robinhood")),
        ("Medical", ("pharmacy", "cvs", "walgreens", "hospital", "clinic", "dental", "health")),
        (
            "Subscriptions",
            (
                "netflix",
                "spotify",
                "hulu",
                "disney+",
                "disney plus",
                "prime video",
                "amazon prime",
                "apple.com/bill",
                "itunes.com",
                "icloud",
                "app store",
                "youtube premium",
                "hbo max",
                "max.com",
                "paramount+",
                "peacock",
                "adobe",
                "microsoft 365",
                "office 365",
                "chatgpt",
                "openai",
                "playstation plus",
                "xbox game pass",
                "audible",
                "sirius",
            ),
        ),
        ("Kids", ("school", "daycare", "childcare", "toys")),
        ("Pets", ("petco", "petsmart", "chewy", "veterinar", " vet ", "pat the dog")),
        ("Personal care", ("vagaro", "salon", "barber", "nails", "hair")),
        ("Fees", ("annual fee", "late fee", "overdraft", "nsf", "interest charge")),
        ("Shopping", ("amazon", "amzn", "ebay", "etsy", "lowes", "lowe's", "home depot", "belk", "tjmaxx", "marshalls", "kohls", "target")),
    ]
    for cat, keys in rules:
        if any(k in d for k in keys):
            return cat
    if "thank you" in d or "automatic payment" in d or d.startswith("payment "):
        return "Payment"
    return "Other"


def is_credit_card_category(category: str, description: str = "") -> bool:
    cat = (category or "").lower()
    if "credit card" in cat or cat == "debt payment":
        return True
    d = (description or "").lower()
    return any(
        k in d
        for k in (
            "payment to chase card",
            "credit crd",
            "crcardpmt",
            "citi autopay",
            "capital one",
            "card ending",
            "synchrony bank",
            "american express ach pmt",
            "amex ach pmt",
            "bank of america payment",
            "auto-pmt",
            "auto pmt",
            "autopay",
            "online payment",
        )
    )


# Apple / streaming / software — people miss these because they hide in card charges.
SUBSCRIPTION_KEYS = (
    "netflix",
    "spotify",
    "hulu",
    "disney+",
    "disney plus",
    "prime video",
    "amazon prime",
    "apple.com",
    "apple.com/bill",
    "apple tv",
    "itunes",
    "icloud",
    "app store",
    "youtube premium",
    "youtubepremium",
    "hbo",
    "max.com",
    "paramount",
    "peacock",
    "adobe",
    "microsoft 365",
    "office 365",
    "google one",
    "dropbox",
    "chatgpt",
    "openai",
    "playstation",
    "xbox game pass",
    "nintendo",
    "crunchyroll",
    "espn+",
    "fubo",
    "sling",
    "sirius",
    "audible",
    "kindle unlimited",
    "nytimes",
    "new york times",
    "washington post",
    "patreon",
    "canva",
    "grammarly",
    "notion",
    "icloud+",
    "apple one",
    "apple music",
    "apple arcade",
    "apple fitness",
    "apple news",
    "streaming",
    "subscription",
)


def looks_like_subscription(name: str, category: str = "", notes: str = "") -> bool:
    blob = f"{name or ''} {category or ''} {notes or ''}".lower()
    if "subscription" in blob or "streaming" in blob:
        return True
    return any(k in blob for k in SUBSCRIPTION_KEYS)


def monthly_subscription_amount(amount: float, frequency: str) -> float:
    amt = max(float(amount or 0), 0.0)
    freq = (frequency or "once").lower()
    if freq == "weekly":
        return round(amt * 52 / 12, 2)
    if freq == "biweekly":
        return round(amt * 26 / 12, 2)
    if freq in ("yearly", "annual", "annually"):
        return round(amt / 12, 2)
    if freq == "monthly":
        return round(amt, 2)
    return round(amt, 2)


def suggest_card_name(description: str) -> str:
    """
    Pull a short card label from bank description for debt-plan linking.
    Examples:
      Payment To Chase Card Ending IN 3002 → Chase Card …3002
      Chase Credit Crd Autopay → Chase Credit Card
      Capital One Crcardpmt … → Capital One
    """
    d = re.sub(r"\s+", " ", (description or "").strip())
    if not d:
        return "Credit card"

    m = re.search(r"chase card ending\s*(?:in\s*)?(\d{4})", d, re.I)
    if m:
        return f"Chase Card …{m.group(1)}"

    m = re.search(r"card ending\s*(?:in\s*)?(\d{4})", d, re.I)
    if m:
        brand = "Card"
        if "chase" in d.lower():
            brand = "Chase"
        elif "citi" in d.lower():
            brand = "Citi"
        elif "capital one" in d.lower():
            brand = "Capital One"
        return f"{brand} Card …{m.group(1)}"

    if re.search(r"chase credit crd|chase credit card", d, re.I):
        return "Chase Credit Card"
    if re.search(r"citi autopay|citi card", d, re.I):
        return "Citi Card"
    if re.search(r"capital one", d, re.I):
        return "Capital One"
    if re.search(r"synchrony", d, re.I):
        return "Synchrony"
    if re.search(r"usaa.*cc|cc payment", d, re.I):
        return "USAA Credit Card"
    if re.search(r"amex|american express", d, re.I):
        return "Amex"
    if re.search(r"discover", d, re.I):
        return "Discover"

    # Fallback: first few words
    words = d.split()
    return " ".join(words[:4])[:80]
