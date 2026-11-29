# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One household. The owner uses it to manage the household's portfolio and personal
finance: investments across several brokers and funds, bank accounts, spending,
budget, loans and mortgage, pension and taxes. Single user (one API key); no
other audiences are designed for.

## Product Purpose

Portfolio Manager (pfm) is a private finance and portfolio manager for a home.
It brings every account and asset into one honest picture: what we have, what
changed and why, what needs attention, what is coming, and how we are tracking
against goals and retirement. Success means the owner can trust every figure,
see quickly when something needs action, and decide from the app instead of
reconciling spreadsheets.

## Positioning

Built around the owner's real data and Spanish tax rules (IRPF savings base,
two-month rule), with every figure showing its source, method and date, and an
AI chat that answers from the same data.

## Operating Context

- Used on a desktop browser and on a phone (installed web app, share target for
  bank statements). Both matter; the phone is used for quick checks.
- Data arrives from broker and bank imports (CSV/XLSX/PDF, LLM-assisted parsing),
  a daily price update, account-valuation APIs and manual entries.
- Transactions are recorded only after a real confirmation (broker mail or the
  money arriving), never from intent or news.

## Capabilities and Constraints

- Dashboard, Action Items, Assets, Transactions, Brokers, Analytics (performance,
  risk, tax, stress tests, fees), Research, Decisions, Net Worth, Budget,
  Spending, Loans & Mortgage, Goals, Wealth Simulator, Reports, AI Chat,
  Import/Export, Diagnostics.
- Dashboard lead figure: Total value (positions plus cash), ideally configurable.
- Overspend is a warning: over-plan budget lines must stand out.
- "Needs attention" lists only what needs action soon; medium items as a count,
  routine housekeeping on Action Items.
- Metrics follow standards where one exists: time-weighted return per GIPS
  since inception, a broad market index as the benchmark (FTSE All-World, EUR).
  Helper views (for example "since most of the money arrived") are labelled as
  extras, never the headline.
- A figure with a failed part is shown as incomplete, never as a smaller
  plausible number.
- Self-hosted; public source repository, so no real personal or financial data
  in code, tests or docs.

## Brand Commitments

No visual redesign or own identity is wanted. The visual system in DESIGN.md
(calm Bootstrap shell, colour reserved for meaning) is binding. A bit of colour
is welcome as long as numbers and metrics stay clear.

## Evidence on Hand

The live household database is real but private: never copy its values into
the repository. Tests and docs use invented data ("Example Corp",
US0000000001-style ISINs).

## Product Principles

1. Trust over polish: every number names its method, source and date, and
   failures are visible.
2. Clarity of numbers first: one name per figure, consistent signs, dates and
   precision.
3. Show what needs action; keep the rest one step away.
4. Standards before custom rules.
5. Desktop and phone are both first-class.

## Accessibility & Inclusion

WCAG 2.2 AA as recorded in DESIGN.md: contrast floors in both themes, 24px
targets, keyboard access with a visible focus ring, reduced motion respected.
