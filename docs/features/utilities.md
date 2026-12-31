# Utilities (electricity, gas, water)

Usage, unit cost and the reason a bill changed, from the bills themselves.
Page `utilities` (Planning). Design: `docs/superpowers/specs/2026-12-31-utilities-tracking-design.md`.

**A bill explains a bank charge; it is not a payment.** Nothing here writes a
spending row, and no figure from this page is added to Spending, Budget or the
forecast.

## Parts

| Part | Where |
|---|---|
| Table | `utility_bills` (schema v51), CRUD in `database.py` |
| PDF reading | `portf_manager/parsers/utility_bills/` (`pypdf` text, one module per supplier; now `som_energia.py`) |
| Sums, linking, Action Item | `portf_manager/services/utilities.py` |
| API | `portf_server/routers/utilities.py`, prefix `/api/v1/utilities` |
| Page | `web_client/js/pfm_utilities.js`, `#utilitiesPage` |
| MCP | `utilities(months)` in `mcp/pfm_mcp/tools/spending.py` |

## Endpoints

- `POST /parse`: one PDF (5 MB, 10 pages) to `{bill, problems, warnings, duplicate_id}`. Writes nothing. Figures that disagree come back null with the reason in `problems`. Unreadable or unknown supplier: 422.
- `GET /bills?kind=&year=`, `POST /bills`, `PUT /bills/{id}`, `DELETE /bills/{id}`. A bill stored already: 409, detail `{message, id}`. An overlap with another bill is only a warning.
- `GET /bills/{id}/candidates`, `PUT /bills/{id}/link` `{spending_id | null}`.
- `GET /summary?months=24`: per utility the months, `last_12`, `previous_12`, `years`, `changes`, `gaps`.

## How the figures are made

- **Months.** A bill is spread evenly over its days. A month is `complete` only when bills cover every day; the 12-month totals need 12 complete months, else they are null, never a part total. A bill over 45 days marks its months `estimated`.
- **Why it changed** (`explain_change`). Per band, usage = change in usage × average price and price = change in price × average usage, both with tax at the average rate; then fixed costs, a different tax rate, and other. The parts add up to the change to the cent. Usage cost outside the bands (grid adjustments) is a band of its own. Without cost parts on both bills there is no split, only the reason.
- **Years** follow the date of the charge, so they compare with Spending.

## Bank charge

`link_bills` runs after a bill is saved and at the end of every bank import. It
links only when exactly one non-transfer EUR row has the amount to the cent, in
the window (due date −5 to +15 days; without one, 45 days from the issue date or
the period's end), and the row names the supplier. A bank's own name for a
supplier is learned from a link made by hand.

`waiting` means the bank rows do not reach past the window; `not_found` that they
do. The account that paid this supplier before decides, else every account in
use at that time. `check_utility_bills` raises a medium Action Item a week after,
for bills of the last 90 days.

## Must-know gotchas before editing

- **Nothing personal is stored, logged or returned:** no name, tax id, address, supply point, contract, meter number, bank details or PDF text. Never put a real bill, or its figures, in a test; the parser tests use invented text.
- A new supplier is a module with `matches(text)` and `parse(text)`, listed in the package. A cost line it does not know must be reported (`check_bill`), not dropped or guessed.
- `pypdf` is imported inside the function: the dev container's venv is a named volume that an image rebuild does not refresh, and a missing package must not stop the API. Run `uv sync --frozen --no-install-project` in the container after adding a dependency.
- `rejected` (a link the user removed) is never linked again automatically. A deleted bank row sets `spending_id` to null and the bill is looked for again.
- `link_bills_quietly` keeps an import working when linking fails; it logs the error.
- `usage_lines` belong to the usage and period they were read with; the page drops them when either is edited.
