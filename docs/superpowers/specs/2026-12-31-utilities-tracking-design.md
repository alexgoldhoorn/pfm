# Utilities tracking (electricity, gas, water) — design

Date: 2026-12-31. Status: approved 2026-12-31, step 1 built. Reference: `docs/features/utilities.md`.

## Intent

pfm knows what each utility costs, because the bank charge is a spending row.
It does not know how much was used, so it cannot say why a bill changed. This
feature stores one record per bill and answers:

1. What do I pay and use per month, and what does a unit really cost me?
2. When a bill goes up, how much comes from usage, price, fixed costs or tax?
3. Was every bill charged, and is any bill missing?

This spec is step 1: upload or type a bill, and the page. Step 2 (reading the
bills from email automatically) is outlined at the end and gets its own spec.

## Goals

- A **Utilities** page of its own in pfm, next to Budget in the menu.
- Upload a PDF bill, check the preview, save. Any bill can also be typed.
- Cost, usage and all-in price per unit, by month, against last year.
- Each change split into usage, price, fixed, tax and other, adding up exactly.
- Each bill linked to its bank charge; bills without a charge are flagged.

## Non-goals

- Internet and phone: a flat price, already covered by Recurring charges.
- Hourly or per-device usage: that belongs in Home Assistant.
- A tariff comparator, usage forecasts, or the home-office tax deduction (the
  yearly totals per utility are the input for it).
- Keeping the PDF.

## Anti-goals

- **Counting money twice.** The bank row stays the only source for spending,
  budget and forecast. A bill never creates or changes a spending amount.
- **A wrong number that looks right.** A bill whose parts do not add up is never
  pre-filled as if it were fine, and an incomplete month is never compared.
- **Personal data in the database or repo.** Name, tax id, address, supply-point
  code, contract, meter and bank details are never stored, logged or returned.

## Facts the design rests on

Checked on four electricity bills from one supplier, spread over a year:

- Same layout and language in all four; `pypdf` reads them as plain text, so no
  LLM is needed.
- The summary block adds up to the total to the cent in all four.
- **A bill can contain two tariffs.** Three of the four had a price change
  inside the period, with separate usage and prices for each part.
- **Tax rates change.** VAT and the electricity tax were cut for part of 2026,
  so tax must be its own cause. Otherwise a tax change looks like a price rise.
- Billing periods do not follow calendar months.

Not checked: the gas and water PDFs, for which there is no sample yet.

## Approaches

1. **Own page and table in pfm, linked to spending (picked).** The charges,
   login, backups and MCP server are already there.
2. A separate app. Rejected: it would need its own login, backup and deploy, and
   a sync back to pfm, for about 22 bills a year.
3. Extra columns on `spending_transactions`. Rejected: a bill has a period, bands
   and parts, can exist before its charge, and may never be charged.

## Design

### Schema v51: `utility_bills`

In both `_create_all_tables` and `_migrate_to_v51`. A new table only.

| Column | Notes |
|---|---|
| `id` | primary key |
| `kind` | CHECK `electricity`, `gas`, `water` |
| `supplier` | display name |
| `invoice_ref` | nullable; used only to detect duplicates |
| `issued_on`, `due_on` | dates, nullable |
| `period_start`, `period_end` | dates, both inclusive |
| `usage`, `unit` | `kWh` for electricity and gas, `m3` for water |
| `usage_lines` | JSON, nullable: `[{from, to, band, usage, unit_price}]` |
| `variable_eur` | usage-dependent cost before tax |
| `fixed_eur` | standing charges before tax (power, meter rental, social bonus) |
| `tax_eur` | every tax together |
| `other_eur` | untaxed extras, such as a voluntary donation |
| `total_eur` | amount charged; negative for a refund |
| `spending_id` | nullable, FK to `spending_transactions`, `ON DELETE SET NULL` |
| `link_source` | `auto`, `manual` or `rejected`, nullable |
| `source` | `pdf` or `manual` |
| `notes`, `created_at`, `updated_at` | |

- The four parts are nullable **as a group**: a typed bill may have only total,
  usage and period. It then counts for cost and usage, not for the split.
- Unique: `(kind, supplier, invoice_ref)` when a reference is present, otherwise
  `(kind, supplier, period_start, period_end)`. One spending row can be linked
  to one bill at most (partial unique index).

### Reading a PDF

`portf_manager/parsers/utility_bills/`: a registry of supplier parsers. Each has
`matches(text)` and `parse(text) -> ParsedBill`, works on text only, and so can
be tested without a PDF. The first parser covers the electricity supplier; gas
and water are typed by hand until a sample PDF exists.

The preview runs these checks:

- parts add up to the total (within 0.02);
- the usage lines add up to the usage on the bill (within 1 unit per band, since
  older bills round the meter readings);
- the usage lines cover the whole period without gaps;
- the period does not overlap a saved bill of the same kind (warning only).

A failed check names the figures that disagree and leaves those fields empty for
the user. An unknown supplier, a scanned PDF or an unreadable layout returns 422
with a plain reason, and the page offers the manual form.

A PDF is untrusted input: at most 5 MB and 10 pages, encrypted files refused,
read in memory, never written to disk, its text never logged.

### Linking to the bank charge

`services/utilities.py::link_bills(db)` runs after a bill is saved and after a
bank import (called from `_save_rows`; a failure there is logged and never fails
the import).

- Candidate: an unlinked, non-transfer row with the same amount to the cent,
  dated from 5 days before to 15 days after `due_on`. Without `due_on`: up to 45
  days after `issued_on`, or after `period_end` if that is missing too.
- Linked automatically only when there is exactly one candidate **and** its
  merchant or description contains the supplier name. Anything else is offered
  as a suggestion.
- A link the user removed is `rejected` and is not made again automatically.

Status of a bill: `linked`; `waiting` (the bank data does not reach the end of
the window yet); `not_found` (it does, and there is no charge). "Reaches" is
judged on the account that paid this supplier's previous bill, or on every bank
account when there is none. This is the rule recurring charges already use: a
missing statement is never read as a missing payment.

### Months

A bill is spread over calendar months by days. A month is `complete` only when
bills cover every day of it. Incomplete months are shown as such and left out of
averages and comparisons. Months from a bill longer than 45 days are marked
"estimated", because the split between those months is assumed to be even.

### Why it changed

`explain_change(a, b)` is a pure function comparing two bills, or two groups of
complete months. With base `B = variable + fixed`, tax rate `t = tax / B`, and
`k = 1 + average(t)`:

| Cause | Formula |
|---|---|
| Usage | `k × Σ Δusage × average price`, per band |
| Price | `k × Σ Δprice × average usage`, per band |
| Fixed | `k × Δfixed` |
| Tax | `Δt × average(B)` |
| Other | `Δother` |

- The causes add up to the change in the total exactly, with no remainder line.
  Tested on real bills with a tariff change and a tax change between them.
- Usage cost outside the bands (such as grid adjustment costs) is one extra band
  priced at its cost divided by total usage.
- Moving usage to a cheaper band counts as usage, so "price" means the tariff.
- A bill without bands is compared on total usage. If either side has no parts,
  or a zero base, the split is `null` with a reason, never a guess.

### API

`portf_server/routers/utilities.py`, prefix `/api/v1/utilities`, all plain `def`.
Fixed paths are registered before `/{id}`.

| Endpoint | Purpose |
|---|---|
| `POST /parse` | one PDF in, preview and checks out; writes nothing |
| `GET /bills?kind=&year=` | bills with their link status |
| `POST /bills`, `PUT /bills/{id}`, `DELETE /bills/{id}` | save, correct, delete |
| `GET /bills/{id}/candidates` | bank rows that could be the charge |
| `PUT /bills/{id}/link` | `{spending_id}`, or null to unlink |
| `GET /summary?months=24` | months, yearly totals, changes and gaps per kind |

Saving a duplicate returns 409 with the existing bill's id.

### Page

New file `web_client/js/pfm_utilities.js`, loaded after `pfm_budget.js`, plus the
entry in both menus, the command palette and the help text.

1. **One tile per utility:** last 12 months' cost, usage, and all-in price per
   unit, each against the 12 months before (only when both are complete).
2. **Monthly chart** for the chosen utility: cost as bars, last year alongside,
   with a switch to usage. Incomplete and estimated months look different.
3. **Why it changed:** one sentence and the causes, for the last bill against
   the one before or the same period last year.
4. **Bills:** period, usage, total, price per unit and link status, with edit,
   link and delete. Gaps between bills show as "no bill for these dates".

**Add bill** accepts several PDFs, previewed one by one, or opens the manual
form. A price increase is not red in itself; red is for a bill without a charge.
It must work at 390 px wide, following `DESIGN.md`.

### Action Item and MCP

- `check_utility_bills` (category `spending`, `medium`): one item per bill in
  `not_found` for 7 days, limited to bills due in the last 90 days so that
  loading old bills raises no flood.
- MCP `utilities(months=12)`, read-only: monthly cost, usage, price per unit and
  the last change. No invoice reference. Registering it on the gateway and with
  the finance agent is a separate step outside this repo.

## Tests

- Parser: invented bill text covering one tariff, two tariffs, reduced tax, and
  parts that do not add up. One PDF generated with `reportlab` covers extraction.
  Never a real bill, not even with the names changed.
- `explain_change`: adds up exactly in every case; only-usage, only-price and
  only-tax changes land fully in their own cause; missing parts give `null`.
- Months: a period across a year end, a gap, an overlap, a two-month bill.
- Linking: one candidate, two candidates, same amount from another merchant,
  rejected link, deleted bank row, import not far enough yet.
- Migration v50 to v51 and a fresh database; the `== 50` assertions.
- API: exact status codes. JS: preview, failed checks, empty state.

## Rollout

1. `pypdf` is a new dependency, and the live backend keeps its packages in a
   Docker volume that an image rebuild does **not** refresh. Import `pypdf`
   inside the function that uses it, so the reload after the merge cannot take
   pfm down. After the merge, run `uv sync --frozen --no-install-project` as root
   in `portf_backend_dev` and check that one PDF is read.
2. The merge migrates the live database to v51 (automatic copy first).
3. Rebuild the web container.
4. Load the bills through the page: electricity for 2025 and 2026 by PDF (2025
   is needed for the comparison with last year), then gas and water for 2026.
5. Docs: `docs/features/utilities.md` with its gotchas, the row in `CLAUDE.md`,
   the schema note, `PROJECT_STATUS.md`, and the MCP README.

## Done when

- Every 2026 bill is in, and each is linked or has an explained status.
- For each utility, the 2026 total equals the linked bank charges plus the bills
  shown as not charged.
- The page explains a real change between two bills in one sentence.

## Step 2 (separate spec)

A host job reads new bill emails and posts them: electricity from the attached
PDF, water from the email text (volume and amount). It uses the same checks, and
a bill that fails them becomes a task instead of being saved. Gas emails carry no
usage, so gas stays a manual download. It needs a decision on how the job
reaches the mailbox and which API key it uses.

## Decisions (2026-12-31)

1. **The supplier's name in the public repo:** accepted, as with the broker parsers.
2. **2025 electricity bills:** loaded too, so there is a year to compare with.

## Left to the builder

Chart details, wording, fixture values and helper placement.
