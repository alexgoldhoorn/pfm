#!/usr/bin/env python3
"""Put mutual funds' stored daily prices back on the days they belong to.

The daily price update used to store a fund's value under the day it was
fetched, about two trading days after the day the value is for. This reads
each fund's dated history from Yahoo and moves the stored rows to match.
Manual prices and backfilled closes are not touched.

Without ``--apply`` it only prints what it would do. Back the database up
before applying.

    python scripts/redate_fund_prices.py --db portfolio.db
    python scripts/redate_fund_prices.py --db portfolio.db --apply
"""

import argparse
import math
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from portf_manager.database import Database  # noqa: E402
from portf_manager.services import price_redate  # noqa: E402
from portf_manager.services.price_updater import (  # noqa: E402
    yahoo_priceable,
    yahoo_symbol_for,
)

# Yahoo history is read from this many days before the first stored daily row.
LEAD_DAYS = 14


def yahoo_closes(ticker: str, start: date) -> dict[str, float]:
    """Dated closes for a ticker from Yahoo, in its quote currency."""
    import yfinance as yf

    hist = yf.Ticker(ticker).history(start=start, end=date.today() + timedelta(days=1))
    closes = {}
    for idx, row in hist.iterrows():
        close = float(row["Close"])
        if math.isfinite(close) and close > 0:
            closes[idx.date().isoformat()] = close
    return closes


def main() -> int:
    """Run the preview, or the repair with ``--apply``."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--db", default="portfolio.db", help="pfm SQLite file")
    parser.add_argument("--apply", action="store_true", help="rewrite the rows")
    args = parser.parse_args()

    db = Database(args.db)
    plans = []
    for asset in db.get_all_assets(active_only=True):
        if asset.get("asset_type") != price_redate.FUND_TYPE:
            continue
        if not yahoo_priceable(asset):
            continue
        stored = db.get_price_history(asset["id"])
        daily = [r for r in stored if r.get("source") == price_redate.DAILY_SOURCE]
        if not daily:
            continue
        first = min(str(r["price_date"])[:10] for r in daily)
        start = date.fromisoformat(first) - timedelta(days=LEAD_DAYS)
        try:
            closes = yahoo_closes(yahoo_symbol_for(asset, asset["symbol"]), start)
        except Exception as e:  # noqa: BLE001
            print(f"{asset['symbol']}: Yahoo history failed: {e}", file=sys.stderr)
            return 1
        plan = price_redate.plan_redate(asset, stored, closes)
        plans.append(plan)
        print(plan.line())

    todo = [p for p in plans if p.changes]
    print(f"{len(todo)} fund(s) to re-date, {len(plans) - len(todo)} left alone.")
    if not args.apply:
        print("Preview only. Add --apply to rewrite the rows.")
        return 0
    for plan in todo:
        removed, added = price_redate.apply_redate(db, plan)
        print(f"{plan.symbol}: removed {removed}, added {added}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
