---
name: Portfolio Manager
description: Personal portfolio and household-finance web client. A neutral Bootstrap 5.3 shell where colour is reserved for meaning.
colors:
  primary: "#0d6efd"
  link: "#0b5ed7"
  link-dark: "#6ea8fe"
  link-hover-dark: "#9ec5fe"
  shell: "#f8f9fa"
  surface: "#ffffff"
  surface-dark: "#212529"
  page-dark: "#1a1d20"
  sidebar-dark: "#16191d"
  ink: "#212529"
  ink-dark: "#e9ecef"
  muted-dark: "rgba(173, 181, 189, 0.9)"
  control-text: "#5c636a"
  control-text-dark: "#adb5bd"
  pfm-pos: "#146c43"
  pfm-neg: "#b02a37"
  pfm-warn: "#b45309"
  pfm-pos-dark: "#75b798"
  pfm-neg-dark: "#ea868f"
  pfm-warn-dark: "#fbbf24"
  viz-1: "#2a78d6"
  viz-2: "#eb6834"
  viz-3: "#1baf7a"
  viz-4: "#eda100"
  viz-5: "#e87ba4"
  viz-6: "#008300"
  viz-7: "#4a3aa7"
  viz-8: "#e34948"
  viz-neutral: "#8a94a3"
  viz-other: "#b8bec7"
  viz-cost: "#8a94a3"
  viz-good: "#146c43"
  viz-bad: "#b02a37"
  viz-ok: "#b45309"
  viz-1-dark: "#3987e5"
  viz-2-dark: "#d95926"
  viz-3-dark: "#199e70"
  viz-4-dark: "#c98500"
  viz-5-dark: "#d55181"
  viz-6-dark: "#008300"
  viz-7-dark: "#9085e9"
  viz-8-dark: "#e66767"
  viz-neutral-dark: "#7d8793"
  viz-other-dark: "#5b636e"
  viz-cost-dark: "#9aa4b1"
  viz-good-dark: "#75b798"
  viz-bad-dark: "#ea868f"
  viz-ok-dark: "#fbbf24"
  success: "#198754"
  info: "#0dcaf0"
  warning: "#ffc107"
  danger: "#dc3545"
typography:
  display:
    fontFamily: "Inter Variable, Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "clamp(1.55rem, 1.3rem + 0.75vw, 2.6rem)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  figure:
    fontFamily: "Inter Variable, Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "clamp(1.3rem, 1.05rem + 0.55vw, 2.1rem)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Inter Variable, Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.2
  body:
    fontFamily: "Inter Variable, Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "1rem"
    fontFeature: '"cv11", "ss01"'
  small:
    fontFamily: "Inter Variable, Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "0.875rem"
  caption:
    fontFamily: "Inter Variable, Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "0.75rem"
  micro:
    fontFamily: "Inter Variable, Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "0.6875rem"
rounded:
  xs: "2px"
  sm: "0.25rem"
  md: "0.375rem"
  lg: "0.5rem"
  xl: "0.75rem"
  pill: "999px"
spacing:
  page: "1.5rem"
  page-phone: "1rem"
  grid-gap: "1.5rem"
components:
  kpi-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.figure}"
  kpi-card-lead:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.display}"
  kpi-card-pos:
    textColor: "{colors.pfm-pos}"
  kpi-card-neg:
    textColor: "{colors.pfm-neg}"
  metric-tile:
    typography: "{typography.title}"
    rounded: "{rounded.lg}"
    padding: "0.65rem 0.8rem"
  attention-strip:
    rounded: "{rounded.lg}"
    padding: "0.45rem 0.75rem"
  sidebar-link:
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "0.5rem 0.75rem"
  sidebar:
    width: "220px"
  chart-tooltip:
    typography: "{typography.caption}"
    rounded: "6px"
    padding: "8px 10px"
  skip-link:
    rounded: "{rounded.md}"
    padding: "0.5rem 0.75rem"
  budget-bar:
    height: "6px"
    rounded: "3px"
  weight-bar:
    width: "48px"
    height: "5px"
    backgroundColor: "{colors.viz-1}"
---

# Design System: Portfolio Manager

> Generated on 2026-11-29 by the Impeccable `document` command in scan mode, from
> the shipped web client (`web_client/css/styles.css`, `web_client/index.html`,
> `web_client/js/pfm_core.js`) and `docs/features/web-client.md`. It describes
> the system as it is, not as it should be. Product context lives in `PRODUCT.md`,
> confirmed by the owner on 2026-11-29. Lines marked **(inferred)** below were
> derived from the repository before that and may be superseded by it. Mode: **Operate** (an app
> the visitor uses to complete tasks).
>
> The project defines custom properties only for colour (`--viz-*`,
> `--pfm-pos`, `--pfm-neg`, `--pfm-warn`, `--pfm-focus`, the chat panel's
> `--chat-*`) and for a few
> per-instance knobs (`--pfm-chart-ar`, `--pfm-chart-min`, `--pfm-chart-max`,
> `--pfm-m-cols`). There are **no radius, spacing, shadow, type-scale or motion
> tokens**: the `rounded`, `spacing` and `typography` keys in the frontmatter
> name literal values that recur in `styles.css`, they are not variables you can
> reference in code. Everything not listed here is stock Bootstrap 5.3.0.

## Overview

**Creative North Star: "The Quiet Ledger"** (inferred)

A single-owner tool for tracking investments across brokers, bank spending,
budgets, loans and net worth. The interface is a calm working surface: a
neutral sidebar, neutral cards and neutral KPI tiles, with dense tables and
charts doing the work. Colour appears only where it says something: a gain or a
loss, a rating, a status, a chart series. A page with nothing wrong on it is
almost entirely grey, body text and one blue for links and the main action.

Density is high and intentional: small buttons, small tables and compact cards
are the default, because most pages are scanned for a figure, not read. The
same page has to work on a phone at 390px (tables turn into card rows) and on a
2560px monitor (the Dashboard becomes a two-column grid, charts keep their
shape, prose stops at 80 characters). Light and dark themes are both first
class and are switched with `data-bs-theme` on `<html>`, never with a media
query.

The current look is the result of two design-critique rounds (2026-11-28 and
2026-11-29) that removed decoration: coloured KPI cards, coloured side borders,
a blue sidebar, hover lifts on cards and Chart.js entrance animation are all
gone and should not come back.

**Key Characteristics:**
- Neutral by default; colour only for meaning, and never as the only carrier of it.
- Numbers first: tabular figures everywhere values are compared, one money formatter.
- Flat surfaces separated by hairline borders and one faint card shadow.
- Dense controls, with a 24px floor on every tap target.
- One layout from 390px to 2560px, with explicit rules at each end.
- Light and dark as equals, each with its own validated colour steps.

### What is still generic Bootstrap

Stated plainly, so nobody mistakes it for a decision:

- **Buttons, form controls, modals, tabs, dropdowns, alerts, badges, toasts,
  progress bars, spinners and the card frame** are stock Bootstrap 5.3.0
  components with at most a contrast or target-size fix on top. Their radii,
  paddings and base font size are Bootstrap's defaults and are not set by this
  project.
- **The primary colour is Bootstrap's default blue**, and the status colours
  are Bootstrap's success, info, warning and danger.
- **Icons are Bootstrap Icons** (`bi-*`), unmodified.
- **Inter is the only typographic choice** the project made; there is no
  display face, no serif, no mono for figures.
- There is **no logo or brand mark**: the sidebar brand is a Bootstrap icon and
  the product name in bold.
- What is the project's own: the data-viz palette, the signed-figure pair, the
  KPI tile, the rated metric tile, chips and tags, the attention strip, the
  phone card rows, the chart wrapper and legend, the dashboard blocks, fold and
  wide grid, and the focus and target rules.
- The installed app's theme colour is the neutral top bar (`#ffffff` light,
  `#16191d` dark through `meta theme-color`, which `applyTheme()` keeps in step
  with the app's theme setting; `#212529` in the manifest), not Bootstrap
  blue.

### Open questions for a distinct identity

Not decisions. A future identity pass would have to answer these:

1. Does the product keep Bootstrap's blue as its one accent, or get a colour of
   its own? Today the primary family (primary, link blue) is for action and
   the data-viz slot 1 blue is for data; see The Two Blues Rule.
2. Does the product want a mark, a wordmark or a favicon that is more than the
   default?
3. Should radius, spacing, elevation and the type scale become tokens, or stay
   Bootstrap defaults plus literals?
4. Is Inter the long-term face, and should figures get a dedicated treatment
   beyond tabular numerals?
5. Should the Bootstrap components that carry the most weight here (small
   outline button, card header, modal header, tabs) be restyled, or is stock
   Bootstrap the intended, quiet answer for an Operate surface?
6. The North Star name and the mood words above are inferred. What does the
   owner call this?

## Colors

A grey working surface with one blue for action, a darkened green and red for
signed money, and a separate, colour-blind-checked palette for charts.

### Primary

- **Bootstrap Blue** (`#0d6efd`, `primary`): filled primary buttons, the
  tint behind the current sidebar page and the loaded Wealth Simulator
  scenario, the border of the lead KPI tile, page-title icons, the user's chat
  bubble. It is Bootstrap's default, not a brand colour.
- **Link Blue** (`#0b5ed7`, `link`): link text, outline-primary button text
  and the keyboard focus ring (`--pfm-focus`) in the light theme. One step
  darker than the primary because the primary is below 4.5:1 on the shell and
  on card headers.
- **Link Blue, dark theme** (`#6ea8fe`, `link-dark`; hover `#9ec5fe`): links,
  `.text-primary`, outline-primary text and the focus ring on dark surfaces
  (the primary is 3.4:1 there).

### Secondary

- **Gain Green** (`#146c43` light, `#75b798` dark; `--pfm-pos`),
  **Loss Red** (`#b02a37` light, `#ea868f` dark; `--pfm-neg`) and **Caution
  Amber** (`#b45309` light, `#fbbf24` dark; `--pfm-warn`): the one semantic
  set for good, bad and caution. Used for the value in a KPI tile whose tone is
  positive or negative, gain/loss text (`.text-success` / `.text-danger` are
  remapped to this pair in the light theme), money coming in on Spending, the
  over-plan segment of a budget bar, rating words in metric tiles, the stats in
  result dialogs, and chart marks that mean good or bad (`--viz-good`,
  `--viz-bad` and `--viz-ok` are aliases of these three). Text is at least
  4.8:1 on the light shell and 6.1:1 on the dark surface.
- **Tinted chips** take the same hues from Bootstrap's subtle background,
  border and text-emphasis triplets (`success`, `danger`, `warning`), because
  a chip is a tinted surface, not text on the page.

### Tertiary

The data-viz palette. Slot order is fixed and each theme has its own steps,
validated for colour-vision-deficiency separation on its surface.

| Slot | Light | Dark | Fixed meaning |
|---|---|---|---|
| `--viz-1` | `#2a78d6` | `#3987e5` | ETF; the default single series; weight bars; "fixed" spending tier |
| `--viz-2` | `#eb6834` | `#d95926` | Stock |
| `--viz-3` | `#1baf7a` | `#199e70` | Mutual fund; "flexible" spending tier |
| `--viz-4` | `#eda100` | `#c98500` | Bond; "optional" spending tier |
| `--viz-5` | `#e87ba4` | `#d55181` | Commodity |
| `--viz-6` | `#008300` | `#008300` | Index fund (3.1:1 on the dark card, 4.9:1 on white: passes 3:1 for a graphic in both, so one value serves) |
| `--viz-7` | `#4a3aa7` | `#9085e9` | Crypto |
| `--viz-8` | `#e34948` | `#e66767` | P2P |
| `--viz-neutral` | `#8a94a3` | `#7d8793` | A neutral *fill*: cash; totals; the within-plan part of a budget bar; "unclassified" |
| `--viz-other` | `#b8bec7` | `#5b636e` | The folded "Other" slice; any unknown type |
| `--viz-cost` | `#8a94a3` | `#9aa4b1` | A neutral *reference line*: cost basis / invested, loans on the balance chart (dashed, 1.5px) |
| `--viz-principal` | = `--viz-1` | = `--viz-1` | Loan pair: principal paid (the loan's own series, like its balance line) |
| `--viz-interest` | = `--viz-neutral` | = `--viz-neutral` | Loan pair: interest paid (a cost that buys nothing; never the Stock orange) |
| `--viz-good` | = `--pfm-pos` | = `--pfm-pos` | Buy markers, an up step in a waterfall, a paid-off marker |
| `--viz-bad` | = `--pfm-neg` | = `--pfm-neg` | Sell markers, a down step, the over-plan bar, liabilities |
| `--viz-ok` | = `--pfm-warn` | = `--pfm-warn` | Caution marks |

`--viz-neutral` and `--viz-cost` share a value in the light theme but are not
the same token: a large grey fill and a thin dashed line need different steps
on the dark surface (the fill is darker so it does not glare, the line is
lighter so it stays above 3:1). Keep using the one that matches the mark.

Chart axes, gridlines and labels have no colour of their own: they are
`currentColor` at 0.12 (grid), 0.3 (axis) and 0.65 (label) opacity, so they
follow the theme.

### Neutral

- **Shell** (`#f8f9fa`, `shell`): the page background in the light theme. In
  the dark theme the page is one step below the cards (`#1a1d20`,
  `page-dark`, `--pfm-page-bg`, UX round 9), as the light shell sits under
  white cards: card edges no longer rest on header tints alone. Every
  surface that uses Bootstrap's body background (cards, tables, inputs,
  tooltips) keeps `#212529`, so no text token changed on them; on the page
  every token gains contrast (body 13.0:1, muted 6.9:1, links 7.0:1, pos
  7.2:1, neg 6.7:1, warn 10.1:1; on cards 11.8 / 6.3 / 6.4 / 6.6 / 6.1 / 9.2).
- **Surface** (`#ffffff` light, `#212529` dark): cards, KPI tiles, the sidebar
  in the light theme, the chart tooltip, the skip link. Always referenced as
  Bootstrap's body background, never as a literal.
- **Dark Sidebar** (`#16191d`, `sidebar-dark`): the sidebar and the mobile top
  bar in the dark theme, just below the page.
- **Ink** (`#212529` light, `#e9ecef` dark): table headers and form labels
  (`--dark-color`); body text is Bootstrap's body colour.
- **Muted text**: Bootstrap's secondary colour. The dark theme overrides it to
  `rgba(173, 181, 189, 0.9)` (`muted-dark`) because the stock alpha fails
  4.5:1 on cards and tinted rows. Used for KPI labels and sublines, legends'
  percentages, section labels, helper text.
- **Control text** (`#5c636a` light, `#adb5bd` dark): outline-secondary button
  text, the most common button in the app.
- **Hairlines and fills**: Bootstrap's border colour for dividers and tile
  borders, its tertiary background for hover rows, the attention strip and stat
  chips, its secondary background for neutral chips and empty bar tracks.
- **Bootstrap status colours** (`#198754` success, `#0dcaf0` info, `#ffc107`
  warning, `#dc3545` danger): dialog icons, alerts and the stock badges that
  are left (see Chips and tags). Status *text* in chips and toast headers uses
  Bootstrap's subtle background, border and text-emphasis triplets instead of
  these raw values.

### Named Rules

**The Neutral By Default Rule.** A card, tile, row or nav item has no colour of
its own. Colour is added for one of four reasons only: a signed figure, a
rating or status, a chart series, or the single primary action. If you cannot
name which of the four applies, the element stays neutral.

**The Never Colour Alone Rule.** Every coloured state also carries a word, a
sign or an icon: a rating tile carries its rating word, a pace tag names the pace, a loss has
a minus. The dot before a rating word is decoration; the word is the verdict.

**The Colour Follows The Entity Rule.** An asset type keeps its chart colour
everywhere (ETF is always slot 1, cash is always the neutral grey), whatever
its rank or share this month. This holds outside asset charts too: cash in the
retirement and net-worth history charts is `vizTypeColor('cash')` /
`--viz-neutral`, and a pair that is not an asset type (loan principal and
interest) gets its own documented tokens, never borrowed asset slots. Never assign series colours by sort order. A
donut folds its tail into "Other" instead of generating a ninth colour.

**The 4.5 To 1 Rule.** Text and control labels are at least 4.5:1 in both
themes; a control outline may be 3:1. In the dark theme coloured text uses
Bootstrap's text-emphasis tints, never the brand colour on the dark surface. A
new coloured text class needs a dark-theme value before it ships. White text
on the info cyan is not allowed: `.badge.bg-info` gets black text.

**The Two Blues Rule.** The primary family (`--bs-primary`, the theme's link
colour, `--pfm-focus`) means "you can act here": buttons, links, the focus
ring, the current page. `--viz-1` means "this is data": the default series,
weight bars, the ETF slice. Never draw a chart mark in the primary, and never
use `--viz-1` for a control, a focus ring or a selection state.

**The One Minus Rule.** A negative amount uses the true minus "−" (U+2212)
in front of the currency, everywhere: "−€1,234", "−€35k", "−€1.0M" on an
axis, never "-€", "€-1.0M" or "€ −5". `Fmt.money` applies it (through
`pfmTrueMinus`), the compact figures use `fmtEurShortSigned`, and a sign
written by hand is `'−'` or `'+'`, never a hyphen. Percentages, points and
ratios take the same minus: `Fmt.pct(v, digits, {plus, suffix})` ("−4.5%",
"+1.2%", "−7.79 pts") and `Fmt.signed(v, digits)` ("−0.76" for a Sharpe
ratio); never `toFixed()` plus a hand-built sign.

**The One Date Rule.** A day is `Fmt.date()` (it follows the date-format
setting) in prose, tiles, tables and chart labels alike; never
`toLocaleDateString` ("Nov 29, 2026") next to an ISO date. A month is
`Fmt.month()`: "Oct 2026" in prose, selects and table cells, "Oct ’26"
(`{short: true}`) on a tight axis, "October 2026" (`{long: true}`) in a
sentence such as a toast. Never "Oct 26", which reads as a day.

**The Cents Rule.** Whole euros for KPI tiles, card headers and summaries
(a gain per position, a dividend total, fees, what a goal needs a month).
Cents only in rows of money that moved or is taxed: transaction and booking
rows, Spending rows, the Tax tab, and a contract figure such as a loan's
monthly payment. A header figure and the rows under it use the same
precision ("What drove the return": whole euros in both).

**One sign for what is owed.** Liabilities are shown negative wherever they
appear as amounts: the Net Worth KPI tile, the Liabilities group of the
balance sheet and its lines, and "Total liabilities". The label still says
what it is ("Liabilities", "What you owe"); the minus says it is subtracted.
The API keeps sending them as positive amounts owed.

**The Red Is For Problems Rule.** On Budget and Spending, red means past plan
or a real problem, amber means a pace heading past its limit, and green is used
only where it adds information (income, money in). An ordinary expense keeps
the body colour. An over-plan or at-risk signal keeps its red or amber: the
colour left on a row means "watch this". A spending tier (Fixed, Flexible,
Optional) is therefore a neutral text tag in tables (`tierBadgeHtml`); its
chart colours stay in the tier legend and the tiers chart. The Income tile
takes the gain tone only once a positive amount arrived (`spIncomeTone`).

### Known inconsistencies

Recorded here because the code has them; none is a rule.

- Stock saturated badges remain only in the Analytics Tax and Risk tabs and
  the Wealth Simulator (see Chips and tags, "left to convert").
- The chat panel keeps its own `--chat-*` surface greys instead of
  Bootstrap's tertiary and secondary backgrounds.
- The Net Worth history "Components" chart draws Property in the Bond slot
  (`--viz-4`); property has no token of its own yet.
- The saved-reports list (Research) still marks the open report with
  Bootstrap's `list-group-item.active`; convert it to `.pfm-row-selected`.

## Typography

**Display Font:** none; the same family is used at every size.
**Body Font:** Inter Variable (with Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif)
**Label/Mono Font:** none distinct; Bootstrap's `.font-monospace` appears in a few places for codes.

**Character:** One humanist sans, set small and dense, with the alternate
single-storey `a` and open digits switched on (`font-feature-settings: "cv11",
"ss01"`). The personality comes from the numerals, not from a display face.

### Hierarchy

Seven roles, each one CSS custom property (`--pfm-fs-*`, defined once at the
end of `styles.css`, UX round 9). Every font size in `styles.css` and the
Bootstrap size utilities the app uses resolve to one of them; a new size is a
new role here first, never a literal. Icon glyph sizes (empty-state icons,
sort arrows in `em`) are not text and stay literal; so do the form error
line (`.fc-input-error`, owned by the forms work) and the close icon of an
attention group.

| Role | Token | Size | Used for |
|---|---|---|---|
| Display | `--pfm-fs-display` | `clamp(1.55rem, 1.3rem + 0.75vw, 2.6rem)`, 700, lh 1.15, -0.01em | the one lead figure: the lead KPI tile, the Performance card's lead (`.display-6`) |
| Figure | `--pfm-fs-figure` | `clamp(1.3rem, 1.05rem + 0.55vw, 2.1rem)`, 700, lh 1.15, no wrapping | every other KPI value; a comparison lead (`.fs-3`, `.fs-4`) |
| Title | `--pfm-fs-title` | 1.25rem, 700 for values | page titles (`h1.h4`), modal titles (`h5`), metric-tile values, result-dialog stats, compact KPI values, `.fs-5`, a chat answer's `h1` |
| Body | `--pfm-fs-body` | 1rem (Bootstrap's) | tables, forms, prose, card headers, `h6` / `.h6` headings, chat `h2`-`h6` |
| Small | `--pfm-fs-small` | 0.875rem | `.small` / `<small>` (absolute: inside text that is already small it inherits instead of compounding to 11-12px), legends, the attention strip, sidebar links, sub-tabs |
| Caption | `--pfm-fs-caption` | 0.75rem | KPI labels (uppercase, 0.04em) and sublines, metric labels and rating words, section labels (600, uppercase, 0.08em), tags and badges, chart tooltips, card-row labels |
| Micro | `--pfm-fs-micro` | 0.6875rem (11px) | chart axes (Chart.js / SVG at 11px), keyboard keys, correlation-heatmap cells, chat meta. The floor: no text under 11px |

Page titles are the page's one `h1`, styled `.h4`, with a leading icon and a
muted one-line description under it; card headers are Bootstrap card headers
in semibold and are not headings. Headings inside a page start at `h2` and
take their size from `.h5` / `.h6`, so no level is skipped. Prose, muted
notes and form help text inside a page stop at `80ch`.

Measured with the live data (distinct computed sizes of visible text, before
→ after UX round 9): Dashboard 15 → 7 at 1440 and 10 → 6 at 390; Analytics
11 → 7 and 8 → 7; Net Worth 12 → 7 and 9 → 7; 7 to 8 on each at 2560. The
smallest text on any of them is 11px (axes, keys).

Inside a chat answer or a saved report, headings are capped close to body
size: title for `h1`, body (bold) below it.

### Named Rules

**The Tabular Figures Rule.** Tables, legends, chart tooltips, KPI values and
sublines, the attention strip, metric tiles and result stats all use
`font-variant-numeric: tabular-nums`. Any new place where figures are compared
gets the `.font-tabular` class.

**The One Lead Number Rule.** A row of KPI tiles has at most one lead tile.
The larger size is a reading order, not an emphasis style to reuse.

**The Uppercase Is For Labels Rule.** Uppercase with tracking is used for tiny
labels above a value or a group. Never for values, buttons, tags or enum
names.

## Layout

**Shell.** A fixed 220px sidebar on the left and a content column with 1.5rem
padding. Below 992px the sidebar is replaced by a sticky top bar with a
hamburger that opens the same navigation as an offcanvas drawer, and the
content padding drops to 1rem. The sidebar groups pages under collapsible
uppercase headings.

**Page.** Each page starts with a header row: title and description on the
left, actions on the right. The row wraps instead of pushing the page wider,
and under 576px the title block takes its own line. Content is Bootstrap rows
and cards; gutters are Bootstrap's `g-2`, `g-3` and `g-4`.

**Dashboard.** A row of five KPI tiles (two per row on a phone, three from
`md`, five from `xl`), the line that adds them up to net worth, then movable
blocks. Each block is a wrapper the owner can reorder or hide in Customize
mode, where every block collapses to a bar with a grip, arrows and an eye.
Blocks past the first 5 (4 on a phone, 8 on the wide grid) sit behind a
"Show N more sections" fold. The saved order is never reflowed.

**Breakpoints in use.**

| Width | What changes |
|---|---|
| under 576px | Phone. Card-row tables, title on its own line, chat fills the screen, donut 150px, legend full width, result stats two per row |
| under 768px | Tab bars scroll sideways on one line instead of wrapping; the chat thread list becomes a drawer |
| under 992px | Sidebar becomes top bar plus offcanvas; content padding 1rem |
| 1800px and up | Dashboard two-column grid (column gap 1.5rem, the halves of a row stretch to one height, a tall half can span two rows); every KPI row packs left (The KPI Row Rule); donut legends stop at 28rem; list-page tables size to content with a `64rem` floor, and a card around such a table is as wide as the table (`.pfm-fit-card`: Net Worth › Manage, Assets, Loans rate history and bank payments, Historical replay) so its header actions sit at the table's edge; inputs take widths by content; Action Items in columns of at least 40rem (two at 1920, three at 2560); Goals in columns of at least 28rem; Net Worth › Manage flows its cards into 40rem columns (two at 1920, three at 2560); some Analytics, Loans and Net Worth panels sit side by side; Historical replay shows a "By asset type" panel beside its table; the Wealth Simulator's inputs run in two columns |

Between 992px and 1800px the layout is a single column of full-width cards.

### Named Rules

**The Five Answers Rule.** The Dashboard's first screen answers five
questions, in this order: how much do I have (the KPI row and the bridge),
what needs me (the attention strip, then This week), what changed (Net
worth), what is coming (Coming up) and how am I tracking (Your progress).
Everything else is one tap away under the fold, and the page ends on
something that closes a loop (Month close), never on a raw table. A block
that repeats another (the old Cash-flow outlook and Upcoming listed the same
bills) is merged, keeping one block id and retiring the other.

**The 390 Rule.** Every new page is checked at 390px for horizontal overflow.
A wide table becomes card rows; it does not scroll sideways. Unbreakable bank
text in a cell gets `text-break`.

**The Show More, Don't Stretch Rule.** On a wide screen the page shows more
side by side; it never just makes one thing wider. Prose stops at 80
characters, tables size to their content, and a half-width Dashboard block left
alone on its row is widened so the grid has no holes.

**The Two Stress Tests.** Both live in one place, Analytics › Risk ›
Stress tests (UX round 9): "Instant shock" first answers "what if a preset
drop by asset type hit today, and what does it do to my retirement?" (funds
looked through), then "Historical replay" answers "what did a past crash do
to each holding I have now?". Both stay because they answer different
questions; each card's title names its method and its first line points to
the other on the same tab.

**The Charts Keep Their Shape Rule.** A chart is never given a fixed pixel
height. A Chart.js canvas sits in the chart wrapper (width divided by an aspect
ratio of 3 by default, never shorter than 200px or the per-chart minimum, never
taller than 420px). A hand-drawn SVG chart asks `chartHeightFor()` for its
height (defaults: ratio 3, between 180 and 420) and draws at its measured
width.

## Elevation & Depth

Flat, with hairlines. Depth is used only for things that float above the page.

### Shadow Vocabulary

- **Card rest** (`box-shadow: 0 0.125rem 0.25rem rgba(0, 0, 0, 0.075)`, no
  border): every ordinary card. Barely visible; it separates the white card
  from the grey shell.
- **None** (`box-shadow: none`, 1px translucent border): KPI tiles, metric
  tiles, the attention strip, chips. The project's own components are
  outlined, not lifted.
- **Bubble** (`box-shadow: 0 1px 1px rgba(0, 0, 0, 0.04)`): chat bubbles.
- **Floating** (`box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18)`): the chart
  tooltip.
- **Toast** (`box-shadow: 0 0.5rem 1rem rgba(0, 0, 0, 0.15)`, no border):
  notifications.

Stacking, lowest to highest: sticky top bar (1020), sidebar (1030), the shared
dialog (1065, so it can open over another modal), chart tooltip (2000), toast
stack and skip link (2100), full-page spinner overlay (9999).

### Named Rules

**The No Lift Rule.** Cards are containers, not buttons: no hover shadow, no
hover movement. Only something that actually floats (tooltip, toast, modal)
casts a real shadow.

**The Motion Is Feedback Rule.** Motion is limited to short state transitions
(0.12s to 0.15s on hover fills, chevrons and donut dimming) and a 0.3s fade-in
when a page is shown, plus one timed motion: the Undo toast's countdown bar,
which empties linearly over the 8 seconds it waits. Chart.js animation is
switched off globally. Under `prefers-reduced-motion` the transitions, the
page fade-in, the chat typing bounce, the button hover rise, the command
palette entrance and smooth scrolling all stop, and the countdown bar is
replaced by the seconds as text; script scrolls ask `pfmScrollBehavior()`.

## Shapes

Soft rectangles at small radii, pills only for chips. Nothing is sharp, nothing
is very round.

- **2px**: colour swatches in legends and tooltips.
- **3px**: thin bars (budget bar, weight bar).
- **0.25rem / 4px**: legend rows, small inline controls, code in chat.
- **0.375rem / 6px**: sidebar links, the skip link, the chart tooltip.
- **0.5rem**: the project's own containers: metric tiles, result stats, the
  attention strip, Dashboard blocks in Customize mode.
- **0.75rem**: the chat panel and its composer. Chat bubbles are 1.1rem with
  one 0.3rem corner on the speaker's side.
- **999px**: chat suggestion chips, the tool-use summary, the round send
  button. Avatars and tier dots are circles (50%).
- **Cards, buttons, inputs, modals, badges**: Bootstrap's default radii.

Borders are 1px in Bootstrap's border colour. A dashed border means
provisional: a low-confidence metric tile, a Dashboard block in Customize mode,
the rows of a facts list.

### Named Rules

**The No Side Stripe Rule.** No coloured `border-left` accent on a card, tile,
alert or list row. State is shown with a word, a tag or a swatch dot.

A selected row (the scenario loaded in the Wealth Simulator, the open chat
thread) is marked the way the current sidebar page is: the primary subtle tint,
body-colour text in weight 600, plus a word or `aria-current`. Bootstrap's
saturated `list-group-item.active` is not used: its muted line fell to 2.65:1
(light) and 1.99:1 (dark). The class is `.pfm-row-selected`.

## Components

### Buttons

Stock Bootstrap, used in a narrow way.

- **Default:** small outline-secondary (`btn-sm btn-outline-secondary`). This
  is by far the most common button: toolbars, row actions, Cancel.
- **Primary:** one filled primary button for the main action of a form or
  dialog (Save, Import, Confirm, Create account). A destructive confirm is
  filled danger and the dialog focuses Cancel instead. Filled `btn-success`
  is not used: a save is the main action, not a gain.
- **Outline-primary / outline-danger / outline-success:** secondary actions
  with a meaning; their text colours are adjusted for contrast in both themes.
  `btn-outline-info` is not used (AI suggestions, the ticker finder are
  outline-secondary), and an acknowledgement ("Mark checked") is
  outline-secondary: looking at something is not a good outcome.
- **Row menu:** a table row with several actions (Assets: research and the
  outside links) gets one small outline-secondary "⋯" button named "Research
  and links for <asset>", opening a dropdown positioned `fixed` so the table's
  scroll container does not clip it (`assetRowMenuHtml`).
- **Labels:** a toolbar button carries a visible word next to its icon
  ("Refresh", "Find tickers"); icon-only is for row buttons and tight headers.
- **Link buttons:** borderless icon buttons inside table rows, padded to a
  24px by 24px hit area.
- **Sizes:** small is the norm, the large size is not used.
- **Hover / Focus:** outline-primary and outline-secondary buttons rise 1px on
  hover (not under reduced motion). Focus is the shared ring (see
  Accessibility).

### KPI tile (signature)

The headline number of a page. A neutral card: body background, 1px translucent
border, no shadow.

- **Anatomy:** uppercase muted label, the value, an optional muted subline, an
  optional muted icon.
- **Tone:** JavaScript sets `data-tone="pos"` or `data-tone="neg"` on the card
  and only the value changes colour (Gain Green / Loss Red). No tone attribute
  means a plain figure in body colour.
- **Lead:** the first tile on the Dashboard is the lead tile: larger value and
  a subtle primary-tinted border.
- **Everywhere:** every page's summary row uses this tile: Dashboard, Assets,
  Budget, Loans, Spending, and (as `.pfm-kpi-compact`, value at title size) the
  tiles inside a card on Tax, Stress and the Wealth Simulator. Labels are
  always the uppercase `.kpi-label`, short; a period or qualifier goes in the
  subline ("last 30 days", "6 months", "in 2026", "mean at year 30"),
  never in brackets and never a year in the label. A definition goes in the
  label's tooltip (`tabindex="0"`, hover focus click).
- **The KPI Row Rule:** every row of KPI tiles carries `.pfm-kpi-row`. Below
  1800px the Bootstrap columns decide. From 1800px the tiles pack left at
  most 21rem wide: a `row-cols-*` row keeps its count per line (a 4 + 3 or
  3 + 3 row wraps the same way; the row is capped at n tiles of 21rem plus
  gutters), and a one-line row (explicit `col-*` columns, or a row with a
  lead tile: Dashboard, Net Worth) shares its line, the lead 1.4x and at
  most 28rem. No KPI row
  stretches a tile to 500-750px. A new row of tiles gets the class.
- **Definitions are reachable by keyboard:** every element that carries a
  definition tooltip is a Tab stop that opens it on focus, with a name (its
  text, or the definition itself on an icon) and a 24px hit area.
  `initTooltips()` applies this to all `data-bs-toggle="tooltip"` elements
  (`prepareTooltipTrigger`); write the plain trigger and let it. Purely
  decorative repeats stay out of the Tab order: mark them `aria-hidden="true"`,
  and never put a trigger inside a button or link.
- **Words, not bare arrows:** a tile that compares two figures says so in its
  subline ("Plan −€X · €Y worse than plan", "over plan"); a value like
  "A → B −C" is not used.
- **Same figure, same name:** "Invested" is the cost basis of held positions
  on both the Dashboard and Assets; "Positions value" is what they are worth
  now (Assets' first tile, the line under Invested on the Dashboard);
  "Total value" (Dashboard only) is positions value plus cash.
- **Never:** a coloured background, coloured text spans inside the tile, a
  shadowed plain `.card` as a summary tile, or more than one lead tile.

### Rated metric tile (signature)

A figure with a verdict (Sharpe, drawdown, savings rate). Outlined box, 0.5rem
radius, padding 0.65rem by 0.8rem, filling the height of its column.

- **Anatomy:** uppercase muted label carrying a tooltip (definition plus the
  rating bands), the value, a rating word preceded by a dot, an optional muted
  subline.
- **Levels:** good, ok, bad colour the rating word only. Neutral (descriptive
  metrics such as volatility) and low confidence keep it muted; low confidence
  also makes the tile border dashed.
- **Privacy:** tile text is escaped and carries no euro amounts, so the
  privacy blur is never bypassed.

### Result stats and facts

Used in the shared result dialog after an import or a bulk action: a wrapping
row of tinted stat boxes (value over label, minimum 90px, two per row on a
phone) with good, bad, warn and muted variants, then a list of label and value
pairs separated by dashed hairlines, then collapsible lists capped at 220px.

### Chips and tags

- **Chip:** a quiet tinted pill built on a Bootstrap badge: secondary
  background, body text, 1px border, weight 600. Variants good, bad and warn
  use Bootstrap's subtle background, border and text-emphasis triplets.
- **Tag:** a chip at 0.75rem for status inside tables and lists (pace, tier,
  yearly, carry over, transfer, recurring, not budgeted).
- **Tier tag:** a tag with an 8px round swatch dot in the tier's chart colour
  and the tier name; never a coloured border.
- **Count:** a number on its own (items folded into a group, open to-dos) is
  `badge rounded-pill pfm-chip`.
- **The chip rule.** A tag that carries a status or a meaning (severity, a
  research verdict, a goal or plan status, pace, tier, an asset type) is
  `.pfm-chip.pfm-tag`, with `-good`, `-bad` or `-warn` only when the word is
  good, bad or a caution, and always with the word in sentence case. A
  saturated `bg-*` / `text-bg-*` badge is not used for status. An asset type
  is a tier-style tag: its chart colour as a dot plus `vizTypeLabel()`.
  A state is never a disabled button: Budget's "Active" is a chip beside
  the "Make active" button, which only shows while the budget is not active.
- **Helpers:** `pfmTag(text, tone)` / `pfmTagClass(tone)` build a tag
  (tone `good`, `bad`, `warn`, or Bootstrap's `success`, `danger`, `warning`;
  anything else is neutral); `sentenceCase()` turns a code into a label;
  `txTypeTag()` shows a transaction type as a neutral tag ("Buy", "Interest"):
  buying is not good and selling is not bad.
- **Converted:** Action Items severity (High, Medium, Low; page, Dashboard
  card and "This week"), research verdicts (Buy, Hold, Sell in the scorecard,
  the research report and the verdict panel), goal statuses, Wealth
  Simulator tracking status and mortgage payoff, the watchlist asset type and
  "Buy zone"; then (UX round 4) the Analytics Tax, Risk and Stress tabs: tax-loss
  candidates (Harvestable, 2-month rule, Blocked), the Diversification HHI
  verdict, fund-overlap kind and coverage state, the stress test's retirement
  verdicts and the tax report's currency tag; and the Dashboard price signals and the "Prices …"
  freshness pill, import "Duplicate" and booking-action tags, transaction
  types, decision action, status and outcome, caps, scorecard hit, miss and
  target, Google Sheets "Configured", month-close states, rebalance type codes
  (now a swatch and the type label), the What's New categories, Research
  held, watchlist, currency and source, balance-sheet sources, cash-flow
  categories, loan "History", "Next" and "OK", "Overdue", retirement
  verdicts, the next-euro buffer status, Diagnostics statuses and counts, and
  budget type and suggestion tags. In UX round 6 the Dashboard price-signal
  Buy and Sell chips went neutral too: a price reaching a target is a fact,
  so the word and the count carry it.
- **Left to convert:** none. `grep -n "badge bg-\|text-bg-" web_client` finds
  no status badge outside tests; the Wealth Simulator's off-chart goal tag was
  the last one.

### Asset identity

An asset in a list, table or signal shows its **name first**, in weight 600
and the body colour, with the ticker or ISIN after it in muted 0.8em
(`assetIdentityHtml(name, symbol)`; `stack` puts the identifier on its own
line, `trunc` keeps one line and truncates the identifier before the name).
An asset with no name shows its identifier as the primary text. Identifiers
are never the bold part. The Assets table uses the stacked form in its first
column and has no Exchange or Currency column: the price figures carry the
currency sign, and "exchange · currency" (`assetListingText`) is the title of
the Asset and Type cells.

### Tables and phone card rows (signature)

- **Desktop:** Bootstrap tables, usually small with hover. Header cells are
  semibold on a faint tint. Amounts are right-aligned and tabular. Sortable
  headers underline on hover and show a small arrow.
- **Phone, under 576px:** a table marked as a card table hides its header and
  turns each row into a grid card (padding 0.6rem by 0.75rem, hairline below).
  The table sets its column template; each cell says which column it belongs
  to, or hides, and dense flow packs each column top-down. Secondary text in a
  card is caption size (0.75rem) muted. Used by Assets (two columns), Spending transactions
  (three), the Net Worth balance sheet (three) and the Budget line tables
  (two).
- **Phone group and total rows:** a group header or total in a card table is
  one full-width line, name left and figure right, tinted edge to edge
  (`pfm-m-sum`). A cell may print its own muted label before the figure
  ("Plan", "Actual") when the header is gone.
- **Long filter sets on phones** fold behind a "Filters (n active)" toggle so
  the first screen shows rows; on a desktop they stay open (Spending).
- **Tables of inputs** (budget suggestions) become labelled cards the same way,
  each cell showing its own label.
- **Contextual rows** (warning, danger, success, info, primary, secondary) are
  tinted instead of filled in the dark theme.
- **Wide screens:** list-page tables size to content from 1800px.

### Charts and legends (signature)

- **Donut with value legend:** a 170px donut (150px on a phone) beside a legend
  whose rows are swatch, label, value, percentage. Hovering a slice or a row
  dims the others to 0.3 opacity. Legend rows are keyboard focusable. The tail
  folds into "Other"; values that cannot be an arc (an overdrawn account) are
  listed under the legend.
- **Text size:** chart text is at least 11px on screen: SVG labels are drawn
  at `font-size="11"` at the measured width (never a viewBox squashed into a
  fixed-height box), Chart.js text is 12px (`applyChartJsDefaults`).
- **Line charts:** hand-drawn SVG with a crosshair, dots and the shared
  tooltip; focusable, with arrow keys, Home, End and Escape. A single series is
  always slot 1; an up or down change is shown by the figure above the chart,
  not by recolouring the line. A cost or invested reference is dashed.
- **Chart.js charts:** index-mode tooltips (per slice for pies), text and grid
  colours following the theme, no animation, the page's font.
- **Tooltip:** one shared floating box: title in 600, then rows of swatch,
  muted label and right-aligned value in 600; between 150px and 280px wide.
- **Heatmap (correlation):** a real table with square cells and the value in
  each; a stepped diverging scale, `--viz-1` for positive and `--viz-2` for
  negative mixed at 18 to 60% into a grey midpoint (`--corr-mid`), names on
  the axes (never ISINs), a legend from −1 to +1, keyboard-focusable cells.
  Cell text is the body colour (light) or the emphasis colour (dark), never
  muted grey: at least 6:1 on every step.
- **Weight bar:** a 48px by 5px track with a slot-1 fill beside a percentage.
- **Budget bar:** a 6px track, neutral fill up to plan, and a coloured segment
  only past it. Overspending is a warning (owner decision): on the Budget page
  and the Dashboard's budget block the part past plan, the variance and an
  "Over" pace stay in the bad colour, "At risk" in the warning colour; they
  are never neutralised. A cost line over plan for the period shown carries a
  red "Over plan" chip by its name and sorts first in its section; its month
  block reads "This month: heading for €x · <pace chip>" (its own line on a
  phone), under group headers that name both periods ("Last 6 months" /
  "This month").

### Attention strip (signature)

One slim line under the Dashboard KPI tiles that replaces stacked alert
banners. Tinted background, 1px border, 0.5rem radius, 0.85rem text. It holds
groups (price signals, action items, next euro) separated by hairline
dividers; each group is a toggle with count chips. Opening a group attaches a
detail panel below, and the strip squares its bottom corners. It starts as a
one-line skeleton and keeps its line when nothing needs attention ("Nothing
needs your attention."), so the page never moves when it fills.

**The attention rule.** A group belongs in the strip only when it needs an
action soon, with money, a deadline or a risk: price targets crossed and
watchlist buy zones as one count chip ("12 price signals"; the list is in its
detail); action items, high ones listed and medium ones as a count chip only
("9 medium"), low ones never, data-quality, import, price-run and look-through
checks never (even when high), and price targets only under price signals; the next euro only when there
is money to place, a buffer to rebuild or idle cash. Routine housekeeping
(stale imports, data checks, stale prices) lives on Action Items and the
header's price-freshness chip. This week, right under the strip, lists only
items dated in the next 7 days that the strip does not list; everything else
is one "N more open items" line, so strip + This week + that count = the
Action Items open count. On a phone the strip sits in the KPI row under the
lead tile, above the secondary tiles. Severity chips keep their colour
(high bad, medium warn): colour that carries meaning is welcome, as long as
the figures stay readable.

### Dashboard blocks, fold and grid (signature)

Every section under the KPI tiles is a block with a stable id. Customize mode
shows blocks as dashed bars that can be dragged, moved with arrows, or hidden;
a hidden block's handle is at 0.45 opacity, and a "Lead figure" select picks
the first tile's figure (Total value by default, Net worth or Positions
value; another lead keeps Total value as the tile's sub line). Normal mode
shows the first 6 visible blocks, Risk included (4 on a phone, not counting
the strip, which sits in the KPI row there; 8 on the wide grid) and a
centred "Show N more sections" control. From 1800px blocks sit two to a row;
blocks that already contain two columns span the row. A block id is never
renamed: a merged block keeps one id and the other is retired (it maps to the
survivor when a saved layout names it). When two or more sections failed, one
line above the blocks says "N sections didn't load · Retry all".

### Navigation

- **Sidebar link:** body-colour text, small (0.875rem), padding 0.5rem by 0.75rem,
  0.375rem radius. Hover is a neutral tint. The current page is a
  primary-tinted pill in semibold. Same rules in the desktop sidebar and the
  mobile drawer. Log out is not red.
- **Tabs:** stock Bootstrap tabs inside a page (Analytics, Import / Export and
  others). A page with more tabs than fit one line at 1440 groups them
  (Analytics, UX round 9): a tab row of groups, Performance · Income · Risk ·
  Costs · Tax · Progress · Comparison, and under a group with two views
  small pills for them (Income: Dividends, Gain / Loss; Risk: Risk &
  Diversification, Stress tests). The pills are the original Bootstrap
  tabs, ids and panes unchanged, so `&tab=<pane id>` links and the palette
  still land on each view; a group with one view shows no pill row. Arrow
  keys move between the visible pills only. On a phone the bar scrolls on one line with the
  scrollbar hidden; the active tab is scrolled into view when it is shown
  (click, deep link, Back / Forward, returning to the page) and the edge
  that hides more tabs fades out (`pfmSyncTabStrip`, `data-fade`). Every
  strip is a proper tablist (Bootstrap's Tab sets the roles).
- **Sign-in:** the only pills (password, create account, API key).

### Modals, dialogs and toasts

- **Modals:** stock Bootstrap, centred, with a faintly tinted header; large or
  extra large for editors. On a phone the modal keeps a 0.5rem side margin.
- **Shared dialog:** one element serves every confirmation, note prompt and
  result. Compact header with a status icon and the title, body text that keeps
  line breaks, a footer with small Cancel (outline-secondary) and the action.
  Native `alert()` and `confirm()` are not used.
- **Toasts:** stacked top right, at most four. Header with a status icon and a
  fixed title ("Done", "Info", "Check this", "Something went wrong"), then the
  message. Success, warning and danger headers take that level's subtle tint
  and text-emphasis colour (the icon follows the text); info stays neutral.
  They stay 4, 6, 7 and 12 seconds for success, info, warning and danger.
- **Undo toast** (the action toast): its own stack at the bottom right
  (bottom centre, full width up to 400px, on a phone), so it never covers a
  page header's buttons at the top right; it sits above any bar stuck to the
  bottom of the screen. One row, no header, an opaque body with a hairline
  border, a muted trash icon, "Deleted <thing>", then a small outline-primary
  **Undo** and a ×. A 3px primary bar under the row empties over the 8
  seconds and stops while the toast is hovered or focused; under reduced
  motion there is no bar and the seconds left show as muted text instead.
  It is the receipt for a single-row delete, which never asks first: the row
  disappears at once and the delete is only sent after 8 seconds (or when
  the user leaves the page).
  Hovering it or tabbing into it pauses the countdown. A delete that fails
  brings the row back with a danger toast that says so. A confirmation
  dialog is kept for deletes at scale (several rows, a portfolio, a budget
  with its lines, a restore).
  **The label names the row**, never only its kind: "Deleted buy EXCO
  (05/01/2026, €1,000)", "Deleted cash-flow entry "Rent" (€900)", "Deleted
  rate period from 01/01/2025 (3.250%)" (`undoLabel(thing, details)`), so two
  Undo buttons on screen never read the same. An inline edit saved on blur
  (a Spending category, a budget amount) uses the same toast with a pencil
  icon: "<what changed> · Undo", and Undo writes the previous value back.
  An import is undone from its result dialog ("Undo import", outline danger,
  then a confirmation naming the counts), not from a toast.

### Inputs

Stock Bootstrap, almost always the small size. Labels are semibold. On focus
the border takes the focus colour and the shared outline ring shows (the old
soft glow was under 3:1 against the page).

**The List First Rule.** A card that lists records and also adds them shows
the list first; its add form waits behind a small outline "Add …" toggle in
the card header (a Bootstrap collapse, opened from code with
`nwOpenDisclosure()` when a row's Edit fills it). Only an open form shows its
one filled primary. Net Worth › Manage is the reference; Goals ("Add goal" in
the page header, opened by itself when there is no goal yet) and the Loans
rate history ("Add period", opened by a row's Edit) follow it.

**Widths by content.** From 1800px an input is as wide as what it holds, not
as wide as its grid column: amount 13rem (`.pfm-w-amount`), date 11rem
(`.pfm-w-date`), percent 10rem (`.pfm-w-pct`), select 16rem (`.pfm-w-select`),
search, free text or a field with a long label 24rem (`.pfm-w-search`). The
class goes on the `.row` column (the row then packs left) or on the input or
input group. Below 1800px the grid columns decide, so a phone keeps full-width
fields.

**Large euro amounts** a user types (the Wealth Simulator's balances) are
text fields with a decimal keypad, right-aligned tabular figures and
thousands separators shown once the field is left ("189,024"); what is
typed is read back in either convention.

**The Typed Number Rule.** Every money, quantity, price and percent field
is a text field with a decimal keypad (`inputmode="decimal"`), never
`type="number"`, and reads both conventions through one parser: "12,50",
"12.50", "1.234,56" and "1,234.56" all mean what they say. A mark followed by
exactly three digits ("1.234") follows the number-format setting; when the
setting uses neither mark the field asks instead of guessing. On leaving the
field the number is shown in the setting's format (money with two decimals).
Only whole-number counts (months, ages, rows) stay number fields.

**Field errors sit at the field.** A problem with one field is a line in
`--pfm-neg` under it (0.8rem), the field gets the invalid border, and the
message is linked to it for screen readers; typing clears it. Saving stops at
the first bad field and focuses it. A server refusal that names a field lands
there too; anything else is one line at the end of the form, "Couldn't save
<thing>: <reason>.", never JSON. A toast is never the only place a field
problem is said. Dates a user books (trades, cash) run from 1970-01-01 to a
year from today.

**After a save** there is one success toast ("Added …", "Saved …"), the new
or edited row gets a short primary tint that fades (none under reduced
motion), and focus goes to that row's first action, or back to the field or
button the user was on. A form never leaves focus on `<body>`. A modal opens
with focus in its first field and returns it to its opener.

**Unsaved typing is asked about**, not lost: leaving the page or the app page,
or dismissing a modal with typed values, asks first (inside a modal as a
"Discard what you typed?" bar above the footer, not a second dialog). An add
modal dismissed without saving opens empty next time. Enter submits every
add form (they are real forms).

**Checkboxes and switches** with text are one `label.pfm-check-line` around a
`.pfm-check-hit` (24px box, the box itself unchanged) and the text, so the
whole line is the target.

### Chat

A single bordered panel (0.75rem radius) sized to the viewport: header, thread,
composer. Turns are rows with a round avatar, a bubble and a muted meta line.
The assistant's bubble is surface-coloured with a hairline; the user's is
primary with white text; an error bubble uses the danger subtle triplet.
Suggestions and follow-ups are pill chips. On a phone the panel runs edge to
edge, avatars are hidden and the composer is one row. The chat has its own
`--chat-*` surface tokens with dark values.

- **Type size:** chat text is the app's body size (Bootstrap's 1rem, the
  same as tables and forms), not a size of its own; the thread list is 0.85rem
  with a 0.75rem muted date.
- **Thread list:** the open thread is a selected row (`.pfm-row-selected`,
  see Shapes), not a filled blue item.
- **Web search switch:** shows its state as a word next to the label ("Web
  search On" / "Off"), so the knob position is never the only signal.

### States

- **Loading:** a small Bootstrap spinner (`aria-hidden`) before "Loading
  <thing>…" in muted text inside the card or table that is waiting
  (`.pfm-loading` for a plain line). A row that arrives late above other
  content reserves its final height with static skeleton tiles (the Dashboard
  Progress and Risk rows) or a skeleton line (the Dashboard bridge and
  attention strip; the KPI tiles reserve their sub lines); the Dashboard also
  reserves the height these had on the last visit. Nothing else uses
  skeletons. The page fades in over 0.3s.
- **Empty:** one muted, centred sentence in the card or table body that says
  what is missing and, where there is one, what to do ("No balance imported
  yet", "Not enough history yet"). Blocks with nothing to say hide themselves.
- **Missing figure:** a value the server returned as null reads "not
  available" or a dash in neutral colour. Never 0, never green.
- **Error:** each card fails on its own and shows the reason in place; one
  failing call does not blank the page. One format everywhere
  (`cardErrorHtml`): an exclamation-circle icon in `--pfm-neg`, then body
  text "Couldn't load <thing>: <plain reason>." and a "Try again" link button.
  The reason is a sentence ("no connection to the server", "the server hit an
  internal error"), never JSON or a status code alone, and the same status
  always reads the same (`pfmStatusReason`; the API client's errors keep their
  status through `pfmHttpError`). After Try again, focus goes back into the
  card: its new Try again when it failed again, else its heading. A card never hides
  itself or shows its empty state because a call failed. The same reasons
  (`errText`) go into every error toast and status line outside the forms;
  an AI call that cannot reach the model reads "The AI service isn't
  reachable right now. Nothing was changed." and stays an error, never an
  empty answer or a Python trace. Messages to the user
  are toasts; persistent conditions are Bootstrap alerts (warning is the most
  used).
- **Incomplete figure:** a figure added up from several sources with one of
  them missing shows a dash in the muted colour and an amber "incomplete"
  chip whose tooltip names what did not load and points to the page's
  Refresh; never the smaller sum, never a good or bad tone. A block built
  from data that failed beside it (the retirement verdict from a balance
  sheet that did not load) shows the card error, not its own verdict.
  Actions that need the data (Next page, Make active, the budget picker)
  are disabled or hidden while it is missing. A group in the attention strip whose data failed stays,
  with a "didn't load" chip.
- **Server unreachable:** the one full-page error. The shell stays (dimmed,
  not clickable), and the content area centres a muted cloud-slash icon, the
  heading "Can't reach the server", one sentence that says the user is still
  signed in and the app keeps trying, the last error with a quiet countdown
  ("Trying again in 5 s."), and a small primary "Retry now". Before that, a
  stored key is checked behind a plain "Connecting to the server…" loading
  line, never a blank page. Only a refused key (401/403) leads to the login.
- **Stale or low confidence:** an amber marker with its note, or a dashed tile
  border, plus words.
- **Privacy mode:** every money figure is blurred (`blur(0.45em)`) until
  hovered.

### Accessibility

- **Focus:** one visible ring for links, buttons, tabs, summaries, form
  controls, chart SVGs, legend rows and anything with a `tabindex`: 2px solid
  `--pfm-focus` (the theme's link blue, `#0b5ed7` light, `#6ea8fe` dark), 2px
  offset, no glow. Bootstrap's own focus glows are replaced, not stacked.
- **Skip link:** first element in the page, off screen until focused, then
  0.75rem from the top left; it jumps to the main content.
- **Live region:** a visually hidden polite status region announces the page
  name on every page change, and the document title follows. The toast stack
  is a polite live region; a danger toast is an alert.
- **Targets:** at least 24px by 24px everywhere (WCAG 2.5.8); small buttons
  are at least 2rem tall on coarse pointers. A checkbox or switch gets its
  24px from `label.pfm-check-line` / `.pfm-check-hit`, an icon-only link
  button from `.pfm-hit`.
- **Names:** controls repeated per row or group say which one they act on
  ("View <asset> on Yahoo Finance", "Dismiss action items until something
  changes"); a short visible word keeps its text and gets an `aria-label`
  that contains it ("Progress details").
- **Overlays return focus** to the element focused before they opened, or to
  the main content when that element is gone or nothing was focused; never
  to `<body>`.
- **Icon-only controls** need a `title`; a script copies it to `aria-label`.
- **Reduced motion:** see Elevation & Depth.
- **Contrast:** see The 4.5 To 1 Rule. Light-mode `.text-warning` is
  Caution Amber (`--pfm-warn`), like `.text-success` / `.text-danger`.
- **Headings and addresses:** one `h1` per page (see Typography); every page
  has its own address (`?page=`), and Back / Forward move between pages.
  Headings in page content (tabs and card bodies included) are `h2`, or `h3`
  under an `h2`, with their size from `.h5` / `.h6`; an `h5` / `h6` element
  appears only in a modal.

## Do's and Don'ts

### Do:

- **Do** leave a new card, tile or row neutral, and add colour only for a
  signed figure, a rating or status, a chart series, or the one primary action.
- **Do** set `data-tone` on a KPI tile from JavaScript and let the value alone
  take Gain Green (`--pfm-pos`) or Loss Red (`--pfm-neg`).
- **Do** take chart colours from the `--viz-*` tokens, by entity, through
  `vizTypeColor()`; resolve them with `cssVar()` for canvas charts and with
  `style="fill:var(--viz-1)"` for SVG.
- **Do** put a Chart.js canvas in the chart wrapper and size an SVG chart with
  `chartHeightFor()`.
- **Do** give figures that are compared tabular numerals.
- **Do** make a wide table a card table on phones, and check the page at 390px.
- **Do** give every dark-theme coloured text a text-emphasis tint and check it
  at 4.5:1.
- **Do** give icon-only buttons a `title`, and every control a 24px target.
- **Do** ask with the shared confirm dialog and report with a toast or the
  result dialog.
- **Do** show loading, empty, missing and error states inside the card they
  belong to.

### Don't:

- **Don't** give a card or KPI tile a coloured background (`bg-primary`,
  `bg-success` and the like).
- **Don't** add a coloured `border-left` accent to a card, tile, alert or list
  row.
- **Don't** show a raw enum or code as a label (`mutual_fund`, `uncategorized`,
  `cash_ledger`, uppercase type badges). Use `vizTypeLabel()` and the other
  label helpers.
- **Don't** colour chart series by rank, and don't generate a ninth colour.
- **Don't** hard-code hex colours for chart marks, axes or legends.
- **Don't** put gain/loss coloured text inside an already coloured surface.
- **Don't** give a chart wrapper a fixed pixel height, and don't turn Chart.js
  animation back on.
- **Don't** add hover lift or shadow changes to cards.
- **Don't** use native `alert()` or `confirm()`.
- **Don't** show 0 for a figure that is not available, or green for a delta
  that is unknown.
- **Don't** let colour be the only carrier of a verdict.
- **Don't** use the brand colour for text on the dark surface.

### Content and voice

- **One word, one figure.** "Invested" is always cost (what was paid for the
  positions held). What positions are worth now is "positions value"; positions
  plus cash is "total value"; "net worth" is everything owned minus debts. A
  tab or card is named for what it shows ("Performance", not "Performance &
  Net Worth" over a positions chart). Two figures for one idea say how they
  differ (Emergency fund "before the tax reserve", Next euro "buffer after tax
  reserve").

- **The naming table (round 10).** One figure, one name, app-wide; similar
  figures carry an ⓘ that says what each includes.

  | Figure | Name | Not to be confused with |
  |---|---|---|
  | Positions value + cash (Dashboard lead) | Total value | Financial assets (Net Worth: + fixed deposits, pensions, account values outside the positions) |
  | Cash + deposits + investments (Net Worth) | Financial assets | Total value |
  | Cash + stocks + bonds typed in the Wealth Simulator | Starting amount | both of the above |
  | Value minus cost of a held position | Unrealised gain/loss ("Gain/loss" in a column already about held positions) | — |
  | Gain locked in by a sale | Realised gain/loss ("Realised gains" on the Tax tab) | — |
  | Time-weighted return vs the benchmark | the headline Return (Dashboard tile, Performance) | Money-weighted (IRR), the secondary figure |
  | "What drove the return" % | gain on start value | the YTD time-weighted return |

  Never "P&L", "P/L", "G/L", "Profit/Loss" or "Gain / Loss" in the UI.

**The Plus Sign Rule.** A gain, a return, a change or a gap carries its
sign: "+€1,200", "+4.2%", "−0.8 pts" (Tax tab Realised gains and
Unrealised gain/loss included). A flow total (income, spending, dividends
received, fees) is unsigned on every page: Spending's and the Dashboard's
Income stay "€3,000". Gains per position are whole euros (the Cents Rule):
`assetGainText`.

- **Do** name the method next to every return figure: the headline is
  time-weighted against the benchmark (GIPS), the IRR is "Money-weighted … a
  year" and secondary. "Return" alone is not a label.
- **Do** say what a figure is based on when two numbers could disagree
  ("Live", the snapshot date, "compared through").
- **Do** format money only with `Fmt.money(value, currency)`, numbers with
  `Fmt.num()`, dates with `Fmt.date()`; they follow the owner's locale, decimal
  and date-format settings. Sentences written by the server go through
  `serverTextHtml()`.
- **Do** write labels in plain words and sentence case: "Mutual fund", "Index
  fund", "Large charge", "Possible duplicate", "Paid another way", "Yearly",
  "Carry over", "Not budgeted", "Money in".
- **Do** use sentence case for every card header, section heading, modal
  title, tab and button label ("Bank accounts", "Monthly cash flow", "Save
  selected"). Only page and nav names ("Net Worth", "Action Items"), product
  names (Google Sheets, PDT) and acronyms keep their capitals.
- **Do** write a count with its real plural: `pluralize(n, 'row')` → "1 row",
  "3 rows" (`pluralWord` for the word alone, a third argument for irregular
  plurals). Never "row(s)", and make the verb agree.
- **Do** name a chart for what it plots: the Analytics history chart is
  "Portfolio value over time", because it has no cash or manual assets.
- **Do** say in a confirmation what the action changes, and label the button
  with the action.
- **Don't** build money strings by hand (a currency sign plus a number).
- **Don't** put a formatted amount in an HTML attribute; the privacy wrapper is
  markup.
- **Don't** write "Are you sure?" as the whole question.
