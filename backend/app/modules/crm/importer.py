"""Customer CSV or Excel import (preview, then import with a confirmed mapping) and export."""

import base64
import binascii
import csv
import datetime as dt
import io
import re
import uuid
import zipfile
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from difflib import SequenceMatcher

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import DomainError
from app.core.outbox import record_event
from app.modules.crm.models import Contact, ContactRole, Customer
from app.modules.crm.schemas import (
    CustomerImportColumn,
    CustomerImportOut,
    CustomerImportPreviewOut,
    CustomerImportSkip,
)
from app.modules.crm.service import locations_summary, primary_contact

MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 5000
MAX_COLUMNS = 200
MIN_MATCH = 55

SYNONYMS: dict[str, list[str]] = {
    "name": ["name", "company", "company name", "customer", "customer name", "account"],
    "legal_name": ["legal name", "legal entity", "registered name", "company legal name"],
    "website": ["website", "web", "url", "site", "domain", "web site"],
    "industry": ["industry", "sector", "vertical", "segment"],
    "headquarters": ["headquarters", "hq", "address", "head office", "hq address"],
    "payment_terms": ["payment terms", "terms", "net terms", "payment"],
    "credit_limit": ["credit limit", "credit", "credit line"],
    "primary_contact_name": [
        "contact",
        "contact name",
        "primary contact",
        "primary contact name",
        "main contact",
    ],
    "primary_contact_email": [
        "email",
        "e-mail",
        "contact email",
        "primary email",
        "primary contact email",
    ],
    "primary_contact_phone": [
        "phone",
        "telephone",
        "contact phone",
        "primary phone",
        "primary contact phone",
        "mobile",
    ],
    "billing_contact_email": [
        "billing email",
        "billing contact email",
        "invoice email",
        "ap email",
        "accounts payable email",
    ],
    "notes": ["notes", "note", "comments", "remarks", "description"],
}
TEXT_FIELDS = ("legal_name", "website", "industry", "headquarters", "payment_terms", "notes")
LIMITS = {
    "name": 200,
    "legal_name": 200,
    "website": 200,
    "industry": 60,
    "headquarters": 300,
    "payment_terms": 60,
    "primary_contact_name": 160,
    "primary_contact_email": 254,
    "primary_contact_phone": 40,
    "billing_contact_email": 254,
    "notes": 10_000,
}
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


# ---------- Parsing ----------


@dataclass
class Table:
    columns: list[str]
    rows: list[list[str]]


def parse_csv(data_base64: str, noun: str = "customers") -> Table:
    try:
        raw = base64.b64decode(data_base64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise DomainError("The file couldn't be read") from exc
    if not raw.strip():
        raise DomainError("The file is empty")
    if len(raw) > MAX_BYTES:
        raise DomainError("Files can be up to 2 MB")
    if raw.startswith(b"\xd0\xcf\x11\xe0"):  # the old binary .xls format
        raise DomainError("That's an old .xls workbook. Save it as .xlsx or CSV and try again.")
    if raw.startswith(b"PK\x03\x04"):  # .xlsx is a zip
        records = _xlsx_records(raw, noun)
    else:
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("latin-1")
        try:
            records = [
                [_unquote(c) for c in r]
                for r in csv.reader(io.StringIO(text))
                if any(c.strip() for c in r)
            ]
        except csv.Error as exc:
            raise DomainError(f"That doesn't look like a CSV file ({exc})") from exc
    if not records:
        raise DomainError("The file is empty")
    header, body = records[0], records[1:]
    if len(body) > MAX_ROWS:
        raise DomainError(f"Import up to {MAX_ROWS:,} {noun} at a time")
    columns: list[str] = []
    for i, h in enumerate(header):
        name = h.strip() or f"Column {i + 1}"
        while name in columns:
            name += " (2)"
        columns.append(name)
    width = len(columns)
    rows = [(r + [""] * width)[:width] for r in body]
    return Table(columns=columns, rows=rows)


def _unquote(cell: str) -> str:
    """Undoes our exports' formula guard ('=x becomes =x), so files import back unchanged."""
    return cell[1:] if cell[:1] == "'" and cell[1:2] in ("=", "+", "-", "@") else cell


def _excel_text(v: object) -> str:
    """An Excel cell as the text a CSV would hold."""
    if v is None:
        return ""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, float):
        return str(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(v)
    if isinstance(v, dt.datetime):
        return v.date().isoformat() if v.time() == dt.time() else v.isoformat(sep=" ")
    if isinstance(v, dt.date | dt.time):
        return v.isoformat()
    return str(v).strip()


def _xlsx_records(raw: bytes, noun: str) -> list[list[str]]:
    """The first sheet of an .xlsx workbook (the values, not the formulas)."""
    from openpyxl import load_workbook  # only needed for Excel files

    try:
        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
    except (zipfile.BadZipFile, KeyError, ValueError, OSError) as exc:
        raise DomainError("That doesn't look like an Excel (.xlsx) file") from exc
    try:
        ws = wb.worksheets[0] if wb.worksheets else None
        if ws is None:
            return []
        records: list[list[str]] = []
        for row in ws.iter_rows(values_only=True):
            cells = [_excel_text(v) for v in row[:MAX_COLUMNS]]
            if not any(cells):
                continue
            records.append(cells)
            if len(records) > MAX_ROWS + 1:
                raise DomainError(f"Import up to {MAX_ROWS:,} {noun} at a time")
    finally:
        wb.close()
    # Formatted but empty cells make Excel rows wider than the data: drop those columns.
    width = max((i + 1 for r in records for i, c in enumerate(r) if c), default=0)
    return [(r + [""] * width)[:width] for r in records]


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def _score(column: str, target: str) -> int:
    col = _norm(column)
    best = 0.0
    for syn in SYNONYMS[target]:
        if col == syn:
            return 100
        best = max(best, SequenceMatcher(None, col, syn).ratio())
    return round(best * 100)


def suggest_mapping(columns: list[str]) -> dict[str, tuple[str, int]]:
    """Best target per column (each target used once), with a match percentage."""
    scored = sorted(
        ((_score(c, t), c, t) for c in columns for t in SYNONYMS),
        key=lambda x: -x[0],
    )
    out: dict[str, tuple[str, int]] = {}
    used: set[str] = set()
    for score, col, target in scored:
        if score < MIN_MATCH or col in out or target in used:
            continue
        out[col] = (target, score)
        used.add(target)
    for c in columns:
        out.setdefault(c, ("skip", 0))
    return out


# ---------- Rows ----------


@dataclass
class Row:
    number: int  # 1-based data row (the header is row 0)
    values: dict[str, str] = field(default_factory=dict)
    credit_limit: Decimal | None = None
    problem: str = ""


def _rows(table: Table, mapping: dict[str, str]) -> list[Row]:
    index = {c: i for i, c in enumerate(table.columns)}
    out = []
    for n, raw in enumerate(table.rows, start=1):
        row = Row(number=n)
        for col, target in mapping.items():
            if target == "skip" or col not in index:
                continue
            value = raw[index[col]].strip()
            if value:
                row.values[target] = value[: LIMITS.get(target, 200)]
        row.problem = _problem(row)
        out.append(row)
    return out


def _problem(row: Row) -> str:
    v = row.values
    if not v.get("name"):
        return "Missing company name"
    if "credit_limit" in v:
        cleaned = re.sub(r"[$,\s]", "", v["credit_limit"])
        try:
            row.credit_limit = Decimal(cleaned)
        except InvalidOperation:
            return f"Credit limit “{v['credit_limit']}” isn't a number"
        if row.credit_limit < 0 or row.credit_limit >= Decimal("1e10"):
            return "Credit limit is out of range"
    for key in ("primary_contact_email", "billing_contact_email"):
        if key in v and not EMAIL.match(v[key]):
            return f"“{v[key]}” isn't an email address"
    return ""


async def _existing(session: AsyncSession, tenant_id: uuid.UUID) -> dict[str, Customer]:
    found = await session.scalars(select(Customer).where(Customer.tenant_id == tenant_id))
    return {c.name.strip().lower(): c for c in found}


def _check_mapping(mapping: dict[str, str]) -> None:
    targets = [t for t in mapping.values() if t != "skip"]
    if "name" not in targets:
        raise DomainError("Map one column to the company name")
    dupes = {t for t in targets if targets.count(t) > 1}
    if dupes:
        raise DomainError(f"Each field can come from one column only ({', '.join(sorted(dupes))})")


# ---------- Preview / import ----------


async def preview(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    data_base64: str,
    chosen: dict[str, str] | None = None,
) -> CustomerImportPreviewOut:
    table = parse_csv(data_base64)
    suggested = suggest_mapping(table.columns)
    mapping = {c: t for c, (t, _) in suggested.items()}
    if chosen is not None:
        mapping = {c: chosen.get(c, "skip") for c in table.columns}
    existing = await _existing(session, tenant_id)
    new = merged = fix = 0
    problems: list[str] = []
    seen: set[str] = set()
    if "name" in mapping.values():
        for row in _rows(table, mapping):
            if row.problem:
                fix += 1
                if len(problems) < 5:
                    problems.append(f"Row {row.number}: {row.problem}")
                continue
            key = row.values["name"].lower()
            if key in existing or key in seen:
                merged += 1
            else:
                new += 1
            seen.add(key)
    else:
        fix = len(table.rows)
        problems.append("No column looks like the company name; pick one below")
    index = {c: i for i, c in enumerate(table.columns)}
    return CustomerImportPreviewOut(
        columns=[
            CustomerImportColumn(
                column=c,
                target=suggested[c][0],  # type: ignore[arg-type]
                match=suggested[c][1],
                samples=[r[index[c]] for r in table.rows[:3] if r[index[c]].strip()],
            )
            for c in table.columns
        ],
        rows=len(table.rows),
        new=new,
        existing=merged,
        needs_fix=fix,
        problems=problems,
    )


def _add_contact(
    customer: Customer, tenant_id: uuid.UUID, name: str, email: str, phone: str, role: ContactRole
) -> None:
    emails = {c.email.lower() for c in customer.contacts if c.email}
    names = {c.name.lower() for c in customer.contacts}
    if (email and email.lower() in emails) or (not email and name.lower() in names):
        return
    has_primary = any(c.is_primary for c in customer.contacts)
    primary = role == ContactRole.PRIMARY and not has_primary
    customer.contacts.append(
        Contact(
            tenant_id=tenant_id,
            name=name,
            email=email,
            phone=phone,
            is_primary=primary,
            role=role if primary or role != ContactRole.PRIMARY else ContactRole.OTHER,
        )
    )


def _apply(customer: Customer, row: Row, tenant_id: uuid.UUID, fill_only: bool) -> None:
    v = row.values
    for f in TEXT_FIELDS:
        if f in v and (not fill_only or not getattr(customer, f)):
            setattr(customer, f, v[f])
    if row.credit_limit is not None and (not fill_only or customer.credit_limit is None):
        customer.credit_limit = row.credit_limit
    if v.get("primary_contact_name") or v.get("primary_contact_email"):
        email = v.get("primary_contact_email", "")
        name = v.get("primary_contact_name") or email.split("@")[0]
        _add_contact(
            customer,
            tenant_id,
            name,
            email,
            v.get("primary_contact_phone", ""),
            ContactRole.PRIMARY,
        )
    if v.get("billing_contact_email"):
        _add_contact(
            customer, tenant_id, "Billing", v["billing_contact_email"], "", ContactRole.BILLING
        )
    if customer.contacts and not any(c.is_primary for c in customer.contacts):
        customer.contacts[0].is_primary = True
        customer.contacts[0].role = ContactRole.PRIMARY


async def run_import(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    data_base64: str,
    mapping: dict[str, str],
    filename: str,
) -> CustomerImportOut:
    table = parse_csv(data_base64)
    mapping = {c: t for c, t in mapping.items() if c in table.columns}
    _check_mapping(mapping)
    existing = await _existing(session, tenant_id)
    created = merged = 0
    skipped: list[CustomerImportSkip] = []
    for row in _rows(table, mapping):
        if row.problem:
            skipped.append(CustomerImportSkip(row=row.number, reason=row.problem))
            continue
        key = row.values["name"].lower()
        customer = existing.get(key)
        if customer is None:
            customer = Customer(tenant_id=tenant_id, name=row.values["name"])
            customer.contacts = []
            customer.locations = []
            customer.contracts = []
            _apply(customer, row, tenant_id, fill_only=False)
            session.add(customer)
            existing[key] = customer
            created += 1
        else:
            _apply(customer, row, tenant_id, fill_only=True)
            merged += 1
    record_event(
        session,
        tenant_id,
        "customer.imported",
        "customers",
        {"file": filename, "created": created, "merged": merged, "skipped": len(skipped)},
    )
    await session.commit()
    return CustomerImportOut(created=created, merged=merged, skipped=skipped)


# ---------- Export ----------

EXPORT_COLUMNS = [
    "name",
    "legal_name",
    "website",
    "industry",
    "headquarters",
    "tier",
    "status",
    "payment_terms",
    "credit_limit",
    "account_owner",
    "primary_contact_name",
    "primary_contact_email",
    "primary_contact_phone",
    "billing_contact_email",
    "locations",
    "customer_since",
    "weekly_report",
    "notes",
]


def _cell(value: str) -> str:
    """Keeps spreadsheet apps from running a cell as a formula."""
    return f"'{value}" if value[:1] in ("=", "+", "-", "@", "\t", "\r") else value


def export_csv(customers: list[Customer]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(EXPORT_COLUMNS)
    for c in sorted(customers, key=lambda c: c.name.lower()):
        p = primary_contact(c)
        billing = next((x for x in c.contacts if x.role == ContactRole.BILLING and x.email), None)
        cells = [
            c.name,
            c.legal_name,
            c.website,
            c.industry,
            c.headquarters,
            c.tier,
            c.status,
            c.payment_terms,
            "" if c.credit_limit is None else f"{c.credit_limit:.2f}",
            c.account_owner,
            p.name if p else "",
            p.email if p else "",
            p.phone if p else "",
            billing.email if billing else "",
            locations_summary(c),
            c.customer_since.isoformat() if c.customer_since else "",
            "yes" if c.weekly_report else "no",
            c.notes,
        ]
        w.writerow([_cell(str(x)) for x in cells])
    return buf.getvalue()
