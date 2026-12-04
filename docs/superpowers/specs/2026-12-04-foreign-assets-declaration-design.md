# Foreign-assets declaration check (Modelo 720 / 721) — design

Date: 2026-12-04. Status: approved (short design).

## Intent

pfm produces the IRPF report but says nothing about the informative returns on
assets held abroad. A Spanish resident must file Modelo 720 (accounts,
securities/funds, property) and Modelo 721 (crypto) between 1 January and
31 March when a block passes a threshold. The feature answers, per year:
"do I have to file, for which block, and with which rows?".

## Rules implemented

- Blocks: `accounts` (720), `securities` (720), `crypto` (721). Thresholds are
  per block, summed over every foreign custodian.
- `accounts`: file when the 31 December balance **or** the Q4 average balance
  is above 50,000 EUR. `securities` and `crypto`: 31 December value above
  50,000 EUR. Negative balances net against positive ones.
- Re-filing: once a block was declared, file again only when its value has
  grown by more than 20,000 EUR over the last declared value.
- Informational only, not tax advice; every response carries that note.

## Goals

- A custody country per portfolio/bank account; "abroad" = set and not `ES`.
  Never inferred from an ISIN. A portfolio with no country is reported as
  "not classified" (with a suggestion for known brokers), never skipped.
- One service computes the blocks for a year; for the current year it is the
  position to date (as of today, Q4 average over the Q4 days so far).
- A per-holding filing table (custodian, country, name, ISIN, quantity,
  value in EUR).
- Record what was last declared per block and year, for the 20,000 rule.
- Surfaces: API, Tax-tab card, MCP tool, Action Item (January to March).

## Non-goals

- The AEAT submission file. Property. Manual net-worth lines (listed as
  "not covered"). Detecting "sold something previously declared" (a fixed
  note reminds the user). Fixed deposits.

## Anti-goals

- A verdict of "no need to file" while a portfolio is unclassified or a held
  asset has no price for the date: the verdict must then be "incomplete".

## Approaches

1. **Custody country on the portfolio (picked).** One nullable column; the
   user states where the account is held. Matches the rule ("situated or
   deposited abroad") and the existing portfolio = broker model.
2. Infer from ISIN prefix or broker name. Rejected: an IE/LU fund held at a
   Spanish bank is not abroad; a wrong guess gives a wrong legal verdict.
3. A separate custodians table. Rejected: a second entity for what the
   portfolio already is.

## Design

- Schema v49: `portfolios.custody_country` (TEXT, nullable, ISO 3166-1
  alpha-2, upper case; the migration sets nothing) and `foreign_declarations`
  (`year`, `block` CHECK, `value_eur`, `filed_on`, `note`; PK `(year, block)`).
- `KNOWN_BROKERS` gains `country`; used only as the suggestion.
- `portf_manager/services/foreign_assets.py::compute_foreign_assets(db, year,
  today=None)`:
  - valuation day = 31 December of `year`, or today when `year` is the
    current year (`provisional: true`);
  - securities/crypto: positions replayed to that day x last stored price on
    or before it (a price older than 10 days marks the row `stale_price`) x
    FX on that day; `asset_type == 'crypto'` goes to `crypto`, cash-type
    assets to `accounts`, the rest to `securities`;
  - accounts: bank-type portfolios from statement balances (balance on the
    day; Q4 average = day-weighted over 1 Oct to the valuation day), plus the
    broker cash of foreign brokerage portfolios (ledger replayed per day);
  - per block: `value_eur`, `q4_average_eur` (accounts), `threshold_eur`,
    `last_declared` (most recent earlier declaration), `verdict` in
    `file` | `refile` | `no_need` | `incomplete`, `reason`, `rows`.
- API (`portf_server/routers/analytics.py`, plain `def`):
  `GET /analytics/foreign-assets?year=`,
  `PUT /analytics/foreign-assets/declarations/{year}/{block}`,
  `DELETE` of the same.
- Portfolio create/update accept `custody_country`; the broker form gets a
  "Held in (country)" field.
- Web: a "Assets abroad (720 / 721)" card on the Analytics Tax tab.
- MCP: `foreign_assets_check(year)` (read-only).
- Action Item `check_foreign_assets`: 1 January to 31 March, when last
  year's verdict for any block is `file`, `refile` or `incomplete`.

## Left to the builder

Row layout of the card, wording, helper placement, test fixtures (invented
names and `US0000000001`-family ISINs only).
