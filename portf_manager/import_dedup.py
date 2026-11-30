"""Duplicate detection shared by every import path.

The web import, the PDT Google Sheets pull and the CLI PDT import all use this,
so re-running any of them over data that is already stored adds nothing.

Two rules hold throughout:

- A row is compared only with data stored before this import started, never
  with rows of the same import. Two identical trades or deposits in one file
  are both real.
- Each stored row matches at most one incoming row.

Bookings get the same treatment from ``Database.match_existing_bookings``,
which matches a whole import at once.
"""

import re
from typing import Any, Dict, Iterable, Optional, Set

# Description prefixes the import paths write, in match order: the first
# pattern found names the path that stored a row.
_SOURCE_PATTERNS = (
    (re.compile(r"statement reconciliation", re.I), "statement reconciliation"),
    (re.compile(r"indexa api", re.I), "Indexa API"),
    (re.compile(r"PDT Sheets sync", re.I), "PDT Sheets sync"),
    (re.compile(r"Coinbase CSV", re.I), "Coinbase CSV"),
    (re.compile(r"^Imported from CSV", re.I), "CLI CSV import"),
    # A MyInvestor/Indexa statement row keeps its raw "dd/mm/yyyy;..." line.
    (re.compile(r"^\d{2}/\d{2}/\d{4};"), "bank statement import"),
)


class TransactionDeduplicator:
    """Tracks one import run's transaction matches and inserts.

    Args:
        db: The database adapter.
        claimed_ids: Stored transaction ids that are already spoken for, so
            they match no row of this run. A preview pairs some file rows with
            stored rows; when the user leaves those file rows out of the save,
            their stored rows must not match the rows that are saved instead
            (two identical lines against one stored row add exactly one).
    """

    def __init__(self, db, claimed_ids: Optional[Iterable[int]] = None) -> None:
        self.db = db
        self._seen: Set[int] = set(claimed_ids or ())
        self.skipped = 0

    def find(self, **fields: Any) -> Optional[Dict]:
        """Return the stored transaction this row duplicates, or None.

        Takes the keyword arguments of ``Database.find_duplicate_transaction``.
        A match is consumed, so it can't match a second row, and counted in
        ``skipped``.
        """
        # The CLI's server mode passes an HTTP client, which can't look rows
        # up; it imports as before, without the check.
        if not hasattr(self.db, "find_duplicate_transaction"):
            return None
        match = self.db.find_duplicate_transaction(**fields, exclude_ids=self._seen)
        if match:
            self._seen.add(match["id"])
            self.skipped += 1
        return match

    def inserted(self, transaction_id: int) -> None:
        """Record a row this import created so later rows can't match it."""
        self._seen.add(transaction_id)


def transaction_source(description: Optional[str]) -> str:
    """Name the import path that wrote a transaction, from its description.

    Args:
        description: The stored transaction description.

    Returns:
        A short label such as "bank statement import" or "statement
        reconciliation"; "manual / other" when no known prefix matches.
    """
    text = (description or "").strip()
    for pattern, label in _SOURCE_PATTERNS:
        if pattern.search(text):
            return label
    return "manual / other"
