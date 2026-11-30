"""Reconcile a broker statement's transactions against what pfm already holds.

A reconciliation adds the statement rows pfm is missing and nothing else. It is
the one supported way to back-fill rows after comparing a statement (or the
Indexa API) with the ledger; inserting rows one by one through
``POST /transactions`` skips duplicate detection, which is how a 2026-10 manual
reconciliation stored rows that a bank-statement import had already written.

Matching uses the same rules as every import path
(``import_dedup.TransactionDeduplicator`` over
``Database.find_duplicate_transaction``):

- Each incoming row is compared with every stored row of the same portfolio,
  asset, type and date, whichever path wrote it, within the cash tolerance.
- The match is a multiset one: each stored row satisfies at most one incoming
  row, and incoming rows never match rows this run inserted. Two identical
  statement rows against one stored row add exactly one.
- A row carrying a ``source_ref`` (the raw statement line, say) that an earlier
  row of the same run already carried is the same statement line fed twice
  (overlapping statement files) and is dropped, so a run never creates a row
  twice from one source line.

Running the same reconciliation again therefore adds nothing.
"""

from typing import Any, Dict, Iterable, List, Optional, Set

from portf_manager.import_dedup import TransactionDeduplicator
from portf_manager.services.import_undo import ImportBatch

_REQUIRED = (
    "asset_id",
    "portfolio_id",
    "transaction_type",
    "quantity",
    "price",
    "transaction_date",
)


def _total(row: Dict[str, Any]) -> float:
    """Return the row's total amount, defaulting to quantity x price ± fees."""
    if row.get("total_amount") is not None:
        return float(row["total_amount"])
    base = float(row["quantity"]) * float(row["price"])
    fees = float(row.get("fees") or 0.0)
    return base - fees if row["transaction_type"] == "sell" else base + fees


def reconcile_transactions(
    db: Any, rows: Iterable[Dict[str, Any]], dry_run: bool = False
) -> Dict[str, Any]:
    """Add the statement rows that are not stored yet; idempotent.

    Args:
        db: Database instance.
        rows: Statement rows. Each needs ``asset_id``, ``portfolio_id``,
            ``transaction_type``, ``quantity``, ``price`` and
            ``transaction_date``; ``total_amount``, ``fees``, ``tax``,
            ``currency``, ``description`` and ``source_ref`` are optional.
        dry_run: Report what would be added without writing anything.

    Returns:
        ``{"added": [...], "matched": [...], "repeated_source": [...],
        "undo": <batch summary or None>}``. ``added`` lists each new row
        (with its ``id`` unless ``dry_run``), ``matched`` the input index and
        the stored row id it matched, ``repeated_source`` the input indexes
        dropped as a repeat of an earlier row's ``source_ref``.

    Raises:
        ValueError: A row misses a required field.
    """
    dedup = TransactionDeduplicator(db)
    batch: Optional[ImportBatch] = None if dry_run else ImportBatch("broker")
    seen_refs: Set[str] = set()
    added: List[Dict[str, Any]] = []
    matched: List[Dict[str, Any]] = []
    repeated: List[int] = []

    for idx, row in enumerate(rows):
        missing = [k for k in _REQUIRED if row.get(k) in (None, "")]
        if missing:
            raise ValueError(f"row {idx}: missing {', '.join(missing)}")
        tx_type = str(row["transaction_type"]).lower()
        ref = row.get("source_ref")
        if ref:
            if ref in seen_refs:
                repeated.append(idx)
                continue
            seen_refs.add(ref)

        existing = dedup.find(
            asset_id=int(row["asset_id"]),
            transaction_type=tx_type,
            quantity=float(row["quantity"]),
            price=float(row["price"]),
            transaction_date=str(row["transaction_date"]),
            portfolio_id=int(row["portfolio_id"]),
        )
        if existing:
            matched.append({"index": idx, "id": existing["id"]})
            continue

        out = {
            "index": idx,
            "asset_id": int(row["asset_id"]),
            "portfolio_id": int(row["portfolio_id"]),
            "transaction_type": tx_type,
            "quantity": float(row["quantity"]),
            "price": float(row["price"]),
            "total_amount": _total({**row, "transaction_type": tx_type}),
            "transaction_date": str(row["transaction_date"]),
        }
        if not dry_run:
            new_id = db.create_transaction(
                asset_id=out["asset_id"],
                transaction_type=tx_type,
                quantity=out["quantity"],
                price=out["price"],
                total_amount=out["total_amount"],
                transaction_date=out["transaction_date"],
                portfolio_id=out["portfolio_id"],
                fees=float(row.get("fees") or 0.0),
                tax=float(row.get("tax") or 0.0),
                currency=row.get("currency")
                or (db.get_asset(out["asset_id"]) or {}).get("currency"),
                description=row.get("description"),
            )
            # An inserted row can't satisfy a later incoming row: identical
            # rows of one statement are separate real transactions.
            dedup.inserted(new_id)
            batch.created_transaction(db, new_id)
            out["id"] = new_id
        added.append(out)

    return {
        "added": added,
        "matched": matched,
        "repeated_source": repeated,
        "undo": batch.save(db) if batch is not None else None,
    }
