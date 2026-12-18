#!/usr/bin/env python3
"""Add the missing exchange rates to trades Portfolio Dividend Tracker holds.

Until 2026-12-18 pfm exported foreign-currency trades without a rate, so PDT
paid them from a USD, GBP or SEK cash balance the brokers never had. This
gives each such transaction its trade-date rate. Nothing else on the row is
sent differently, and each row is read back after its update.

Without ``--apply`` it only prints what it would do.

    PDT_API_TOKEN=... python scripts/pdt_repair_rates.py --db portfolio.db
    PDT_API_TOKEN=... python scripts/pdt_repair_rates.py --db portfolio.db --apply
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from portf_manager.database import Database  # noqa: E402
from portf_manager.services import pdt_api  # noqa: E402


def main() -> int:
    """Run the preview, or the repair with ``--apply``."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--db", default="portfolio.db", help="pfm SQLite file")
    parser.add_argument("--apply", action="store_true", help="update PDT")
    args = parser.parse_args()

    client = pdt_api.client_from_env()
    if client is None:
        print(f"{pdt_api.TOKEN_ENV} is not set.", file=sys.stderr)
        return 2
    try:
        plan = pdt_api.build_plan(Database(args.db), client)
        repairs, left = pdt_api.rate_repairs(plan)
        for line in left:
            print(f"left alone: {line}")
        for repair in repairs:
            print(repair.line())
        print(f"{len(repairs)} transaction(s) to give a rate, {len(left)} left alone.")
        if not args.apply:
            print("Preview only. Add --apply to update PDT.")
            return 0
        done = pdt_api.apply_rate_repairs(client, repairs)
        print(f"Updated {len(done)} transaction(s) in PDT.")
        return 0
    except pdt_api.PDTApiError as e:
        print(f"PDT: {e}", file=sys.stderr)
        for line in e.lines():
            print(f"  {line}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
