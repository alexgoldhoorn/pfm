# pfm MCP server and the internet-facing gateway

> Moved out of `CLAUDE.md` to keep it short. CLAUDE.md points here.

The MCP server is a small Python package, `mcp/pfm_mcp/` (one module per area in
`pfm_mcp/tools/`, shared HTTP helpers in `client.py`, settings in `config.py`).
`mcp/server.py` is only a compatibility shim: it is symlinked from
`~/mcp/pfm/server.py` and imported live by `~/mcp/remote_gateway/server.py`, the
always-on, internet-facing `mcp-remote-gateway.service`
(host in `~/mcp/CLAUDE.md`), which re-exports most of its tools. A change here
affects that surface too — see `~/mcp/CLAUDE.md`, "Exception:
remote_gateway/server.py".

- The tools are read-only wrappers over the HTTP API. Every test lives in
  `mcp/tests/` and runs without pfm's own dependencies:
  `cd mcp && python3 -m pytest -q` (patch `pfm_mcp.client._get`; a conftest
  blocks the real network). A new tool uses `@tool` from `pfm_mcp`, goes in the
  matching `tools/` module and in the README's tool table
  (`tests/test_readme.py` fails if the table and the registered tools differ;
  `tests/test_package.py` pins the tool count).
- Configuration, first hit wins: `PFM_URL` / `PFM_API_KEY`, then the dotenv file
  named by `PFM_ENV_FILE`, then the legacy `~/repos/pfm/.env.local`, then
  `http://127.0.0.1:8000` with an empty key (warning on stderr, never stdout).
  The package must not import `portf_manager`/`portf_server`.
- When an API response changes shape, update the matching tool. Tools read fields
  with `.get(..., 0)`, so a renamed field silently becomes zero, and a test that
  pins the old field names stays green.
- `budget_summary` mirrors `months_without_activity`: no verdicts for a month with
  nothing imported, and it flags a month still in progress.
- `wash_sale_check` applies art. 33.5 LIRPF: a 2-month window, or 1 year for
  unlisted fund units, matched against FIFO lots from `/analytics/tax-report` for
  this year and last. "Bought recently" lists only positions still held.
  ⚠️ **Don't trust `asset_type` to spot a fund** — no live asset is typed
  `mutual_fund` (heuristic imports store index funds as `stock`; Indexa's funds
  are `etf` on exchange `"Funds"`). The server-side rule (`services/wash_sale.py`) counts an asset as a
  fund if it is typed `mutual_fund`, OR its exchange is `"Funds"`, OR it isn't
  `etf` and its name contains fund/idx/fondo/fonds — erring towards the year.
  Crypto, cash and the synthetic `MINTOS` asset are excluded.
- `spending_transactions` returns raw bank descriptions (tax ids, account
  numbers, other people's names) and is on the gateway since 2026-10-08, so
  keep it read-only and don't widen what each row prints without asking.
- A new tool must be registered in three places or it stays local-only: the
  gateway (`~/mcp/remote_gateway/server.py`, including `TOOL_SPECIALIST`), the
  finance agent's tools line (`~/.claude/agents/finance.md`), and the persona
  (`~/agents/finance/persona.md`).
- `performance` lists the API's `standard_windows` (since inception, YTD,
  1 and 3 years; time-weighted vs the benchmark, per year where annualised,
  "n/a" with the reason otherwise) after the benchmark line (UX round 9).
- `performance` starts with `Excludes: <names> (left out of performance; …)`
  and a `Left-out part:` line (gain since its first holding, IRR, value) when
  the API returns `excluded_portfolios` / `excluded_summary` (2026-11-30);
  `list_portfolios` tags such a portfolio `[left out of performance returns]`.
- `foreign_assets_check(year)` (2026-12-04) reads `/analytics/foreign-assets`: per block the value, the Q4 average, the verdict (a block with `declared` reads FILED) and one line per holding or account with its custodian and country. `list_portfolios` adds `[held in XX]` or `[custody country not set]` when the API returns `custody_country`. Not on the gateway until it is registered in the three places above.
- `performance`, `networth` and `portfolio_holdings` end with `  Note: <fx_note>`
  when the response has `fx_stale` (a live FX rate could not be refreshed and the
  last good one was used; `client._fx_note_line`). Nothing else changed shape.
- `performance` (2026-12-18) prints a second line under a standard window whose row has `mwr_pct` ("on your money (money-weighted, counts when you added it): +8.17%").
- `portfolio_holdings` (2026-12-18) calls `/portfolios/holdings?gain_split=true` and prints a second line under a holding whose API row has a non-zero `pnl_fx_eur` ("in EUR +272: price +179, exchange rate +101, costs -8") and an "AGAINST EUR PAID" line from `summary.pnl_eur`. New fields only; nothing was renamed.
- `issuer_exposure(min_pct)` (2026-12-18) reads `/analytics/issuer-exposure`: one line per company (total, direct, funds, up to three fund names), then old lists and funds not looked through. `position_caps` prints a second line per stock when the API returns `lookthrough_pct` ("counting funds: 7.2% (2.3 pts through funds): at or over the 7% line, no new buys"). Not on the gateway until registered in the three places above.
- `pdt_reconcile()` (2026-12-18) reads `/analytics/dq/pdt-reconcile`: only flagged rows are listed (units, value, old price on either side), then positions one side lacks and PDT cash below zero. The call makes pfm read PDT's API, so it takes seconds and fails with the API's 400/502 text when the token is missing or PDT is down. Not on the gateway until it is registered in the three places above.
- `utilities(months)` (2026-12-31) reads `/utilities/summary`: per utility the 12-month totals, the reason the latest bill changed, the months, gaps and bills without a bank charge. No invoice numbers. Not on the gateway until it is registered in the three places above.
