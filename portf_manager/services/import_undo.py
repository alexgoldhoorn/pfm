"""Undo the last import: remove exactly the rows one import wrote.

Every import that writes something records an *import batch*: the ids of the
rows it created (transactions, cash bookings, fixed deposits, assets, bank
rows), each with a fingerprint of what was written, and the previous values of
every existing row it changed (duplicates it overwrote, an asset type it
corrected, the far leg of a transfer it linked). The batch lives in
``kv_cache`` under one key per import kind, for ``UNDO_WINDOW_S`` seconds and
until the next import of that kind replaces it: no schema change.

``undo_batch`` deletes the created rows and puts the previous values back. It
never touches a row that existed before the import (it only restores values it
saved), and it leaves alone a row that was edited after the import (its
fingerprint or values no longer match): those are counted as ``kept`` and named
in ``problems``. A row that is already gone counts as removed. Anything that
fails is reported, and the batch is kept so the undo can be tried again.
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from typing import Any, Dict, Iterable, List, Optional

logger = logging.getLogger(__name__)

# How long "Undo import" stays offered after an import.
UNDO_WINDOW_S = 30 * 60
KINDS = ("broker", "bank")
_KEY = "import_undo:"
# Imports and undos of the same kind never interleave.
UNDO_LOCK = threading.Lock()

# The fields of a bank row an import or transfer settling may change.
SPENDING_STATE = (
    "category",
    "is_transfer",
    "transfer_link_type",
    "transfer_link_id",
    "transfer_source",
)
# The fields of a transaction an "overwrite" import changes.
TX_OVERWRITE = ("total_amount", "fees", "tax", "currency", "description")


def _norm(value: Any) -> Any:
    """Comparable form of a stored value (floats rounded, bools as ints)."""
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, float):
        return round(value, 6)
    if value is None:
        return None
    if isinstance(value, int):
        return value
    return str(value)


def _pick(row: Optional[Dict], fields: Iterable[str]) -> Dict[str, Any]:
    row = row or {}
    return {f: _norm(row.get(f)) for f in fields}


def spending_state(row: Optional[Dict]) -> Dict[str, Any]:
    """The transfer/category state of a bank row, comparable."""
    return _pick(row, SPENDING_STATE)


_TX_FP = ("asset_id", "transaction_type", "quantity", "transaction_date")
_BOOKING_FP = ("date", "action", "amount", "portfolio_id")
_DEPOSIT_FP = ("name", "principal", "maturity_date")
_SPENDING_FP = ("portfolio_id", "date", "amount", "description")


class ImportBatch:
    """What one import wrote, recorded while it writes."""

    def __init__(self, kind: str) -> None:
        if kind not in KINDS:
            raise ValueError(f"Unknown import kind {kind!r}")
        self.kind = kind
        self.batch_id = uuid.uuid4().hex[:16]
        self.transactions: List[Dict] = []
        self.bookings: List[Dict] = []
        self.deposits: List[Dict] = []
        self.new_assets: List[int] = []
        # {id, old, new}
        self.type_changes: List[Dict] = []
        # {id, prev, after}
        self.tx_overwrites: List[Dict] = []
        self.spending: List[Dict] = []
        # bank rows the import changed: overwritten duplicates and the far
        # leg of a transfer it linked. {id, prev, after}
        self.spending_changes: List[Dict] = []

    # -- recording ---------------------------------------------------------

    def created_transaction(self, db, tx_id: int) -> None:
        self.transactions.append(
            {"id": tx_id, "fp": _pick(db.get_transaction(tx_id), _TX_FP)}
        )

    def created_booking(self, db, booking_id: int) -> None:
        self.bookings.append(
            {"id": booking_id, "fp": _pick(db.get_booking(booking_id), _BOOKING_FP)}
        )

    def created_deposit(self, db, deposit_id: int) -> None:
        self.deposits.append(
            {
                "id": deposit_id,
                "fp": _pick(db.get_fixed_deposit(deposit_id), _DEPOSIT_FP),
            }
        )

    def created_spending(self, db, spending_id: int) -> None:
        self.spending.append(
            {
                "id": spending_id,
                "fp": _pick(db.get_spending_transaction(spending_id), _SPENDING_FP),
            }
        )

    def overwrote_transaction(self, tx_id: int, prev: Dict, db) -> None:
        self.tx_overwrites.append(
            {
                "id": tx_id,
                "prev": _pick(prev, TX_OVERWRITE),
                "after": _pick(db.get_transaction(tx_id), TX_OVERWRITE),
            }
        )

    def changed_spending(
        self, spending_id: int, prev: Dict, after: Dict, overwritten: bool = False
    ) -> None:
        """Record a bank row the import changed (prev: its state before)."""
        for c in self.spending_changes:
            # the first "prev" is the state before the import: keep it
            if c["id"] == spending_id:
                c["after"] = after
                c["overwritten"] = c["overwritten"] or overwritten
                return
        if prev == after and not overwritten:
            return
        self.spending_changes.append(
            {
                "id": spending_id,
                "prev": prev,
                "after": after,
                "overwritten": overwritten,
            }
        )

    def is_empty(self) -> bool:
        return not (
            self.transactions
            or self.bookings
            or self.deposits
            or self.new_assets
            or self.type_changes
            or self.tx_overwrites
            or self.spending
            or self.spending_changes
        )

    def payload(self) -> Dict[str, Any]:
        now = time.time()
        return {
            "batch_id": self.batch_id,
            "kind": self.kind,
            "created_at": now,
            "expires_at": now + UNDO_WINDOW_S,
            "transactions": self.transactions,
            "bookings": self.bookings,
            "deposits": self.deposits,
            "new_assets": self.new_assets,
            "type_changes": self.type_changes,
            "tx_overwrites": self.tx_overwrites,
            "spending": self.spending,
            "spending_changes": self.spending_changes,
        }

    def save(self, db) -> Optional[Dict[str, Any]]:
        """Store the batch (replacing the last one of its kind).

        Returns:
            The batch summary for the import response, or None when the import
            wrote nothing (then the previous batch stays undoable).
        """
        if self.is_empty():
            return None
        data = self.payload()
        db.cache_set(_KEY + self.kind, data, ttl_seconds=UNDO_WINDOW_S)
        return summary(data)


def summary(data: Dict[str, Any]) -> Dict[str, Any]:
    """What the client needs to offer the undo: id, expiry and counts."""
    return {
        "batch_id": data["batch_id"],
        "kind": data["kind"],
        "expires_at": data["expires_at"],
        "counts": {
            "transactions": len(data.get("transactions") or []),
            "bookings": len(data.get("bookings") or []),
            "deposits": len(data.get("deposits") or []),
            "bank_rows": len(data.get("spending") or []),
            "overwritten": len(data.get("tx_overwrites") or [])
            + len(
                [c for c in data.get("spending_changes") or [] if c.get("overwritten")]
            ),
        },
    }


def latest_batches(db) -> List[Dict[str, Any]]:
    """The undoable batches (at most one per kind), newest first."""
    out = []
    for kind in KINDS:
        data = db.cache_get(_KEY + kind)
        if data and data.get("expires_at", 0) > time.time():
            out.append(summary(data))
    return sorted(out, key=lambda s: -s["expires_at"])


def find_batch(db, batch_id: str) -> Optional[Dict[str, Any]]:
    for kind in KINDS:
        data = db.cache_get(_KEY + kind)
        if data and data.get("batch_id") == batch_id:
            return data
    return None


def _asset_still_used(conn, asset_id: int) -> List[str]:
    """Tables (other than prices) with rows that still point at the asset."""
    used = []
    tables = [
        r[0]
        for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).fetchall()
    ]
    for table in tables:
        if table in ("assets", "prices"):
            continue
        for fk in conn.execute(f'PRAGMA foreign_key_list("{table}")').fetchall():
            # (id, seq, table, from, to, on_update, on_delete, match)
            if fk[2] != "assets":
                continue
            hit = conn.execute(
                f'SELECT 1 FROM "{table}" WHERE "{fk[3]}" = ? LIMIT 1', (asset_id,)
            ).fetchone()
            if hit:
                used.append(table)
    return used


def undo_batch(db, data: Dict[str, Any]) -> Dict[str, Any]:
    """Remove what the batch created and restore what it changed.

    Args:
        db: Database.
        data: A stored batch (``find_batch``).

    Returns:
        ``{batch_id, kind, removed: {...}, restored, kept, problems, done}``.
        ``done`` False means something could not be undone; the batch is kept
        for another try. Otherwise the batch is deleted.
    """
    removed = {
        "transactions": 0,
        "bookings": 0,
        "deposits": 0,
        "bank_rows": 0,
        "assets": 0,
    }
    restored = 0
    kept = 0
    problems: List[str] = []
    failed = False

    def _gone_or_same(row: Optional[Dict], fp: Dict, fields) -> Optional[bool]:
        # None: already gone; True: unchanged since the import; False: edited
        if row is None:
            return None
        return _pick(row, fields) == fp

    deleted_bookings = set()
    deleted_spending = set()

    # Bank rows this import created.
    for item in data.get("spending") or []:
        sid = item["id"]
        try:
            row = db.get_spending_transaction(sid)
            same = _gone_or_same(row, item["fp"], _SPENDING_FP)
            if same is None:
                removed["bank_rows"] += 1
                continue
            if not same:
                kept += 1
                problems.append(f"bank row #{sid} was changed after the import: kept")
                continue
            db.delete_spending_transaction(sid)
            deleted_spending.add(sid)
            removed["bank_rows"] += 1
        except Exception as e:
            failed = True
            problems.append(f"bank row #{sid}: {e}")

    # Cash bookings this import created.
    for item in data.get("bookings") or []:
        bid = item["id"]
        try:
            same = _gone_or_same(db.get_booking(bid), item["fp"], _BOOKING_FP)
            if same is None:
                removed["bookings"] += 1
                continue
            if not same:
                kept += 1
                problems.append(
                    f"cash booking #{bid} was changed after the import: kept"
                )
                continue
            db.delete_booking(bid)
            deleted_bookings.add(bid)
            removed["bookings"] += 1
        except Exception as e:
            failed = True
            problems.append(f"cash booking #{bid}: {e}")

    # Existing bank rows the import changed: an overwritten duplicate, or the
    # far leg of a transfer linked to a row or booking removed above. Their
    # previous state comes back unless they were edited since.
    for change in data.get("spending_changes") or []:
        sid = change["id"]
        try:
            row = db.get_spending_transaction(sid)
            if row is None:
                continue
            now = spending_state(row)
            # deleting the near leg resets the far one to uncategorised:
            # that, too, is a state this undo caused
            reset = {
                "category": "uncategorized",
                "is_transfer": 0,
                "transfer_link_type": None,
                "transfer_link_id": None,
                "transfer_source": None,
            }
            if now != change["after"] and now != reset:
                kept += 1
                problems.append(f"bank row #{sid} was changed after the import: kept")
                continue
            if now != change["prev"]:
                db.update_spending_transaction(sid, **change["prev"])
                restored += 1
        except Exception as e:
            failed = True
            problems.append(f"bank row #{sid}: {e}")

    # Transactions this import created.
    for item in data.get("transactions") or []:
        tid = item["id"]
        try:
            same = _gone_or_same(db.get_transaction(tid), item["fp"], _TX_FP)
            if same is None:
                removed["transactions"] += 1
                continue
            if not same:
                kept += 1
                problems.append(
                    f"transaction #{tid} was changed after the import: kept"
                )
                continue
            db.delete_transaction(tid)
            removed["transactions"] += 1
        except Exception as e:
            failed = True
            problems.append(f"transaction #{tid}: {e}")

    # Duplicates the import overwrote: their previous values come back.
    for change in data.get("tx_overwrites") or []:
        tid = change["id"]
        try:
            row = db.get_transaction(tid)
            if row is None:
                continue
            if _pick(row, TX_OVERWRITE) != change["after"]:
                kept += 1
                problems.append(
                    f"transaction #{tid} was changed after the import: kept"
                )
                continue
            db.update_transaction(tid, **change["prev"])
            restored += 1
        except Exception as e:
            failed = True
            problems.append(f"transaction #{tid}: {e}")

    # Asset types the import corrected.
    for change in data.get("type_changes") or []:
        aid = change["id"]
        try:
            asset = db.get_asset(aid)
            if asset is None:
                continue
            if asset.get("asset_type") != change["new"]:
                kept += 1
                problems.append(f"asset #{aid} type was changed after the import: kept")
                continue
            db.update_asset(aid, asset_type=change["old"])
            restored += 1
        except Exception as e:
            failed = True
            problems.append(f"asset #{aid} type: {e}")

    # Fixed deposits this import created.
    for item in data.get("deposits") or []:
        did = item["id"]
        try:
            same = _gone_or_same(db.get_fixed_deposit(did), item["fp"], _DEPOSIT_FP)
            if same is None:
                removed["deposits"] += 1
                continue
            if not same:
                kept += 1
                problems.append(
                    f"fixed deposit #{did} was changed after the import: kept"
                )
                continue
            db.delete_fixed_deposit(did)
            removed["deposits"] += 1
        except Exception as e:
            failed = True
            problems.append(f"fixed deposit #{did}: {e}")

    # Assets this import created, once nothing points at them any more (their
    # fetched prices go with them).
    for aid in data.get("new_assets") or []:
        try:
            with db.get_connection() as conn:
                if (
                    conn.execute("SELECT 1 FROM assets WHERE id = ?", (aid,)).fetchone()
                    is None
                ):
                    continue
                used = _asset_still_used(conn, aid)
                if used:
                    kept += 1
                    problems.append(
                        f"asset #{aid} is still used ({', '.join(sorted(set(used)))}): kept"
                    )
                    continue
                conn.execute("DELETE FROM prices WHERE asset_id = ?", (aid,))
                conn.execute("DELETE FROM assets WHERE id = ?", (aid,))
                conn.commit()
            removed["assets"] += 1
        except Exception as e:
            failed = True
            problems.append(f"asset #{aid}: {e}")

    if not failed:
        db.cache_delete(_KEY + data["kind"])
    else:
        logger.error("Import undo %s incomplete: %s", data["batch_id"], problems)
    return {
        "batch_id": data["batch_id"],
        "kind": data["kind"],
        "removed": removed,
        "restored": restored,
        "kept": kept,
        "problems": problems,
        "done": not failed,
    }


def unlinked_spending_states(db) -> Dict[int, Dict[str, Any]]:
    """State of every bank row with no transfer link, before settling."""
    return {
        r["id"]: spending_state(r) for r in db.list_unlinked_spending_transactions()
    }


def record_linked_rows(
    db,
    batch: ImportBatch,
    link_type: str,
    link_ids: List[int],
    before: Dict[int, Dict[str, Any]],
) -> None:
    """Record the existing bank rows settling linked to this import's rows.

    Args:
        db: Database.
        batch: The import's batch.
        link_type: ``booking`` or ``spending``.
        link_ids: The ids the import created (bookings or bank rows).
        before: ``unlinked_spending_states`` taken before settling.
    """
    if not link_ids:
        return
    created = {s["id"] for s in batch.spending}
    marks = ",".join("?" for _ in link_ids)
    with db.get_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM spending_transactions WHERE transfer_link_type = ? "
            f"AND transfer_link_id IN ({marks})",
            (link_type, *link_ids),
        ).fetchall()
    for r in rows:
        row = dict(r)
        if row["id"] in created or row["id"] not in before:
            continue
        batch.changed_spending(row["id"], before[row["id"]], spending_state(row))
