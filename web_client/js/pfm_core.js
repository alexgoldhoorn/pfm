// pfm_core.js — part of the portfolio_debug.js split.
// Core: prefs, formatters, esc, dashboard/diagnostics helpers, AssetSearch, API + modal managers, import modals.
// Classic script (no build step): these files share one global scope
// and MUST load in this order: pfm_core, pfm_pages, pfm_analytics,
// then the feature files (pfm_features … pfm_palette). See index.html.

// Portfolio Manager — Web Client

// ---------------------------------------------------------------------------
// User preferences (browser-local) + central formatting
// ---------------------------------------------------------------------------
const PREFS_KEY = 'pfmPrefs';
const PREFS_DEFAULTS = {
    numberLocale: '',      // '' = browser default; e.g. 'en-US', 'es-ES', 'de-DE', 'nl-NL', 'en-GB'
    decimals: 2,
    dateFormat: 'iso',     // 'iso' (2026-05-28) | 'dmy' (28-05-2026) | 'mdy' (05-28-2026)
    theme: 'auto',         // 'auto' | 'light' | 'dark'
    privacy: false,        // blur monetary amounts
    benchmark: 'VWCE.DE',  // FTSE All-World in EUR with dividends reinvested
    landingPage: 'dashboard',
    rowsPerPage: 50,
    defaultCurrency: 'EUR',   // pre-fills currency on new assets/transactions/bookings
    defaultBroker: '',        // portfolio/broker name to preselect on new entries
    holdingsSort: 'value',    // value | pnl | pnlpct | name
    hideBelowEur: 0,          // hide holdings below this EUR value (0 = show all)
    dashTopPositions: { n: 5, type: 'all', broker: 'all', sort: 'value' },
    tableState: {},   // per-table sort/filter, keyed by table (holdings, transactions, assets, portfolios)
};
window.PREFS = Object.assign({}, PREFS_DEFAULTS, (() => {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); } catch (e) { return {}; }
})());
function savePrefs() { localStorage.setItem(PREFS_KEY, JSON.stringify(window.PREFS)); }
// ^GSPC was the default until 2026-10, and saving any setting stored it, so a
// stored ^GSPC almost always means "never chose". Move it to the new default
// once; a later explicit choice of ^GSPC sticks.
if (!window.PREFS.benchmarkV2) {
    if (window.PREFS.benchmark === '^GSPC') window.PREFS.benchmark = PREFS_DEFAULTS.benchmark;
    window.PREFS.benchmarkV2 = true;
    try { savePrefs(); } catch (e) { /* storage unavailable: keep in memory */ }
}

// Pure: a formatted amount with its sign as the true minus "−" (U+2212)
// in front of the currency: "-€5" and the "€ -5,00" some locales (nl-NL)
// give both become "−€5" / "−€ 5,00". Only the sign is touched, never a
// hyphen after the first digit.
function pfmTrueMinus(s) {
    return String(s).replace(/^([^\d\-−‐‑﹣－]*)[\-‐‑﹣－]/, '−$1');
}
window.pfmTrueMinus = pfmTrueMinus;

// Pure: a compact euro figure for axes, donut centres and chart labels
// ("€180k", "€1.2M", "−€35k"): the sign comes first, as a true minus, the
// same as Fmt.money. digits: {m, k} decimals for millions and thousands;
// below `kFrom` the plain euros are shown.
function fmtEurShortSigned(v, digits) {
    const o = Object.assign({ m: 1, k: 0, kFrom: 1000 }, digits || {});
    const n = Number(v) || 0;
    const abs = Math.abs(n);
    const sign = n < 0 && abs >= 0.5 ? '−' : '';
    if (abs >= 1e6) return `${sign}€${(abs / 1e6).toFixed(o.m)}M`;
    if (abs >= o.kFrom) return `${sign}€${(abs / 1e3).toFixed(o.k)}k`;
    return `${sign}€${abs.toFixed(0)}`;
}
window.fmtEurShortSigned = fmtEurShortSigned;

const Fmt = {
    loc() { return window.PREFS.numberLocale || undefined; },
    num(v, min, max) {
        const d = (window.PREFS.decimals != null) ? window.PREFS.decimals : 2;
        return parseFloat(v || 0).toLocaleString(this.loc(), {
            minimumFractionDigits: (min != null ? min : d),
            maximumFractionDigits: (max != null ? max : d),
        });
    },
    // Wrap money text so the privacy toggle can blur it (hover to reveal).
    amt(text) { return `<span class="pfm-amt">${text}</span>`; },
    // The one money formatter: locale-aware symbol and placement ("€1.234,50"
    // or "1.234,50 €" per the number-locale setting, "$12.00", "£3.10").
    // Codes Intl doesn't know (crypto tickers, GBX) fall back to "12.00 XYZ".
    // decimals: fixed digits (default 2). Returns plain text; wrap in
    // Fmt.amt() for privacy blur, but never inside an HTML attribute.
    // A negative amount carries the true minus "−" (U+2212) before the
    // currency ("−€1,234.50"), the same glyph as the tiles and axes
    // (The One Minus Rule, DESIGN.md).
    money(v, currency, decimals) {
        if (v === null || v === undefined || v === '' || isNaN(parseFloat(v))) return '—';
        const n = parseFloat(v);
        const d = decimals != null ? decimals : 2;
        const cur = String(currency || 'EUR').toUpperCase();
        if (/^[A-Z]{3}$/.test(cur) && cur !== 'GBX') {
            try {
                return pfmTrueMinus(n.toLocaleString(this.loc(), { style: 'currency', currency: cur, minimumFractionDigits: d, maximumFractionDigits: d }));
            } catch (e) { /* unknown code: fall through */ }
        }
        // Codes come from imported data: escape before they reach innerHTML.
        const safe = cur.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return pfmTrueMinus(`${this.num(n, d, d)} ${safe}`);
    },
    date(s) {
        if (!s) return '';
        const str = String(s);
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
        if (!m) return str;
        const [, y, mo, d] = m;
        const time = str.length > 10 ? str.replace('T', ' ').slice(11, 16) : '';
        let out;
        if (window.PREFS.dateFormat === 'dmy') out = `${d}-${mo}-${y}`;
        else if (window.PREFS.dateFormat === 'mdy') out = `${mo}-${d}-${y}`;
        else out = `${y}-${mo}-${d}`;
        return time ? `${out} ${time}` : out;
    },
    // A signed number with the true minus "−" (U+2212), never a hyphen
    // (The One Minus Rule, DESIGN.md): "−3.40", "+1.2" with opts.plus.
    // digits: decimals (default 2; opts.min for fewer when they are zeros);
    // opts.suffix is appended ("%", " pts"); null / '' / NaN → "—". A value
    // that rounds to zero has no sign.
    signed(v, digits, opts) {
        const o = opts || {};
        const suffix = o.suffix || '';
        if (v === null || v === undefined || v === '' || isNaN(parseFloat(v))) return '—';
        const d = digits != null ? digits : 2;
        const n = parseFloat(v);
        const shown = Fmt.num(Math.abs(n), o.min != null ? o.min : d, d);
        const zero = Math.abs(n) < 0.5 * Math.pow(10, -d);
        const sign = zero ? '' : (n < 0 ? '−' : (o.plus ? '+' : ''));
        return `${sign}${shown}${suffix}`;
    },
    // A percentage: "12.3%", "−4.5%" ("+4.5%" with opts.plus). digits
    // default 1. opts.suffix replaces "%" (" pts", " pp" for points).
    pct(v, digits, opts) {
        const o = Object.assign({ suffix: '%' }, opts || {});
        return Fmt.signed(v, digits != null ? digits : 1, o);
    },
    // A month: "2026-10" / "2026-10-28" / a Date → "Oct 2026"; opts.short
    // → "Oct ’26" (axes, tight spots); opts.long → "October 2026". Never
    // "Oct 26", which reads as a day. Anything else comes back as given.
    month(v, opts) {
        const o = opts || {};
        let y;
        let mo;
        if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v)) { y = v.getFullYear(); mo = v.getMonth() + 1; } else {
            const m = /^(\d{4})-(\d{2})/.exec(String(v == null ? '' : v));
            if (!m) return v == null ? '' : String(v);
            y = +m[1];
            mo = +m[2];
        }
        if (mo < 1 || mo > 12) return String(v);
        const dt = new Date(y, mo - 1, 1);
        let name;
        try { name = dt.toLocaleDateString(this.loc(), { month: o.long ? 'long' : 'short' }); } catch (e) { name = String(mo); }
        name = String(name).replace(/\.$/, '');
        if (o.short) return `${name} ’${String(y).slice(2)}`;
        return `${name} ${y}`;
    },
    // Native <input type="date"> ignores PREFS.dateFormat — it renders using
    // the browser/OS locale. Chrome and Firefox both honor a per-element
    // `lang` attribute for the field/picker's day/month/year order, so we pick
    // a locale whose native order matches the user's setting (separator is
    // still locale-dependent, but the order lines up).
    dateInputLang() {
        if (window.PREFS.dateFormat === 'dmy') return 'en-GB';
        if (window.PREFS.dateFormat === 'mdy') return 'en-US';
        return 'en-CA'; // ISO order: YYYY-MM-DD
    },
};
window.Fmt = Fmt;

// The `lang` attribute above is a Firefox-only nudge: Chromium renders
// type="date" inputs using the browser's own UI locale and ignores the
// element's `lang` entirely (verified — en-GB/en-US/en-CA all rendered
// mm/dd/yyyy under an en-US Chromium locale), so PREFS.dateFormat has no
// effect there. Since Chromium's native text can't be overridden from the
// page, pair any date input with a `[data-date-hint]` sibling that always
// confirms the selected date in PREFS.dateFormat.
function updateDateHint(input) {
    const hint = input.nextElementSibling;
    if (!hint || !hint.hasAttribute('data-date-hint')) return;
    hint.textContent = input.value ? `= ${Fmt.date(input.value)}` : '';
}
function updateAllDateHints(root) {
    (root || document).querySelectorAll('input[type="date"]').forEach(updateDateHint);
}
document.addEventListener('input', e => {
    if (e.target.matches && e.target.matches('input[type="date"]')) updateDateHint(e.target);
});
// Modals often set a date's `.value` from JS (defaults, edit-populate) before
// showing, which doesn't fire an 'input' event — catch those on modal show.
document.addEventListener('shown.bs.modal', e => updateAllDateHints(e.target));

// Keep every native date input (including ones rendered later into import
// previews, chat cards, modals, etc.) in sync with PREFS.dateFormat.
function applyDateInputLocale(root) {
    const lang = Fmt.dateInputLang();
    (root || document).querySelectorAll('input[type="date"]').forEach(el => { el.lang = lang; });
    updateAllDateHints(root);
}
window.applyDateInputLocale = applyDateInputLocale;
applyDateInputLocale(); // static form inputs already in the DOM
if (document.body && typeof MutationObserver !== 'undefined') {
    new MutationObserver(muts => {
        for (const m of muts) {
            m.addedNodes.forEach(n => {
                if (n.nodeType !== 1) return;
                if (n.matches && n.matches('input[type="date"]')) { n.lang = Fmt.dateInputLang(); updateDateHint(n); }
                else if (n.querySelectorAll) applyDateInputLocale(n);
            });
        }
    }).observe(document.body, { childList: true, subtree: true });
}

// Escape text before interpolating it into innerHTML. Asset names, symbols,
// notes and broker names come from imported broker files and LLM extraction —
// untrusted — and the API key lives in localStorage, so an unescaped value
// could script-inject and exfiltrate it. Use this for any such field.
function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}
window.esc = esc;

// One quiet inline note when a response valued something with a stale FX rate
// (the server's fx_stale / fx_note keys, portf_server/fx_context.py): the
// live rate could not be refreshed, so the last good one was used. '' when
// every rate was fresh, so callers can always interpolate it. Inline (a
// <span>) so it fits inside a <p>.
function fxStaleNoteHtml(d) {
    if (!d || !d.fx_stale) return '';
    const text = d.fx_note || 'Exchange rates could not be refreshed; EUR values may be slightly off.';
    return `<span class="text-muted small" data-testid="fxStaleNote"><i class="bi bi-clock-history me-1" aria-hidden="true"></i>${serverTextHtml(text)}</span>`;
}
window.fxStaleNoteHtml = fxStaleNoteHtml;

// Sentences the server writes (Action Items, Unusual charges, month close)
// carry amounts in Python's "{:,.2f} EUR" / "{:+,.0f} EUR" form and ISO dates
// and months ("2026-11-05", "2026-10"). Escape the text, then show each amount
// like every other one on the page (number locale, inside Fmt.amt so privacy
// mode blurs it), dates through Fmt.date (the date-format setting) and months
// spelled out ("October 2026": the axis form "Oct 26" reads as a day here).
// Digits and dashes survive esc() unchanged.
const SERVER_DATE_RE = /(?<![\w-])(\d{4})-(\d{2})(?:-(\d{2}))?(?![\w-])/g;
const SERVER_EUR_RE = /(?<![\w.,])([+\-−]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))? EUR\b/g;
function serverTextHtml(text) {
    return esc(text).replace(SERVER_EUR_RE, (m, sign, whole, frac) => {
        const n = parseFloat(whole.replace(/,/g, '') + (frac ? '.' + frac : ''));
        const v = sign && sign !== '+' ? -n : n;
        const shown = Fmt.money(v, 'EUR', frac ? frac.length : 0);
        return Fmt.amt((sign === '+' ? '+' : '') + shown);
    }).replace(SERVER_DATE_RE, (m, y, mo, d) => {
        if (+mo < 1 || +mo > 12) return m;
        if (d) return esc(Fmt.date(m));
        return esc(Fmt.month(m, { long: true }));
    });
}
window.serverTextHtml = serverTextHtml;

// HTML made from model-written Markdown is untrusted: an answer can echo bank
// text or, with web search on, a web page. Sanitise it, and drop every image
// that is not an inline PNG/JPEG: a remote image URL could carry private
// figures out of the browser. Without DOMPurify (CDN blocked) the text is
// shown escaped, never as raw HTML.
const SAFE_MD_FORBID_TAGS = ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'video', 'audio', 'source', 'picture', 'svg', 'math', 'link', 'meta', 'base'];
function safeMarkdownHtml(html, fallbackText) {
    const purify = (typeof window !== 'undefined') ? window.DOMPurify : null;
    if (!purify || typeof purify.sanitize !== 'function') {
        return `<p style="white-space:pre-wrap;margin:0">${esc(fallbackText)}</p>`;
    }
    if (!purify._pfmHooked && typeof purify.addHook === 'function') {
        purify.addHook('afterSanitizeAttributes', node => {
            const tag = node.tagName;
            if (tag === 'IMG' && !/^data:image\/(png|jpeg);base64,/i.test(node.getAttribute('src') || '')) {
                node.remove();
            } else if (tag === 'A') {
                if (/^https?:\/\//i.test(node.getAttribute('href') || '')) {
                    node.setAttribute('target', '_blank');
                    node.setAttribute('rel', 'noopener noreferrer');
                } else {
                    node.removeAttribute('href');
                }
            }
        });
        purify._pfmHooked = true;
    }
    return purify.sanitize(String(html), { FORBID_TAGS: SAFE_MD_FORBID_TAGS, FORBID_ATTR: ['style', 'srcset'] });
}
window.safeMarkdownHtml = safeMarkdownHtml;

// Good/OK/bad bands for the metrics that can honestly be called good or bad.
// Bands are checked top-down; the first `value >= min` wins. `neutral` metrics
// (volatility, beta, max drawdown) depend on risk appetite, so they get a
// descriptive word and no red/green. One table so the dashboard and the
// Analytics page can't disagree.
const METRIC_RATINGS = {
    sharpe: {
        bands: [[1, 'good', 'Good'], [0.5, 'ok', 'OK'], [0, 'bad', 'Weak'], [-Infinity, 'bad', 'Negative']],
        range: 'Good ≥ 1 · OK 0.5–1 · Weak < 0.5',
    },
    sortino: {
        bands: [[1.5, 'good', 'Good'], [0.75, 'ok', 'OK'], [-Infinity, 'bad', 'Weak']],
        range: 'Good ≥ 1.5 · OK 0.75–1.5 · Weak < 0.75',
    },
    calmar: {
        bands: [[1, 'good', 'Good'], [0.5, 'ok', 'OK'], [-Infinity, 'bad', 'Weak']],
        range: 'Good ≥ 1 · OK 0.5–1 · Weak < 0.5',
    },
    currentDrawdown: {
        bands: [[-5, 'good', 'Near high'], [-15, 'ok', 'Pullback'], [-25, 'bad', 'Deep'], [-Infinity, 'bad', 'Severe']],
        range: 'Near high > −5% · Pullback −5 to −15% · Deep −15 to −25% · Severe < −25%',
    },
    vsBenchmark: {
        bands: [[1, 'good', 'Ahead'], [-1, 'ok', 'In line'], [-Infinity, 'bad', 'Behind']],
        range: 'Ahead ≥ +1 pt · In line within ±1 pt · Behind < −1 pt',
    },
    alpha: {
        bands: [[1, 'good', 'Good'], [-1, 'ok', 'Neutral'], [-Infinity, 'bad', 'Negative']],
        range: 'Good ≥ +1%/yr · Neutral within ±1%/yr · Negative < −1%/yr',
    },
    // EU PRIIPs SRI market-risk classes by annualised volatility (Delegated
    // Regulation (EU) 2017/653, Annex II) — the 1–7 scale on every fund KID.
    // Rules of thumb: 3–6 months of spending is the usual guideline; a
    // freelancer with lumpy income is advised to aim for the top of it.
    emergencyMonths: {
        bands: [[6, 'good', 'Covered'], [3, 'ok', 'Thin'], [-Infinity, 'bad', 'Short']],
        range: 'Covered ≥ 6 months · Thin 3–6 · Short < 3 — of your average monthly spending',
    },
    // The "20" of the 50/30/20 budgeting rule (E. Warren & A. Warren Tyagi,
    // All Your Worth, 2005).
    savingsRate: {
        bands: [[20, 'good', 'Good'], [10, 'ok', 'OK'], [-Infinity, 'bad', 'Low']],
        range: 'Good ≥ 20% · OK 10–20% · Low < 10% of income',
    },
    realReturn: {
        bands: [[3, 'good', 'Growing'], [0, 'ok', 'Keeping up'], [-Infinity, 'bad', 'Losing to inflation']],
        range: 'Growing ≥ +3%/yr · Keeping up 0–3%/yr · Losing to inflation < 0',
    },
    volatility: {
        neutral: true,
        bands: [[80, 'SRI 7 · very high'], [30, 'SRI 6 · high'], [20, 'SRI 5 · medium-high'], [12, 'SRI 4 · medium'], [5, 'SRI 3 · medium-low'], [0.5, 'SRI 2 · low'], [-Infinity, 'SRI 1 · very low']],
        range: 'EU risk class (SRI): 1 < 0.5% · 2 0.5–5% · 3 5–12% · 4 12–20% · 5 20–30% · 6 30–80% · 7 ≥ 80% — neither good nor bad, it depends on your risk appetite',
    },
    beta: {
        neutral: true,
        bands: [[1.2, 'Swings more than market'], [0.8, 'Moves with market'], [-Infinity, 'Swings less than market']],
        range: '< 0.8 swings less than the benchmark · 0.8–1.2 moves with it · > 1.2 swings more',
    },
    maxDrawdown: {
        neutral: true,
        bands: [[-10, 'Mild'], [-25, 'Typical for equities'], [-Infinity, 'Severe']],
        range: 'Mild > −10% · Typical for equities −10 to −25% · Severe < −25%',
    },
};
window.METRIC_RATINGS = METRIC_RATINGS;

// Rate one metric → { level, label, range }. level is good|ok|bad for rated
// metrics, neutral for descriptive ones, and low when history is too short to
// trust (a green earned on a few months of data is mostly noise).
function rateMetric(key, value, opts = {}) {
    const cfg = METRIC_RATINGS[key];
    const range = cfg ? cfg.range : '';
    const n = value == null ? NaN : Number(value);
    if (!cfg || Number.isNaN(n)) return { level: 'neutral', label: '', range };
    if (cfg.neutral) {
        const band = cfg.bands.find(b => n >= b[0]);
        return { level: 'neutral', label: band[1], range };
    }
    if (opts.lowConfidence) {
        const span = opts.months != null ? ` (${opts.months} mo)` : '';
        return { level: 'low', label: 'Low confidence' + span, range };
    }
    const band = cfg.bands.find(b => n >= b[0]);
    return { level: band[1], label: band[2], range };
}
window.rateMetric = rateMetric;

// One rated metric tile. `text` is the formatted value (caller formats), `help`
// the METRIC_HELP sentence; the band ranges are appended to the tooltip.
function metricTile({ key, label, value, text, help = '', sub = '', lowConfidence = false, months = null }) {
    const r = rateMetric(key, value, { lowConfidence, months });
    const shown = value == null || Number.isNaN(Number(value)) ? '—' : text;
    const tip = [help, r.range].filter(Boolean).join(' — ');
    return `
        <div class="pfm-metric pfm-metric-${r.level}">
            <div class="pfm-metric-label" data-bs-toggle="tooltip" data-bs-trigger="hover focus click" title="${esc(tip)}">${esc(label)}</div>
            <div class="pfm-metric-value">${esc(shown)}</div>
            ${r.label ? `<div class="pfm-metric-rating">${esc(r.label)}</div>` : ''}
            ${sub ? `<div class="pfm-metric-sub">${esc(sub)}</div>` : ''}
        </div>`;
}
window.metricTile = metricTile;

// LLM extraction returns "YYYY-MM-DDTHH:MM:SS" when a statement shows an
// execution time, but <input type="date"> silently renders any value that
// isn't a bare "YYYY-MM-DD" as blank — so the preview looked like the date was
// never extracted. Feed the input the date part only.
function txDateInputValue(d) {
    const m = /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(String(d || '').trim());
    return m ? m[1] : '';
}
window.txDateInputValue = txDateInputValue;

// Re-attach the extracted time on save (duplicate detection is time-aware, so
// it tells same-day trades apart) — but only while the user left the date as
// extracted; a hand-edited date no longer belongs to that time.
function mergeTxDateTime(inputDate, originalDate) {
    if (!inputDate) return '';
    const orig = String(originalDate || '').trim();
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/.exec(orig);
    return m && m[1] === inputDate ? `${inputDate}T${m[2]}` : inputDate;
}
window.mergeTxDateTime = mergeTxDateTime;

// Pure, DOM-free filter+sort for the dashboard Top Positions card (unit-tested
// in web_client/js/tests/). Drops zero/negative-quantity positions, filters by
// asset type, sorts by the chosen mode, then takes the top N.
function _topVal(h) { return parseFloat(h.total_value_eur || h.total_value || 0); }
function _topPct(h) { return parseFloat(h.pnl_pct || 0); }
function _topAmt(h) { return parseFloat(h.pnl_amount || 0); }
const TOP_POSITION_SORTS = {
    value:      (a, b) => _topVal(b) - _topVal(a),
    gain_pct:   (a, b) => _topPct(b) - _topPct(a),
    loss_pct:   (a, b) => _topPct(a) - _topPct(b),
    gain_total: (a, b) => _topAmt(b) - _topAmt(a),
    loss_total: (a, b) => _topAmt(a) - _topAmt(b),
};
function topPositions(holdings, opts) {
    const { n = 5, type = 'all', sort = 'value' } = opts || {};
    let list = (holdings || []).filter(h => parseFloat(h.quantity || 0) > 0);
    if (type && type !== 'all') {
        list = list.filter(h => (h.asset_type || 'other') === type);
    }
    list = list.slice().sort(TOP_POSITION_SORTS[sort] || TOP_POSITION_SORTS.value);
    if (n === 'all' || n == null) return list;
    return list.slice(0, Number(n));
}
window.topPositions = topPositions;

// Pure filter+sort for the shared sortable tables (unit-tested). `columns` is
// [{key, type:'text'|'num'|'date', filter?}]; `state` is {sort:{key,dir}, filters:{key:value}}.
// Blanks/missing always sort last; returns a new array (no mutation).
function applyTableState(rows, columns, state) {
    const byKey = Object.fromEntries((columns || []).map(c => [c.key, c]));
    let out = (rows || []).slice();
    const filters = (state && state.filters) || {};
    for (const [k, v] of Object.entries(filters)) {
        if (v && v !== 'all') out = out.filter(r => String(r[k] == null ? '' : r[k]) === String(v));
    }
    const s = state && state.sort;
    if (s && s.key && byKey[s.key]) {
        const type = byKey[s.key].type || 'text';
        const dir = s.dir === 'asc' ? 1 : -1;
        out.sort((a, b) => {
            const av = a[s.key], bv = b[s.key];
            const ab = av == null || av === '';
            const bb = bv == null || bv === '';
            if (ab && bb) return 0;
            if (ab) return 1;   // blanks last regardless of direction
            if (bb) return -1;
            let cmp;
            if (type === 'num') cmp = (parseFloat(av) || 0) - (parseFloat(bv) || 0);
            else if (type === 'date') cmp = String(av).localeCompare(String(bv));
            else cmp = String(av).toLowerCase().localeCompare(String(bv).toLowerCase());
            return cmp * dir;
        });
    }
    return out;
}
window.applyTableState = applyTableState;

// Per-table state accessor (seeds a default sort the first time).
function _tableState(prefsKey, columns) {
    if (!window.PREFS.tableState) window.PREFS.tableState = {};
    if (!window.PREFS.tableState[prefsKey]) {
        const first = (columns || []).find(c => c.sortable !== false && c.key);
        window.PREFS.tableState[prefsKey] = {
            sort: first ? { key: first.key, dir: (first.type === 'text' ? 'asc' : 'desc') } : null,
            filters: {},
        };
    }
    const st = window.PREFS.tableState[prefsKey];
    if (!st.filters) st.filters = {};
    return st;
}

// Enhance an existing <table> with clickable-header sort + a filter row.
// config: { table, columns, getRows, renderRows, prefsKey }
//  - columns: [{key, type, sortable?, filter?}] matched to <th data-key=...>
//  - getRows(): current data array  - renderRows(rows, tbody): fills tbody
// Returns { refresh() } — call after (re)loading data.
function makeSortableTable(config) {
    const { table, columns, getRows, renderRows, prefsKey } = config;
    if (!table) return { refresh() {} };
    const thead = table.querySelector('thead');
    const tbody = table.querySelector('tbody');
    const state = _tableState(prefsKey, columns);

    function updateIndicators() {
        thead.querySelectorAll('th[data-key]').forEach(th => {
            let arrow = th.querySelector('.pfm-sort-arrow');
            if (!arrow) {
                arrow = document.createElement('span');
                arrow.className = 'pfm-sort-arrow ms-1';
                th.appendChild(arrow);
            }
            const active = state.sort && state.sort.key === th.dataset.key;
            arrow.textContent = active ? (state.sort.dir === 'asc' ? '▲' : '▼') : '';
        });
    }

    function render() {
        renderRows(applyTableState(getRows(), columns, state), tbody);
        updateIndicators();
    }

    function populateFilters() {
        const rows = getRows() || [];
        thead.querySelectorAll('select[data-filter-key]').forEach(sel => {
            const key = sel.dataset.filterKey;
            const vals = [...new Set(rows.map(r => String(r[key] == null ? '' : r[key])).filter(Boolean))].sort();
            const cur = state.filters[key] || 'all';
            sel.innerHTML = '<option value="all">All</option>' +
                vals.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
            sel.value = [...sel.options].some(o => o.value === cur) ? cur : 'all';
        });
    }

    if (!table.dataset.sortWired) {
        table.dataset.sortWired = '1';
        // Header click → toggle/set sort.
        thead.querySelectorAll('th[data-key]').forEach(th => {
            th.style.cursor = 'pointer';
            th.classList.add('pfm-sortable-th');
            th.addEventListener('click', () => {
                const key = th.dataset.key;
                if (state.sort && state.sort.key === key) {
                    state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
                } else {
                    state.sort = { key, dir: (th.dataset.type === 'text' ? 'asc' : 'desc') };
                }
                savePrefs();
                render();
            });
        });
        // Build a second thead row of filter <select>s (one cell per column).
        const filterCols = (columns || []).filter(c => c.filter === 'select');
        if (filterCols.length) {
            const fr = document.createElement('tr');
            fr.className = 'pfm-filter-row';
            const headerCells = thead.querySelector('tr').children.length;
            for (let i = 0; i < headerCells; i++) {
                const cell = document.createElement('th');
                cell.className = 'py-1 fw-normal';
                const col = columns[i];
                if (col && col.filter === 'select') {
                    const sel = document.createElement('select');
                    sel.className = 'form-select form-select-sm';
                    sel.dataset.filterKey = col.key;
                    sel.addEventListener('change', () => {
                        state.filters[col.key] = sel.value;
                        savePrefs();
                        render();
                    });
                    cell.appendChild(sel);
                }
                fr.appendChild(cell);
            }
            thead.appendChild(fr);
        }
    }

    return {
        refresh() { populateFilters(); render(); },
    };
}
window.makeSortableTable = makeSortableTable;

// ---------------------------------------------------------------------------
// Shared chart helpers (dashboard + analytics hand-rolled SVG charts)
// ---------------------------------------------------------------------------
// Series colours are CSS custom properties (--viz-1..8, --viz-neutral in
// styles.css) so light/dark each get their own validated step. SVG
// presentation attributes can't read var(), so marks set them via style=.
const VIZ_SLOTS = 8;
function vizColor(i) { return `var(--viz-${(i % VIZ_SLOTS) + 1})`; }
// Resolved value of a CSS custom property — canvas (Chart.js) can't read var().
function cssVar(name, fallback = '#888') {
    try {
        return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
    } catch (e) { return fallback; }
}
window.cssVar = cssVar;

// Asset types keep the same colour everywhere (colour follows the entity,
// never its rank), so ETF is always blue whatever its share this month.
const VIZ_TYPE_COLOR = {
    etf: 'var(--viz-1)', stock: 'var(--viz-2)', mutual_fund: 'var(--viz-3)',
    bond: 'var(--viz-4)', crypto: 'var(--viz-7)', index: 'var(--viz-6)',
    commodity: 'var(--viz-5)', p2p: 'var(--viz-8)',
    cash: 'var(--viz-neutral)', other: 'var(--viz-other)',
};
function vizTypeColor(type) { return VIZ_TYPE_COLOR[type] || 'var(--viz-other)'; }

const VIZ_TYPE_LABEL = {
    etf: 'ETF', stock: 'Stock', mutual_fund: 'Mutual fund', bond: 'Bond',
    crypto: 'Crypto', index: 'Index fund', commodity: 'Commodity', p2p: 'P2P',
    cash: 'Cash', other: 'Other',
};
// Display name of a spending category. The stored name of the catch-all is
// the code 'uncategorized'; show it as a word. Display only: values, filters
// and API parameters keep the stored name.
function spCategoryLabel(name) {
    return String(name || '').toLowerCase() === 'uncategorized' ? 'Uncategorized' : (name == null ? '' : String(name));
}

function vizTypeLabel(type) {
    return VIZ_TYPE_LABEL[type] || String(type || 'other').replace(/_/g, ' ');
}

// ── Status chips and asset identity (UX round 4) ───────────────────────────
// A code or shouted word as sentence case: 'transfer_in' -> 'Transfer in',
// 'BUY' -> 'Buy'. Mixed-case input (a name) keeps its case apart from the
// first letter; acronyms ('DCA', 'ETF') need an explicit label map. Pure.
function sentenceCase(s) {
    const t = String(s == null ? '' : s).replace(/_/g, ' ').trim();
    if (!t) return '';
    const lower = t === t.toUpperCase() || t === t.toLowerCase() ? t.toLowerCase() : t;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
}
window.sentenceCase = sentenceCase;

// Plurals (UX round 6): the word for a count, never a "(s)" suffix. `many` is for
// irregular plurals ('entry' -> 'entries'); otherwise an "s" is added. Only
// exactly 1 (or -1) is singular, so 0 and 1.5 read "rows". Pure.
function pluralWord(n, one, many) {
    return Math.abs(Number(n)) === 1 ? one : (many || `${one}s`);
}
window.pluralWord = pluralWord;

// Pure: the count and its word, "1 row" / "3 rows".
function pluralize(n, one, many) {
    return `${n} ${pluralWord(n, one, many)}`;
}
window.pluralize = pluralize;

// Tone words accepted by pfmTag: the chip's own (good/bad/warn) and
// Bootstrap's (success/danger/warning). Anything else is a neutral chip.
const PFM_TAG_TONE = {
    good: 'pfm-chip-good', success: 'pfm-chip-good',
    bad: 'pfm-chip-bad', danger: 'pfm-chip-bad',
    warn: 'pfm-chip-warn', warning: 'pfm-chip-warn',
};
// Class list of a status tag (DESIGN.md, "The chip rule"). Pure.
function pfmTagClass(tone) {
    return 'badge pfm-chip pfm-tag' + (PFM_TAG_TONE[tone] ? ' ' + PFM_TAG_TONE[tone] : '');
}
window.pfmTagClass = pfmTagClass;

// A status tag: the text is escaped and kept as given (callers pass sentence
// case); extra is trusted attribute markup (' title="…"', already escaped)
// and iconCls an optional Bootstrap icon class. Pure.
function pfmTag(text, tone, extra, iconCls) {
    const icon = iconCls ? `<i class="bi ${iconCls} me-1" aria-hidden="true"></i>` : '';
    return `<span class="${pfmTagClass(tone)}"${extra || ''}>${icon}${esc(text)}</span>`;
}
window.pfmTag = pfmTag;

// Transaction types in sentence case ('interest' -> 'Interest'), never the
// shouted enum. Pure.
const TX_TYPE_LABEL = {
    buy: 'Buy', sell: 'Sell', dividend: 'Dividend', interest: 'Interest',
    split: 'Split', transfer_in: 'Transfer in', transfer_out: 'Transfer out',
};
function txTypeLabel(type) {
    const k = String(type || '').toLowerCase();
    return TX_TYPE_LABEL[k] || sentenceCase(type);
}
window.txTypeLabel = txTypeLabel;

// A transaction type as a neutral tag: buying or selling is neither good nor
// bad, so the word carries it and the chip stays grey. Pure.
function txTypeTag(type) {
    return type ? pfmTag(txTypeLabel(type)) : '';
}
window.txTypeTag = txTypeTag;

// Name first, identifier second: the asset's name in the body colour and
// weight 600, its ticker or ISIN muted after it. With opts.stack the
// identifier goes on its own line; with opts.trunc both stay on one line and
// the identifier gives way before the name does. A missing name shows the
// identifier alone as the primary text. Pure (returns escaped HTML).
function assetIdentityHtml(name, symbol, opts) {
    const o = opts || {};
    const n = String(name == null ? '' : name).trim();
    const s = String(symbol == null ? '' : symbol).trim();
    const primary = n || s || '—';
    const secondary = n && s && n.toUpperCase() !== s.toUpperCase() ? s : '';
    const cls = 'pfm-asset' + (o.stack ? ' pfm-asset-stack' : '') + (o.trunc ? ' pfm-asset-trunc' : '');
    const title = secondary ? `${primary} · ${secondary}` : primary;
    return `<span class="${cls}" title="${esc(title)}"><span class="pfm-asset-name">${esc(primary)}</span>`
        + (secondary ? `<span class="pfm-asset-id">${esc(secondary)}</span>` : '')
        + '</span>';
}
window.assetIdentityHtml = assetIdentityHtml;

// Whole-euro, locale-aware ("192.777 €" / "€192,777"). KPIs and legends
// don't need cents; the exact figure goes in the title/tooltip.
function fmtEurWhole(v) { return Fmt.money(parseFloat(v) || 0, 'EUR', 0); }
function fmtEurCents(v) { return Fmt.money(parseFloat(v) || 0, 'EUR', 2); }

// Sort [key, value] entries descending and fold everything past maxSlices
// into one "other" slice, so a donut never grows a 9th generated colour.
// Non-positive values can't be drawn as an arc and are returned separately.
function donutSlices(entries, maxSlices) {
    const max = maxSlices || 6;
    const pos = entries.filter(e => e[1] > 0).sort((a, b) => b[1] - a[1]);
    const nonPositive = entries.filter(e => !(e[1] > 0));
    if (pos.length <= max) return { slices: pos, nonPositive };
    const head = pos.slice(0, max - 1);
    const rest = pos.slice(max - 1);
    const otherVal = rest.reduce((s, e) => s + e[1], 0);
    return { slices: head.concat([['__other__', otherVal, rest.map(e => e[0])]]), nonPositive };
}

// Index of the value in the ascending array xs closest to x.
function nearestIndex(xs, x) {
    if (!xs.length) return -1;
    let lo = 0, hi = xs.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (xs[mid] <= x) lo = mid; else hi = mid;
    }
    return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
}

// One floating HTML tooltip shared by every chart (HTML rather than SVG
// text so it can't be clipped by the chart box and wraps naturally).
const chartTip = {
    el: null,
    ensure() {
        if (this.el) return this.el;
        this.el = document.createElement('div');
        this.el.className = 'pfm-chart-tip';
        this.el.setAttribute('role', 'tooltip');
        document.body.appendChild(this.el);
        return this.el;
    },
    show(html, clientX, clientY) {
        const el = this.ensure();
        el.innerHTML = html;
        el.style.display = 'block';
        const pad = 14;
        const w = el.offsetWidth, h = el.offsetHeight;
        let left = clientX + pad;
        let top = clientY + pad;
        if (left + w > window.innerWidth - 8) left = clientX - w - pad;
        if (top + h > window.innerHeight - 8) top = clientY - h - pad;
        el.style.left = Math.max(8, left) + 'px';
        el.style.top = Math.max(8, top) + 'px';
    },
    hide() { if (this.el) this.el.style.display = 'none'; },
};
window.chartTip = chartTip;

// Charts rendered as HTML strings can't attach listeners per mark, so any
// element carrying data-chart-tip (escaped chartTipHtml markup) gets the
// shared tooltip through one delegated listener.
if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('mousemove', (e) => {
        const el = e.target && e.target.closest ? e.target.closest('[data-chart-tip]') : null;
        if (el) chartTip.show(el.getAttribute('data-chart-tip'), e.clientX, e.clientY);
    });
    document.addEventListener('mouseout', (e) => {
        const el = e.target && e.target.closest ? e.target.closest('[data-chart-tip]') : null;
        if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) chartTip.hide();
    });
}

// Tooltip body: a title line plus [swatch] label ..... value rows.
function chartTipHtml(title, rows) {
    return `<div class="pfm-chart-tip-title">${esc(title)}</div>` + rows.map(r => `
        <div class="pfm-chart-tip-row">
            ${r.color ? `<span class="pfm-swatch${r.dashed ? ' pfm-swatch-line' : ''}" style="background:${r.color}${r.dashed ? ';height:2px;border-radius:0' : ''}"></span>` : '<span></span>'}
            <span class="pfm-chart-tip-label">${esc(r.label)}</span>
            <span class="pfm-chart-tip-value">${esc(r.value)}</span>
        </div>`).join('');
}

// Crosshair + tooltip for an SVG line/area chart whose viewBox width is W
// (rendered at width:100%). opts.xs: x position (viewBox units) of each
// point, ascending; opts.series: [{ y: i => viewBox y, color }] for the
// hover dots; opts.html(i): tooltip markup for point i.
function attachLineHover(svg, opts) {
    if (!svg || !opts.xs || !opts.xs.length) return;
    const NS = 'http://www.w3.org/2000/svg';
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('display', 'none');
    g.setAttribute('pointer-events', 'none');
    const line = document.createElementNS(NS, 'line');
    line.setAttribute('y1', opts.top);
    line.setAttribute('y2', opts.bottom);
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-opacity', '0.45');
    line.setAttribute('stroke-dasharray', '3 3');
    g.appendChild(line);
    const dots = (opts.series || []).map(s => {
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('r', '4.5');
        c.setAttribute('style', `fill:${s.color};stroke:var(--viz-surface);stroke-width:2`);
        g.appendChild(c);
        return c;
    });
    const overlay = document.createElementNS(NS, 'rect');
    overlay.setAttribute('x', opts.left);
    overlay.setAttribute('y', opts.top);
    overlay.setAttribute('width', Math.max(0, opts.right - opts.left));
    overlay.setAttribute('height', Math.max(0, opts.bottom - opts.top));
    overlay.setAttribute('fill', 'transparent');
    overlay.style.cursor = 'crosshair';
    svg.appendChild(g);
    svg.appendChild(overlay);

    const move = (clientX, clientY) => {
        const rect = svg.getBoundingClientRect();
        if (!rect.width) return;
        const vx = (clientX - rect.left) * (opts.W / rect.width);
        const i = nearestIndex(opts.xs, vx);
        if (i < 0) return;
        const x = opts.xs[i];
        line.setAttribute('x1', x);
        line.setAttribute('x2', x);
        (opts.series || []).forEach((s, k) => {
            const y = s.y(i);
            if (y == null || isNaN(y)) { dots[k].setAttribute('display', 'none'); return; }
            dots[k].removeAttribute('display');
            dots[k].setAttribute('cx', x);
            dots[k].setAttribute('cy', y);
        });
        g.removeAttribute('display');
        chartTip.show(opts.html(i), clientX, clientY);
    };
    const leave = () => { g.setAttribute('display', 'none'); chartTip.hide(); };
    overlay.addEventListener('mousemove', e => move(e.clientX, e.clientY));
    // Keyboard: the chart takes focus and ←/→ (Home/End) step through points.
    let kbIdx = opts.xs.length - 1;
    const showAt = (i) => {
        kbIdx = Math.max(0, Math.min(opts.xs.length - 1, i));
        const rect = svg.getBoundingClientRect();
        const px = rect.left + opts.xs[kbIdx] * (rect.width / opts.W);
        const y0 = (opts.series && opts.series[0]) ? opts.series[0].y(kbIdx) : opts.top;
        const py = rect.top + (y0 != null && !isNaN(y0) ? y0 : opts.top) * (rect.height / (svg.viewBox.baseVal.height || rect.height));
        move(px, py);
    };
    if (!svg.hasAttribute('tabindex')) svg.setAttribute('tabindex', '0');
    if (!svg.getAttribute('aria-label')) svg.setAttribute('aria-label', 'Chart');
    svg.setAttribute('aria-description', 'Use the left and right arrow keys to read values');
    const onFocus = () => showAt(kbIdx);
    const onKey = e => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (step) { e.preventDefault(); showAt(kbIdx + step); }
        else if (e.key === 'Home') { e.preventDefault(); showAt(0); }
        else if (e.key === 'End') { e.preventDefault(); showAt(opts.xs.length - 1); }
        else if (e.key === 'Escape') { leave(); }
    };
    // Some charts re-render into the same <svg>: drop the previous render's
    // keyboard listeners so they don't accumulate.
    if (svg._pfmKbCleanup) svg._pfmKbCleanup();
    svg.addEventListener('focus', onFocus);
    svg.addEventListener('blur', leave);
    svg.addEventListener('keydown', onKey);
    svg._pfmKbCleanup = () => {
        svg.removeEventListener('focus', onFocus);
        svg.removeEventListener('blur', leave);
        svg.removeEventListener('keydown', onKey);
    };
    overlay.addEventListener('mouseleave', leave);
    overlay.addEventListener('touchstart', e => { const t = e.touches[0]; if (t) move(t.clientX, t.clientY); }, { passive: true });
    overlay.addEventListener('touchmove', e => { const t = e.touches[0]; if (t) move(t.clientX, t.clientY); }, { passive: true });
    overlay.addEventListener('touchend', leave);
}

// Donut + value legend. items: [{ key, label, value, color, detail? }].
// opts: { centerLabel, centerValue, emptyHtml, footerHtml, onClick(key) }.
// Hovering a slice or its legend row highlights both and shows the exact
// amount and share; the legend doubles as the table view (label, €, %).
function renderDonut(container, items, opts) {
    const o = opts || {};
    const total = items.reduce((s, it) => s + it.value, 0);
    if (!items.length || total <= 0) {
        container.innerHTML = o.emptyHtml || '<p class="text-muted small mb-0">No data yet.</p>';
        return;
    }
    const R = 62, CX = 80, CY = 80, SW = 22;
    const CIRC = 2 * Math.PI * R;
    // 2px surface gap between segments (skipped for a single full ring).
    const GAP = items.length > 1 ? 2 : 0;
    let acc = 0;
    const arcs = items.map((it, i) => {
        const frac = it.value / total;
        const len = Math.max(0, frac * CIRC - GAP);
        const off = -acc * CIRC;
        acc += frac;
        return `<circle class="pfm-donut-arc" data-idx="${i}" cx="${CX}" cy="${CY}" r="${R}" fill="none"
                    style="stroke:${it.color};stroke-width:${SW}px"
                    stroke-dasharray="${len.toFixed(2)} ${(CIRC - len).toFixed(2)}"
                    stroke-dashoffset="${off.toFixed(2)}" transform="rotate(-90 ${CX} ${CY})"/>`;
    }).join('');
    const legend = items.map((it, i) => {
        const pct = (it.value / total) * 100;
        return `<div class="pfm-legend-row${o.onClick ? ' pfm-legend-clickable' : ''}" data-idx="${i}" tabindex="0"
                    role="${o.onClick ? 'button' : 'listitem'}" aria-label="${esc(`${it.label}: ${fmtEurWhole(it.value)}, ${pct.toFixed(1)}%`)}">
                <span class="pfm-swatch" style="background:${it.color}"></span>
                <span class="pfm-legend-label text-truncate" title="${esc(it.label)}">${esc(it.label)}</span>
                <span class="pfm-legend-value">${Fmt.amt(esc(fmtEurWhole(it.value)))}</span>
                <span class="pfm-legend-pct">${pct.toFixed(1)}%</span>
            </div>`;
    }).join('');
    // The donut draws in a 160-unit box shown at 150px on a phone, so its
    // centre label is 12 units: never under 11px on screen.
    container.innerHTML = `
        <div class="pfm-donut">
            <svg viewBox="0 0 160 160" class="pfm-donut-svg" role="img" aria-label="${esc(o.centerLabel || 'Breakdown')}">
                ${arcs}
                <text x="${CX}" y="${CY - 6}" text-anchor="middle" font-size="12" class="pfm-donut-center-label">${esc(o.centerLabel || 'Total')}</text>
                <text x="${CX}" y="${CY + 14}" text-anchor="middle" font-size="17" font-weight="700" class="pfm-donut-center-value pfm-amt">${esc(o.centerValue || _fmtEurShort(total))}</text>
            </svg>
            <div class="pfm-legend" role="list">${legend}${o.footerHtml || ''}</div>
        </div>`;

    const svg = container.querySelector('svg');
    const rows = container.querySelectorAll('.pfm-legend-row');
    const arcEls = container.querySelectorAll('.pfm-donut-arc');
    const highlight = idx => {
        arcEls.forEach(a => a.classList.toggle('pfm-dim', idx != null && a.dataset.idx !== String(idx)));
        rows.forEach(r => r.classList.toggle('pfm-dim', idx != null && r.dataset.idx !== String(idx)));
    };
    const tipFor = idx => {
        const it = items[idx];
        const pct = (it.value / total) * 100;
        const rowsHtml = [
            { color: it.color, label: 'Amount', value: fmtEurCents(it.value) },
            { label: 'Share', value: pct.toFixed(1) + '%' },
        ];
        if (it.detail) rowsHtml.push({ label: '', value: it.detail });
        return chartTipHtml(it.label, rowsHtml);
    };
    const wire = (el) => {
        const idx = parseInt(el.dataset.idx, 10);
        el.addEventListener('mouseenter', () => highlight(idx));
        el.addEventListener('mousemove', e => chartTip.show(tipFor(idx), e.clientX, e.clientY));
        el.addEventListener('mouseleave', () => { highlight(null); chartTip.hide(); });
        if (o.onClick) el.addEventListener('click', () => o.onClick(items[idx].key));
        // Keyboard: focusing a legend row does what hovering does, with the
        // tooltip anchored to the row instead of the pointer.
        if (el.classList.contains('pfm-legend-row')) {
            el.addEventListener('focus', () => {
                highlight(idx);
                const r = el.getBoundingClientRect();
                chartTip.show(tipFor(idx), r.right, r.top);
            });
            el.addEventListener('blur', () => { highlight(null); chartTip.hide(); });
            if (o.onClick) {
                el.addEventListener('keydown', e => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); o.onClick(items[idx].key); }
                });
            }
        }
    };
    arcEls.forEach(wire);
    rows.forEach(wire);
    if (svg) svg.addEventListener('mouseleave', () => { highlight(null); chartTip.hide(); });
}

// €214k / €1.2M for a donut centre — fits the hole at any magnitude.
// A negative centre (an overdrawn total) leads with the true minus.
function _fmtEurShort(v) {
    return fmtEurShortSigned(v, { m: 2, k: Math.abs(v) >= 1e4 ? 0 : 1 });
}

// Chart.js defaults for every Chart.js chart in the app: tooltips show all
// series at the hovered x instead of requiring a pixel-exact hit, and text
// uses the app font. Pies/doughnuts keep per-slice hover.
// Shared Chart.js tooltip for EUR series: "Spent: €1,234" in the same money
// format as the rest of the app (callbacks.label receives a tooltip item).
const chartEurTooltip = {
    label(item) {
        const name = item.dataset && item.dataset.label ? `${item.dataset.label}: ` : '';
        return ` ${name}${Fmt.money(item.raw, 'EUR', 0)}`;
    },
};
window.chartEurTooltip = chartEurTooltip;

// "2026-05" → "May 2026" (prose, selects, chart labels); short → "May ’26"
// for tight axes. Never "May 26", which reads as a day.
function monthKeyLabel(key, short) {
    return Fmt.month(String(key || ''), { short: !!short });
}
window.monthKeyLabel = monthKeyLabel;

function applyChartJsDefaults() {
    if (typeof Chart === 'undefined' || !Chart.defaults) return;
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily || Chart.defaults.font.family;
    Chart.defaults.interaction.mode = 'index';
    Chart.defaults.interaction.intersect = false;
    ['pie', 'doughnut', 'polarArea'].forEach(t => {
        if (Chart.overrides && Chart.overrides[t]) {
            Chart.overrides[t].interaction = { mode: 'nearest', intersect: true };
        }
    });
    // Chart.js ships light-mode greys (rgba(0,0,0,.1) grid, #666 text) that
    // all but vanish on the dark theme; follow the active theme instead.
    const dark = document.documentElement.getAttribute('data-bs-theme') === 'dark';
    Chart.defaults.color = dark ? 'rgba(222,226,230,0.75)' : 'rgba(33,37,41,0.7)';
    Chart.defaults.borderColor = dark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.08)';
    Chart.defaults.plugins.tooltip.padding = 10;
    Chart.defaults.plugins.tooltip.boxPadding = 4;
    Chart.defaults.plugins.tooltip.usePointStyle = true;
    // No entrance animation: a resize while it runs (the scrollbar appearing
    // as the page fills in) left the points at their pre-resize positions,
    // e.g. the Dashboard net-worth line squeezed into the left of its chart.
    Chart.defaults.animation = false;
    // Axis, legend and tooltip text: 12px, never under 11px (no chart sets
    // its own smaller tick font).
    Chart.defaults.font.size = 12;
}

/**
 * Pixel height for a chart drawn `width` px wide: width / ratio, kept between
 * `min` and `max`, so a chart keeps a readable shape from a phone to 2560px
 * instead of flattening to a thin strip at a fixed height.
 */
function chartHeightFor(width, opts) {
    const o = opts || {};
    const min = o.min || 180;
    const max = Math.max(min, o.max || 420);
    const ratio = o.ratio || 3;
    const w = Number(width);
    if (!Number.isFinite(w) || w <= 0) return min;
    return Math.round(Math.min(max, Math.max(min, w / ratio)));
}

/**
 * Where to put an SVG text label next to a marker at `x` so it stays inside
 * the plot (`right` is the plot's right edge): `gap` px right of the marker,
 * or flipped to end `gap` px left of it when the text would run past the
 * edge. The width is estimated from the text length (no DOM needed).
 * Returns {x, anchor} for the text's x and text-anchor.
 */
function svgLabelPlace(x, text, right, opts) {
    const o = opts || {};
    const gap = o.gap === undefined ? 4 : o.gap;
    // 11px: the smallest chart text (axis labels are never under 11px).
    const fontSize = o.fontSize || 11;
    const w = String(text || '').length * fontSize * 0.6;
    if (x + gap + w > right) return { x: x - gap, anchor: 'end' };
    return { x: x + gap, anchor: 'start' };
}

Object.assign(window, {
    vizColor, vizTypeColor, vizTypeLabel, spCategoryLabel, fmtEurWhole, fmtEurCents, donutSlices,
    nearestIndex, chartTipHtml, attachLineHover, renderDonut, applyChartJsDefaults, chartHeightFor,
    svgLabelPlace, assetLinks,
});

// Dashboard "Needs attention" strip: one slim line that summarises price
// alerts and action items as badges, instead of two full-width banners
// above the KPIs. Clicking a group opens its detail list below the strip;
// the × hides that group until its content changes (signature-keyed).
// slotId: 'dashAlerts' | 'dashActionItems' | 'dashNextEuro'. part = null
// hides the slot (opts.dismissed: because the user dismissed it).
// `settled` holds the slots whose loader has answered; until all three have,
// the strip shows its one-line skeleton (#dashAttnState).
const DASH_ATTN_SLOTS = ['dashAlerts', 'dashActionItems', 'dashNextEuro'];
const _dashAttn = { open: null, detail: {}, settled: new Set(), dismissed: new Set() };

// ── Dashboard: reserve the height a late element settled at last time ─────
// The strip, This week and the bridge fill in after the first paint; their
// final height depends on the data (one or two lines of groups, up to five
// rows). The height each settled at is kept per viewer and width band
// (localStorage, a convenience only) and reserved as min-height on the next
// load, so a returning visit does not move; a first visit reserves one line.

/** The storage key for an element's settled height at a viewport width (pure). */
function dashReserveKey(id, width) {
    return `pfmDashH:${id}:${Math.round((Number(width) || 0) / 160)}`;
}
window.dashReserveKey = dashReserveKey;

// Reserve the stored height of #id (once per page load, before data).
function dashReserveStart(id) {
    const el = document.getElementById(id);
    if (!el || el.dataset.reserved) return;
    let h = 0;
    try { h = Number(localStorage.getItem(dashReserveKey(id, window.innerWidth))) || 0; } catch (e) { h = 0; }
    el.dataset.reserved = '1';
    if (h > 0 && h < 1200) el.style.minHeight = h + 'px';
}
window.dashReserveStart = dashReserveStart;

// The element has its data: drop the reservation and remember the height.
function dashReserveEnd(id) {
    const el = document.getElementById(id);
    if (!el || el.dataset.reserved !== '1') return;
    el.dataset.reserved = 'done';
    el.style.minHeight = '';
    const h = el.offsetHeight;
    try {
        if (h > 0) localStorage.setItem(dashReserveKey(id, window.innerWidth), String(h));
        else localStorage.removeItem(dashReserveKey(id, window.innerWidth));
    } catch (e) { /* private mode */ }
}
window.dashReserveEnd = dashReserveEnd;

/**
 * What the strip's state slot shows (pure): 'loading' (a skeleton) until
 * every group has answered, then 'groups' when one is shown, else 'clear'
 * ("Nothing needs your attention") or 'clear-dismissed' when the user
 * dismissed a group that has not changed since.
 * s: {settled: n answered, total: n groups, shown: n shown, dismissed: n}.
 */
function dashAttnState(s) {
    const o = s || {};
    if ((o.settled || 0) < (o.total || 0)) return 'loading';
    if (o.shown) return 'groups';
    return o.dismissed ? 'clear-dismissed' : 'clear';
}
window.dashAttnState = dashAttnState;

// The words for the strip's all-clear states.
const DASH_ATTN_CLEAR = {
    clear: 'Nothing needs your attention.',
    'clear-dismissed': 'Nothing new since you dismissed it.',
};

// What each strip group is called in its control names, so the three
// toggle / dismiss pairs are told apart by a screen reader.
const DASH_ATTN_NAMES = {
    dashAlerts: ['price signal', 'price signals'],
    dashActionItems: ['action item', 'action items'],
    dashNextEuro: ['next euro', 'the next-euro suggestion'],
};

/** Accessible names for a strip group's toggle and dismiss button (pure). */
function dashAttnLabels(slotId, open) {
    const [one, many] = DASH_ATTN_NAMES[slotId] || ['group', 'this group'];
    return {
        toggle: `${open ? 'Hide' : 'Show'} ${one} details`,
        dismiss: `Dismiss ${many} until something changes`,
        dismissTip: `Hide ${many} until something changes; the group comes back by itself when there is something new.`,
    };
}
window.dashAttnLabels = dashAttnLabels;

function dashAttentionSet(slotId, part, opts) {
    const slot = document.getElementById(slotId);
    const wrap = document.getElementById('dashAttention');
    const detail = document.getElementById('dashAttentionDetail');
    if (!slot || !wrap || !detail) return;
    _dashAttn.settled.add(slotId);
    _dashAttn.dismissed.delete(slotId);
    // A group whose data failed carries its retry for "Retry all".
    if (part && part.failedRetry) slot.dataset.dashFailed = part.failedRetry;
    else delete slot.dataset.dashFailed;
    if (!part) {
        if (opts && opts.dismissed) _dashAttn.dismissed.add(slotId);
        slot.style.display = 'none';
        slot.innerHTML = '';
        delete _dashAttn.detail[slotId];
        if (_dashAttn.open === slotId) _dashAttn.open = null;
    } else {
        _dashAttn.detail[slotId] = part.detailHtml;
        slot.style.display = '';
        const names = dashAttnLabels(slotId, _dashAttn.open === slotId);
        slot.innerHTML = `
            <span class="pfm-attn-group">
                <button type="button" class="pfm-attn-toggle" aria-expanded="${_dashAttn.open === slotId}" title="${esc(names.toggle)}">
                    ${part.summaryHtml}
                    <i class="bi bi-chevron-${_dashAttn.open === slotId ? 'up' : 'down'} small" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn-close pfm-attn-dismiss" aria-label="${esc(names.dismiss)}" title="${esc(names.dismissTip)}"></button>
            </span>`;
        slot.querySelector('.pfm-attn-toggle').addEventListener('click', () => {
            _dashAttn.open = _dashAttn.open === slotId ? null : slotId;
            _dashAttentionRender();
        });
        slot.querySelector('.btn-close').addEventListener('click', () => {
            if (part.onDismiss) part.onDismiss();
            dashAttentionSet(slotId, null, { dismissed: true });
        });
    }
    _dashAttentionRender();
}

function _dashAttentionRender() {
    const wrap = document.getElementById('dashAttention');
    const bar = document.getElementById('dashAttentionBar');
    const detail = document.getElementById('dashAttentionDetail');
    if (!wrap || !detail) return;
    const shown = DASH_ATTN_SLOTS.filter(id => {
        const el = document.getElementById(id);
        return el && el.style.display !== 'none' && el.innerHTML.trim();
    }).length;
    // The strip always keeps its line: a skeleton while loading, the
    // groups, or the all-clear sentence (a vanished strip moved the page).
    const state = dashAttnState({
        settled: DASH_ATTN_SLOTS.filter(id => _dashAttn.settled.has(id)).length,
        total: DASH_ATTN_SLOTS.length, shown, dismissed: _dashAttn.dismissed.size,
    });
    const stateEl = document.getElementById('dashAttnState');
    if (stateEl && stateEl.dataset.state !== state) {
        stateEl.dataset.state = state;
        if (state === 'loading') {
            stateEl.innerHTML = '<span class="pfm-skel" aria-hidden="true"></span><span class="visually-hidden">Loading what needs attention…</span>';
        } else if (state === 'groups') {
            stateEl.innerHTML = '';
        } else {
            stateEl.innerHTML = `<span class="text-muted">${esc(DASH_ATTN_CLEAR[state])}</span>`;
        }
    }
    if (bar) bar.setAttribute('aria-busy', String(state === 'loading'));
    if (state !== 'loading') dashReserveEnd('dashAttention');
    wrap.style.display = '';
    const open = _dashAttn.open && _dashAttn.detail[_dashAttn.open];
    detail.style.display = open ? '' : 'none';
    detail.innerHTML = open || '';
    if (bar) bar.classList.toggle('has-open', !!open);
    DASH_ATTN_SLOTS.forEach(id => {
        const t = document.querySelector(`#${id} .pfm-attn-toggle`);
        if (!t) return;
        const isOpen = _dashAttn.open === id;
        t.setAttribute('aria-expanded', String(isOpen));
        t.setAttribute('title', dashAttnLabels(id, isOpen).toggle);
        const ic = t.querySelector('.bi-chevron-down, .bi-chevron-up');
        if (ic) ic.className = `bi bi-chevron-${isOpen ? 'up' : 'down'} small`;
    });
    // Research-icon clicks inside the alert detail open the research modal.
    if (!detail._wired) {
        detail._wired = true;
        detail.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-research-symbol]');
            if (btn && window.openResearchModal) {
                window.openResearchModal(btn.dataset.researchSymbol, btn.dataset.researchName || '');
            }
        });
    }
}
window.dashAttentionSet = dashAttentionSet;

// A strip group whose data did not load: it stays in the strip (a vanished
// group reads as "nothing needs attention") with an amber "didn't load"
// chip; its detail is the card error with Try again. Pure.
function dashAttnFailedPart(label, thing, err, retry) {
    return {
        summaryHtml: `<span>${esc(label)}</span><span class="badge pfm-chip pfm-chip-warn">didn't load</span>`,
        detailHtml: cardErrorHtml(thing, err, retry),
        onDismiss: () => {},
        failedRetry: typeof retry === 'string' ? retry : '',
    };
}
window.dashAttnFailedPart = dashAttnFailedPart;

/**
 * The data of one part of GET /dashboard/summary ({ok, error, data}), or a
 * throw with the part's reason, so a loader handles a failed part exactly
 * like a failed request of its own. Pure.
 */
function dashPartData(part) {
    if (part && part.ok) return part.data;
    const err = new Error((part && part.error) || 'missing from the dashboard summary');
    throw err;
}
window.dashPartData = dashPartData;

// A part as a promise (for loaders that await their sources).
function dashPartPromise(part) {
    return new Promise((resolve) => resolve(dashPartData(part)));
}
window.dashPartPromise = dashPartPromise;

// Price alerts part of the strip: price targets crossed + watchlist buy
// zones + stale price data. Loaded async so it never blocks the dashboard
// (watchlist check hits live prices). BUY/SELL/WATCH stay grouped into
// collapsible sections in the detail so ~45 targets don't make a wall.
// pre (from the Dashboard summary): {price_targets} part; the watchlist
// check is always its own call (it reads live quotes). Without pre (Try
// again) every source is fetched. Stale prices are not a strip group (UX
// round 8, "The attention rule"): the freshness chip in the page header
// says how old the prices are.
// "1 price signal" / "24 price signals": the strip's one price chip (pure).
function dashPriceSignalsText(n) {
    return `${n} price signal${n === 1 ? '' : 's'}`;
}
window.dashPriceSignalsText = dashPriceSignalsText;

async function loadDashboardAlerts(pre) {
    const researchLink = (symbol, name) =>
        `<button type="button" class="btn btn-link btn-sm p-0 ms-1 align-baseline" `
        + `data-research-symbol="${esc(symbol)}" data-research-name="${esc(name || '')}" `
        + `title="View research"><i class="bi bi-clipboard-data"></i></button>`;
    try {
        // Each source may fail on its own; the group then says which part is
        // missing instead of looking like "no signals".
        const failed = [];
        const soft = (p, name, fallback) => p.catch(e => { failed.push({ name, e }); return fallback; });
        const p = pre && typeof pre === 'object' ? pre : null;
        const [targets, watch] = await Promise.all([
            soft(p ? dashPartPromise(p.price_targets) : window.apiClient.getResearchAlerts(), 'price targets', { alerts: [] }),
            soft(window.apiClient.getWatchlistAlerts(), 'watchlist alerts', { alerts: [] }),
        ]);
        const buyItems = [], sellItems = [];
        (targets.alerts || []).forEach(a => {
            const cur = a.currency || 'EUR';
            // Position context: quantity, value, and P&L vs weighted-average cost.
            let posInfo = '';
            if (a.quantity > 0) {
                const pnl = a.unrealized_pnl || 0;
                const pnlCls = pnl >= 0 ? 'text-success' : 'text-danger';
                const pnlSign = pnl >= 0 ? '+' : '';
                const avgCostTxt = a.avg_price ? ` vs avg cost ${Fmt.money(a.avg_price, cur, 2)}` : '';
                posInfo = ` <span class="text-muted">— ${Fmt.num(a.quantity, 0, 4)} sh · ${Fmt.money(a.value, cur, 2)} `
                    + `(<span class="${pnlCls}">${pnlSign}${Fmt.money(pnl, cur, 2)}, ${pfmTrueMinus(pnlSign + Fmt.num(a.unrealized_pnl_pct || 0, 2, 2))}%${avgCostTxt}</span>)</span>`;
            } else {
                posInfo = ` <span class="text-muted">— not held</span>`;
            }
            const priceDateTxt = a.price_date ? ` <small class="text-muted">[${Fmt.date(a.price_date)}]</small>` : '';
            (a.triggers || []).forEach(t => {
                const buy = t.type === 'BUY';
                const li = `<li class="mb-1">${pfmTag(buy ? 'Buy' : 'Sell')} ${assetIdentityHtml(a.name, a.symbol)} at ${Fmt.money(t.price, cur, 2)} ${buy ? '≤ buy-below' : '≥ sell-above'} ${Fmt.money(t.threshold, cur, 2)}${posInfo}${priceDateTxt}${researchLink(a.symbol, a.name)}</li>`;
                (buy ? buyItems : sellItems).push(li);
            });
        });
        const watchItems = [];
        (watch.alerts || []).forEach(a => {
            const fetchedTxt = a.price_fetched_at ? ` <small class="text-muted">[${fmtFetchedAt(a.price_fetched_at)}]</small>` : '';
            watchItems.push(`<li class="mb-1">${pfmTag('Watch')} ${assetIdentityHtml(a.name, a.symbol)} at ${Fmt.num(a.price, 2, 2)} entered buy zone (≤ ${Fmt.num(a.buy_below, 2, 2)})${fetchedTxt}${researchLink(a.symbol, a.name)}</li>`);
        });
        const totalCount = buyItems.length + sellItems.length + watchItems.length;
        if (!totalCount && failed.length) {
            dashAttentionSet('dashAlerts', dashAttnFailedPart('Price signals', 'price signals', failed[0].e, 'loadDashboardAlerts'));
            return;
        }
        if (!totalCount) { dashAttentionSet('dashAlerts', null); return; }
        // Dismissal is keyed by the alert content so a *new* alert reappears even
        // after the user closed the previous set; the same set stays hidden.
        const sig = hashStr(buyItems.join('') + sellItems.join('') + watchItems.join(''));
        if (!failed.length && localStorage.getItem('pfmAlertsDismissed') === sig) {
            dashAttentionSet('dashAlerts', null, { dismissed: true }); return;
        }
        const section = (key, label, tone, list) => {
            if (!list.length) return '';
            const bodyId = `dashAlerts${key}Body`;
            return `
                <div class="mt-1">
                    <div class="d-flex align-items-center gap-2" role="button" data-bs-toggle="collapse" data-bs-target="#${bodyId}" aria-expanded="false">
                        ${pfmTag(`${label} (${list.length})`, tone)}
                        <i class="bi bi-chevron-down small"></i>
                    </div>
                    <div id="${bodyId}" class="collapse">
                        <ul class="list-unstyled mb-0 small mt-1">${list.join('')}</ul>
                    </div>
                </div>`;
        };
        // Buy and Sell chips are neutral (UX round 6, DESIGN.md "The chip
        // rule"): a price reaching a target is a fact, not good or bad news;
        // the word and the count carry it.
        // One count chip (UX round 10): the signals run to dozens and carry no
        // date of crossing, so the strip names how many there are and the
        // detail splits them into Buy, Sell and Watch.
        dashAttentionSet('dashAlerts', {
            summaryHtml: `<span class="badge pfm-chip">${esc(dashPriceSignalsText(totalCount))}</span>`
                + (failed.length ? '<span class="badge pfm-chip pfm-chip-warn">incomplete</span>' : ''),
            detailHtml: `
                <div class="fw-semibold mb-1">Price signals</div>
                ${failed.map(f => cardErrorHtml(f.name, f.e, 'loadDashboardAlerts')).join('')}
                ${section('Buy', 'Buy', '', buyItems)}
                ${section('Sell', 'Sell', '', sellItems)}
                ${section('Watch', 'Watch', '', watchItems)}
                <div class="small text-muted mt-2">Targets come from your research notes; review them on the <a href="#" data-page="research">Research</a> page.</div>`,
            onDismiss: () => localStorage.setItem('pfmAlertsDismissed', sig),
            failedRetry: failed.length ? 'loadDashboardAlerts' : '',
        });
    } catch (e) {
        dashAttentionSet('dashAlerts', dashAttnFailedPart('Price signals', 'price signals', e, 'loadDashboardAlerts'));
    }
}
window.loadDashboardAlerts = loadDashboardAlerts;

// Format a UTC ISO timestamp as "Xm ago" / "Xh ago" for alert freshness labels.
function fmtFetchedAt(iso) {
    if (!iso) return '';
    try {
        const mins = Math.round((Date.now() - new Date(iso)) / 60000);
        if (mins < 1) return 'just now';
        if (mins < 60) return `${mins}m ago`;
        return `${Math.round(mins / 60)}h ago`;
    } catch { return ''; }
}

// Tiny stable string hash (djb2) for keying dismissed-alert state.
function hashStr(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return String(h >>> 0);
}

// Human-friendly "x ago" for an age given in hours.
function relAge(hours) {
    if (hours == null) return 'never';
    if (hours < 1) return `${Math.round(hours * 60)}m ago`;
    if (hours < 48) return `${Math.round(hours)}h ago`;
    return `${Math.round(hours / 24)}d ago`;
}

// Price-data freshness chip in the dashboard header. External prices back the
// value & gain/loss figures, so we surface how recently they were refreshed and
// whether any held assets have gone stale. A quiet chip when fresh, amber
// when aging or stale, red when very old or never refreshed; the label always
// says how old.
// pre: the freshness part of the Dashboard summary (else fetched).
async function loadDataFreshness(pre) {
    const chip = document.getElementById('dataFreshness');
    if (!chip) return;
    let f;
    try {
        f = pre && typeof pre === 'object' ? dashPartData(pre) : await window.apiClient.getDataFreshness();
    } catch (e) {
        chip.style.display = 'none';
        return;
    }
    const ageH = f.refresh_age_hours;
    let tone = '';
    if (ageH == null || ageH > 48) tone = 'bad';
    else if (ageH > 30 || f.stale_count > 0) tone = 'warn';

    const asOf = f.prices_as_of ? Fmt.date(f.prices_as_of) : '—';
    let label = `Prices ${relAge(ageH)}`;
    if (f.stale_count > 0) label += ` · ${f.stale_count} stale`;

    const staleList = (f.stale || [])
        .map(s => {
            // Plain text (a title attribute set as a property): name first.
            const lbl = (s.name && s.name !== s.symbol) ? `${s.name} (${s.symbol})` : s.symbol;
            return s.age_days != null ? `${lbl}: ${s.age_days}d old` : `${lbl}: no price`;
        })
        .join('\n');
    const title = `Prices as of ${asOf}\nLast refreshed ${relAge(ageH)}`
        + `\n${f.checked} priced holding${f.checked === 1 ? '' : 's'}`
        + (staleList ? `\n\nStale / unpriced:\n${staleList}` : '');

    chip.className = `${pfmTagClass(tone)} rounded-pill`;
    chip.innerHTML = `<i class="bi bi-clock-history me-1"></i>${label}`;
    chip.title = title;
    chip.style.display = '';
}
window.loadDataFreshness = loadDataFreshness;

// Manual price-update trigger wired to the dashboard "Refresh prices" button.
// Calls POST /api/v1/analytics/trigger-price-update, then polls
// GET /api/v1/analytics/price-update-status every 4 s until the run completes,
// then reloads the freshness chip and the dashboard holdings data.
async function triggerPriceUpdate() {
    const btn = document.getElementById('refreshPricesBtn');
    const icon = document.getElementById('refreshPricesIcon');
    const label = document.getElementById('refreshPricesLabel');
    if (!btn) return;

    const setRunning = () => {
        btn.disabled = true;
        if (icon) { icon.className = 'spinner-border spinner-border-sm me-1'; }
        if (label) label.textContent = 'Updating…';
    };
    const setDone = (text) => {
        btn.disabled = false;
        if (icon) { icon.className = 'bi bi-graph-up-arrow me-1'; }
        if (label) label.textContent = text || 'Refresh prices';
    };

    setRunning();
    try {
        const resp = await fetch(window.apiClient.baseURL + '/api/v1/analytics/trigger-price-update', {
            method: 'POST',
            headers: { 'X-API-Key': window.apiClient.apiKey },
        });
        if (resp.status === 409) {
            // Already running — just wait for it
        } else if (!resp.ok) {
            console.error('trigger-price-update failed', resp.status);
            setDone('Refresh prices');
            return;
        }
    } catch (e) {
        console.error('trigger-price-update error', e);
        setDone('Refresh prices');
        return;
    }

    // Poll until the background thread finishes
    const poll = async () => {
        try {
            const r = await fetch(window.apiClient.baseURL + '/api/v1/analytics/price-update-status', {
                headers: { 'X-API-Key': window.apiClient.apiKey },
            });
            if (!r.ok) { setDone('Refresh prices'); return; }
            const s = await r.json();
            if (s.running) {
                setTimeout(poll, 4000);
            } else {
                // Reload freshness chip and dashboard data
                await loadDataFreshness();
                setDone('Refresh prices');
                // Trigger the dashboard data refresh if we're on the dashboard page
                const refreshBtn = document.getElementById('refreshTransactions');
                if (refreshBtn) refreshBtn.click();
            }
        } catch (e) {
            console.error('price-update-status error', e);
            setDone('Refresh prices');
        }
    };
    setTimeout(poll, 2000);
}
window.triggerPriceUpdate = triggerPriceUpdate;

// Generates and downloads the generic CSV import template as a file.
function downloadGenericTemplate() {
    const csv = [
        'date,symbol,name,type,quantity,price,currency,fees,asset_type,notes',
        '2024-01-15,AAPL,Apple Inc,buy,10,185.50,USD,1.00,stock,',
        '2024-01-20,BTC-EUR,Bitcoin,buy,0.5,40000,EUR,0,crypto,',
        '2024-02-01,AAPL,Apple Inc,dividend,10,0.24,USD,0,stock,Q1 2024 dividend',
        '2024-03-10,MSFT,Microsoft Corp,sell,5,420.00,USD,1.50,stock,',
    ].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'generic_import_template.csv';
    document.body.appendChild(a); a.click();
    document.body.removeChild(a); URL.revokeObjectURL(url);
}
window.downloadGenericTemplate = downloadGenericTemplate;

// Readable message from a parsed FastAPI error body: a string `detail`, or
// a 422 validation list joined by its `msg` fields; else `fallback`.
function apiErrorDetail(body, fallback = 'Request failed') {
    const detail = body && body.detail;
    if (typeof detail === 'string' && detail) return detail;
    if (Array.isArray(detail) && detail.length) {
        return detail.map(d => (d && d.msg ? String(d.msg).replace(/^Value error, /, '') : JSON.stringify(d))).join('; ');
    }
    return fallback;
}
window.apiErrorDetail = apiErrorDetail;

// Diagnostics page: price-data freshness + the daily update-run history.
// Surfaces *why* a price may be stale (no Yahoo data vs. just old) and what
// the cron actually did, so it isn't lost to stdout.
// Readable message from an error response body: FastAPI's {"detail": ...}
// (a string, or a list of validation errors), else the raw text.
function errorDetailFromBody(text, fallback = 'Request failed') {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return fallback;
    try {
        const detail = apiErrorDetail(JSON.parse(raw), null);
        if (detail) return detail;
    } catch (e) {
        // Not JSON: fall through to the raw text
    }
    return raw.length > 300 ? raw.slice(0, 300) + '…' : raw;
}
window.errorDetailFromBody = errorDetailFromBody;

// ── Errors and incomplete figures (UX round 7) ────────────────────────────
// One plain reason from anything a fetch can throw: FastAPI's {"detail": …}
// (also when the API client put the raw body in err.message), a network
// failure, a timeout, an HTML error page, or a bare "Failed to load …"
// fallback. Never JSON, never a stack. No final full stop. Pure.
// Pure: one plain reason per HTTP status, the same in every card and on the
// startup screen. '' for a status that has no wording of its own.
function pfmStatusReason(status) {
    const n = Number(status) || 0;
    if (n === 500) return 'the server hit an internal error';
    if (n === 502 || n === 503 || n === 504) return 'the server is not answering right now';
    if (n === 404) return 'the server does not know this request (not found)';
    if (n === 408) return 'the server took too long to answer';
    if (n >= 500) return `the server hit an error (${n})`;
    return '';
}
window.pfmStatusReason = pfmStatusReason;

// An Error for a failed response that keeps its HTTP status, so errText can
// word a 500 the same whether or not the API method read the body.
// A FastAPI 422 list as `message` keeps its per-field messages in
// e.fields ({field: message}) and reads as their sentences, never as
// "[object Object]".
function pfmHttpError(response, message) {
    let text = message;
    let fields = null;
    if (Array.isArray(message)) {
        fields = pfmFieldErrorsFromDetail(message);
        text = apiErrorDetail({ detail: message }, 'The server refused the values');
    } else if (message && typeof message === 'object') {
        text = apiErrorDetail(message, 'The server refused the request');
    }
    const e = new Error(text == null ? '' : String(text));
    if (response && response.status) e.status = response.status;
    if (fields && Object.keys(fields).length) e.fields = fields;
    return e;
}
window.pfmHttpError = pfmHttpError;

// A server-side connection failure, as Python libraries word it.
const PFM_CONNECTION_ERROR_RE = /HTTPS?ConnectionPool|Max retries exceeded|\[Errno -?\d+\]|Connection refused|NewConnectionError|APIConnectionError|ConnectError|Connection error|Cannot connect|Could not connect|Failed to establish a new connection|Name or service not known|Temporary failure in name resolution/i;
// Wording of the server's LLM failures: LLMError ("<Provider> (<model>)
// generate failed after 3 attempts: …") and the routers' "<what> failed: …".
const PFM_AI_ERROR_RE = /\b(LLM|AI|Anthropic|Claude|OpenAI|OpenRouter|Gemini|Ollama|model)\b|failed after \d+ attempts?|^(Chat|Category suggestion|Suggestion|Extraction|Report|Analysis[^:]*) failed\b/i;
const PFM_AI_UNREACHABLE = "the AI service isn't reachable right now. Nothing was changed";
const PFM_AI_FAILED = "the AI service could not answer right now. Nothing was changed";

function errText(err) {
    if (err == null) return 'unknown error';
    const status = (err && typeof err === 'object' && Number(err.status)) || 0;
    let msg = '';
    if (typeof err === 'string') msg = err;
    else if (err && err.detail != null) msg = apiErrorDetail({ detail: err.detail }, '');
    else if (err && err.message != null) msg = String(err.message);
    msg = msg.trim();
    // The raw response body as the message: '{"detail":"…"}'
    if (/^[{[]/.test(msg)) {
        try { msg = apiErrorDetail(JSON.parse(msg), '').trim(); } catch (e) { /* not JSON: keep it */ }
    }
    const name = err && typeof err === 'object' ? String(err.name || '') : '';
    if (name === 'AbortError' || /^(the operation|signal) (was|is) aborted|timed? ?out/i.test(msg)) {
        return 'the server took too long to answer';
    }
    if (/^(TypeError: )?(Failed to fetch|NetworkError|Load failed|Network request failed)/i.test(msg)) {
        return 'no connection to the server';
    }
    // The AI service (the LLM behind chat, suggestions, extraction): a
    // connection failure the server passed on ("HTTPConnectionPool(…) Max
    // retries exceeded … [Errno 111] Connection refused"), or the 502 an
    // LLM failure becomes. Plain words; it stays an error, and nothing was
    // written by the call that failed.
    const aiWords = PFM_AI_ERROR_RE.test(msg);
    if (PFM_CONNECTION_ERROR_RE.test(msg)) {
        return (aiWords || status === 502) ? PFM_AI_UNREACHABLE : 'a service the server needs is not reachable right now';
    }
    if (status === 502 && aiWords) return PFM_AI_FAILED;
    // An HTML error page from the proxy (nginx 502/504)
    if (/^<(!doctype|html)/i.test(msg)) return 'the server is not answering right now';
    if (/^Internal Server Error$/i.test(msg)) return pfmStatusReason(500);
    if (/^(Bad Gateway|Service Unavailable|Gateway Time-?out)$/i.test(msg)) return pfmStatusReason(503);
    if (/^Not Found$/i.test(msg)) return pfmStatusReason(404);
    // The API client's own fallback ("Failed to load net worth") repeats the
    // card's heading and says nothing about why: the status words it, the
    // same as a card that read the body.
    if (!msg || /^(Failed|Could not|Couldn't) (to )?(load|fetch)\b/i.test(msg)) {
        if (pfmStatusReason(status)) return pfmStatusReason(status);
        return status ? `the server answered with error ${status}` : 'the server returned an error';
    }
    msg = msg.replace(/[.\s]+$/, '');
    return msg.length > 200 ? msg.slice(0, 200) + '…' : msg;
}
window.errText = errText;

// errText as a sentence of its own (a status line, a chat bubble): capital
// first letter and a full stop. Pure.
function errSentence(err) {
    const t = errText(err);
    return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?…]$/.test(t) ? '' : '.');
}
window.errSentence = errSentence;

// Retry callbacks for error cards: a name of a window function, or an id
// registered here (a function passed to cardErrorHtml registers itself under
// its thing and source text, so a reload overwrites rather than piles up).
const _pfmRetryFns = {};
const _pfmRetryState = { id: null, until: 0 };
function pfmRegisterRetry(id, fn) {
    if (id && typeof fn === 'function') _pfmRetryFns[id] = fn;
    return id;
}
window.pfmRegisterRetry = pfmRegisterRetry;

// Run a registered retry (or a window function by name); false when unknown.
function pfmRunRetry(id) {
    const fn = _pfmRetryFns[id] || (typeof window[id] === 'function' ? window[id] : null);
    if (!fn) return false;
    try { Promise.resolve(fn()).catch(() => {}); } catch (err) { /* the card shows it */ }
    return true;
}
window.pfmRunRetry = pfmRunRetry;

// "Couldn't load <thing>: <reason>." plus a Try again button, the one card
// error format. retry: a window function name, a registered id, or a
// function. opts.alert true adds role="alert" (only for a failure the user
// just caused, such as a Try again click; the card that a retry re-renders
// with an error gets it by itself). opts.tag 'span' for inline spots;
// opts.verb replaces "load" ("run" → "Couldn't run the stress test").
function cardErrorHtml(thing, err, retry, opts) {
    const o = opts || {};
    let id = '';
    if (typeof retry === 'function') id = pfmRegisterRetry('r:' + thing + ':' + hashStr(String(retry)), retry);
    else if (retry) id = String(retry);
    const now = Date.now();
    const alert = o.alert || (id && _pfmRetryState.id === id && now < _pfmRetryState.until);
    const tag = o.tag === 'span' ? 'span' : 'div';
    const verb = o.verb || 'load';
    const btn = id
        ? ` <button type="button" class="btn btn-link btn-sm pfm-retry" data-pfm-retry="${esc(id)}" aria-label="Try again: ${esc(verb)} ${esc(thing)}">Try again</button>`
        : '';
    return `<${tag} class="pfm-card-error${o.className ? ' ' + esc(o.className) : ''}"${alert ? ' role="alert"' : ''}>`
        + '<i class="bi bi-exclamation-circle pfm-card-error-icon" aria-hidden="true"></i>'
        + `<span>Couldn't ${esc(verb)} ${esc(thing)}: ${esc(errText(err))}.</span>${btn}</${tag}>`;
}
window.cardErrorHtml = cardErrorHtml;

// The same inside a table body: one full-width row.
function cardErrorRowHtml(thing, err, retry, colspan, opts) {
    return `<tr><td colspan="${Number(colspan) || 1}" class="py-3 ps-3">${cardErrorHtml(thing, err, retry, opts)}</td></tr>`;
}
window.cardErrorRowHtml = cardErrorRowHtml;

// Try again buttons, by delegation (cards re-render their markup).
if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
    document.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('[data-pfm-retry]') : null;
        if (!btn) return;
        e.preventDefault();
        const id = btn.dataset.pfmRetry;
        const fn = _pfmRetryFns[id] || (typeof window[id] === 'function' ? window[id] : null);
        if (!fn) return;
        // A failure of this retry is announced (role="alert").
        _pfmRetryState.id = id;
        _pfmRetryState.until = Date.now() + 15000;
        btn.disabled = true;
        btn.textContent = 'Trying again…';
        const scope = pfmRetryScope(btn);
        try { Promise.resolve(fn()).catch(() => {}); } catch (err) { /* the card shows it */ }
        pfmRefocusAfterRetry(btn, scope);
    });
}

// The card (or block) a Try again button belongs to: where focus goes back
// after the card re-renders.
function pfmRetryScope(btn) {
    if (!btn || !btn.closest) return null;
    return btn.closest('.card, .pfm-kpi-row, .dash-block, .modal-content, [data-pfm-retry-scope]')
        || btn.closest('section, main');
}
window.pfmRetryScope = pfmRetryScope;

// Pure on a DOM subtree: where focus goes in a card that re-rendered after
// Try again: its new Try again button when it failed again, else its heading
// (made focusable with tabindex -1), else its first control.
function pfmRetryFocusTarget(scope) {
    if (!scope || !scope.querySelector) return null;
    const again = scope.querySelector('[data-pfm-retry]:not([disabled])');
    if (again) return again;
    const head = scope.querySelector('.card-header, h1, h2, h3, h4, .dash-section-label');
    if (head) {
        if (!head.hasAttribute('tabindex')) head.setAttribute('tabindex', '-1');
        return head;
    }
    const control = scope.querySelector('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex="0"]');
    if (control) return control;
    if (!scope.hasAttribute('tabindex')) scope.setAttribute('tabindex', '-1');
    return scope;
}
window.pfmRetryFocusTarget = pfmRetryFocusTarget;

// The retried card replaces its markup, the focused button with it, and the
// browser drops focus to <body>. Watch for that (the loaders do not all
// return their render promise) and put focus back in the card, unless the
// user has moved on. Gives up after 15 s.
function pfmRefocusAfterRetry(btn, scope) {
    if (!scope || typeof setInterval !== 'function') return;
    const started = Date.now();
    const lost = () => {
        const a = document.activeElement;
        return !a || a === document.body || a === btn || !a.isConnected;
    };
    const timer = setInterval(() => {
        const gone = !btn.isConnected || btn.dataset.pfmRetry == null;
        if (!gone && Date.now() - started < 15000) return;
        clearInterval(timer);
        if (!gone || !lost() || !scope.isConnected) return;
        const target = pfmRetryFocusTarget(scope);
        if (target && target.focus) {
            try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
        }
    }, 100);
}

// A figure built from several sources: parts = [{name, value, ok}]. The sum
// of the parts that loaded, complete only when every part loaded, and the
// names of the missing ones (to say what is missing). Pure.
function composeFigure(parts) {
    const list = Array.isArray(parts) ? parts : [];
    const missing = [];
    let value = 0;
    list.forEach(p => {
        if (!p || !p.ok) { if (p && p.name) missing.push(p.name); return; }
        const v = parseFloat(p.value);
        if (Number.isFinite(v)) value += v;
    });
    return { value, complete: missing.length === 0 && list.length > 0, missing };
}
window.composeFigure = composeFigure;

// "a", "a and b", "a, b and c". Pure.
function pfmJoinAnd(list) {
    const a = (list || []).filter(Boolean);
    if (a.length <= 1) return a.join('');
    return a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
}
window.pfmJoinAnd = pfmJoinAnd;

// The amber "incomplete" marker for a figure with missing parts: a chip with
// the missing sources in its tooltip (and in its accessible name). Pure.
// The tile has no retry of its own: the tooltip points to the page's Refresh
// button (opts.hint replaces it where a card has its own Try again).
function incompleteChipHtml(missing, what, opts) {
    const names = pfmJoinAnd(missing || []);
    const hint = (opts && opts.hint) || 'Use Refresh at the top of the page to load it again.';
    const tip = `${what ? what + ' is incomplete: ' : 'Incomplete: '}${names || 'part of the data'} did not load. ${hint}`;
    return `<span class="badge pfm-chip pfm-chip-warn pfm-incomplete" tabindex="0" data-bs-toggle="tooltip" data-bs-trigger="hover focus click" title="${esc(tip)}" aria-label="${esc(tip)}">incomplete</span>`;
}
window.incompleteChipHtml = incompleteChipHtml;

// App start: API calls wait until the stored key is accepted (or a login
// succeeded). pfmWhenReady(fn) runs fn then, or now when already started;
// pfmMarkReady() is called once the app enters (authManager.showDashboard).
const _pfmReadyQueue = [];
function pfmWhenReady(fn) {
    if (typeof fn !== 'function') return;
    if (window.__pfmReady) { fn(); return; }
    _pfmReadyQueue.push(fn);
}
window.pfmWhenReady = pfmWhenReady;
function pfmMarkReady() {
    if (window.__pfmReady) return;
    window.__pfmReady = true;
    _pfmReadyQueue.splice(0).forEach(fn => {
        try { fn(); } catch (e) { console.error('Deferred setup failed:', e); }
    });
}
window.pfmMarkReady = pfmMarkReady;

// One app_logs row → badge class, headline and extra lines for the Logs tab.
// LLM calls read as "Gemini generate (model) — failed, 3 attempts, 5210 ms".
function logEntrySummary(entry) {
    const d = (entry && entry.details) || {};
    const level = String((entry && entry.level) || 'INFO').toUpperCase();
    const badge = pfmTagClass((level === 'ERROR' || level === 'CRITICAL') ? 'bad'
        : level === 'WARNING' ? 'warn' : '');
    let text = (entry && entry.message) || '';
    if (entry && entry.event === 'llm.call') {
        const attempts = d.attempts || 1;
        text = `${d.provider || 'LLM'} ${d.operation || 'call'} (${d.model || '?'}) — `
            + `${d.outcome || '?'}, ${attempts} attempt${attempts === 1 ? '' : 's'}`
            + (d.duration_ms != null ? `, ${d.duration_ms} ms` : '');
    }
    let extra = Array.isArray(d.errors) ? d.errors.slice() : [];
    if (!extra.length && d.exception) extra = [d.exception];
    return { level, badge, text, extra };
}
window.logEntrySummary = logEntrySummary;

async function loadLogsTab() {
    const body = document.getElementById('diagLogBody');
    const filter = document.getElementById('diagLogFilter');
    if (!body) return;
    if (filter && !filter._wired) {
        filter._wired = true;
        filter.addEventListener('change', () => loadLogsTab());
    }
    const mode = filter ? filter.value : 'problems';
    const params = mode === 'llm' ? { event: 'llm.call' }
        : mode === 'problems' ? { level: 'WARNING' } : {};
    body.innerHTML = '<tr><td colspan="4" class="text-muted small p-3"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';
    let items;
    try {
        items = (await window.apiClient.getLogs(params)).items || [];
    } catch (e) {
        body.innerHTML = cardErrorRowHtml('the log', e, 'loadLogsTab', 4);
        return;
    }
    if (!items.length) {
        body.innerHTML = '<tr><td colspan="4" class="text-muted small p-3">Nothing logged for this filter in the last 30 days.</td></tr>';
        return;
    }
    body.innerHTML = items.map(entry => {
        const s = logEntrySummary(entry);
        const when = entry.created_at ? Fmt.date(String(entry.created_at).replace(' ', 'T').slice(0, 16)) : '';
        const source = String(entry.source || '').replace(/^portf_(manager|server)\./, '');
        const extra = s.extra.length
            ? `<details class="small text-muted mt-1"><summary>${s.extra.length} error${s.extra.length === 1 ? '' : 's'}</summary>`
              + s.extra.map(x => `<div class="font-monospace text-break">${esc(x)}</div>`).join('') + '</details>'
            : '';
        return `<tr><td class="small text-nowrap">${esc(when)}</td>`
            + `<td><span class="${s.badge}">${esc(sentenceCase(s.level))}</span></td>`
            + `<td class="small text-muted">${esc(source)}</td>`
            + `<td class="small">${esc(s.text)}${extra}</td></tr>`;
    }).join('');
}
window.loadLogsTab = loadLogsTab;

// ── Follow-up state shared with the server (services/action_item_acks.py) ────
// A finding (action item, duplicate pair, suspicious row) can be *checked* or
// *snoozed*; the record lives in app_settings so every device, the AI chat and
// the MCP tools agree. These helpers are pure and mirror ack_is_active().

// Local calendar day as YYYY-MM-DD (toISOString would shift the date past
// midnight for anyone east of UTC).
function localIsoDay(d) {
    const dt = d ? new Date(d) : new Date();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${dt.getFullYear()}-${m}-${day}`;
}
window.localIsoDay = localIsoDay;

function ackIsActive(ack, today) {
    if (!ack) return false;
    if (ack.status === 'checked') return true;
    if (ack.status === 'snoozed' && ack.until) {
        const todayStr = typeof today === 'string' ? today.slice(0, 10) : localIsoDay(today);
        return String(ack.until).slice(0, 10) >= todayStr;
    }
    return false;
}
window.ackIsActive = ackIsActive;

function activeAckIds(acks, today) {
    return Object.keys(acks || {}).filter(id => ackIsActive(acks[id], today));
}
window.activeAckIds = activeAckIds;

function findingStatus(acks, id, today) {
    const ack = (acks || {})[id];
    return ackIsActive(ack, today) ? ack.status : 'open';
}
window.findingStatus = findingStatus;

// Attach {status, ack} to every item (server items already carry them for
// ?status=all; the Net Worth checklist items are computed client-side).
function annotateActionItems(items, acks, today) {
    return (items || []).map(i => {
        const ack = (acks || {})[i.id] || null;
        return Object.assign({}, i, { ack, status: ackIsActive(ack, today) ? ack.status : 'open' });
    });
}
window.annotateActionItems = annotateActionItems;

function filterActionItems(items, opts) {
    const o = opts || {};
    const sev = o.severity || 'all';
    return (items || []).filter(i =>
        (o.showResolved || i.status === 'open') && (sev === 'all' || i.severity === sev));
}
window.filterActionItems = filterActionItems;

// "checked 20 Oct 2026 · note" / "snoozed until 15 Nov 2026"
function ackLabel(ack) {
    if (!ack) return '';
    if (ack.status === 'snoozed') return `snoozed until ${ack.until ? Fmt.date(ack.until) : '?'}`;
    const when = ack.at ? Fmt.date(String(ack.at).slice(0, 10)) : '';
    return `checked${when ? ' ' + when : ''}`;
}
window.ackLabel = ackLabel;

// Writes one follow-up record and returns the stored ack (null once reopened).
async function setFindingStatus(id, status, opts) {
    const o = opts || {};
    const resp = await window.apiClient.setActionItemStatus({ id, status, note: o.note, days: o.days, until: o.until });
    return resp.ack || null;
}
window.setFindingStatus = setFindingStatus;

// One-shot move of the pre-2026-10-24 browser-only dismissals to the server,
// so nothing already waved away reappears. Idempotent: a failed call leaves
// the keys in place for the next page load.
let _dismissMigration = null;
function migrateLocalDismissals() {
    if (_dismissMigration) return _dismissMigration;
    _dismissMigration = (async () => {
        const todo = [];
        try {
            JSON.parse(localStorage.getItem('pfmDismissedActionItems') || '[]')
                .forEach(i => { if (i && i.id) todo.push({ id: i.id, at: i.dismissed_at }); });
            JSON.parse(localStorage.getItem('pfmDismissedIssues') || '[]')
                .forEach(i => { if (i && i.key) todo.push({ id: 'dq:' + i.key, at: i.dismissed_at }); });
        } catch (e) {
            // Corrupt JSON: nothing worth migrating.
        }
        if (!todo.length) return;
        for (const t of todo) {
            try {
                await setFindingStatus(t.id, 'checked', {
                    note: `Dismissed in this browser${t.at ? ' on ' + String(t.at).slice(0, 10) : ''} (migrated)`,
                });
            } catch (e) {
                _dismissMigration = null;
                return;
            }
        }
        localStorage.removeItem('pfmDismissedActionItems');
        localStorage.removeItem('pfmDismissedIssues');
    })();
    return _dismissMigration;
}
window.migrateLocalDismissals = migrateLocalDismissals;

// ── Chat hand-offs: the opening message of an "Ask AI" thread ───────────────
const ACTIONITEM_CATEGORY_NAMES = {
    import: 'Broker Imports', data_quality: 'Data quality', errors: 'Errors',
    goals: 'Goals', watchlist: 'Price Alerts', networth: 'Net Worth',
    spending: 'Spending', budget: 'Budget', exposure: 'Fund Exposure',
    retirement: 'Retirement', allocate: 'Allocation', forecast: 'Wealth Plan',
    decisions: 'Decisions',
};
window.ACTIONITEM_CATEGORY_NAMES = ACTIONITEM_CATEGORY_NAMES;

function actionItemChatPrompt(item) {
    const i = item || {};
    const lines = [
        'Help me follow up on this action item from my Portfolio Manager:',
        `- Id: ${i.id}`,
        `- Severity: ${i.severity} · Category: ${ACTIONITEM_CATEGORY_NAMES[i.category] || i.category}`,
        `- ${i.title}`,
    ];
    if (i.detail) lines.push(`- Detail: ${i.detail}`);
    if (i.ack && i.ack.note) lines.push(`- My earlier note: ${i.ack.note}`);
    lines.push('',
        'Use get_action_items, get_diagnostics and the portfolio tools to look at the underlying data, '
        + 'explain what is going on and what I should do. If it turns out to be fine, offer to mark it '
        + 'checked with a short note (set_action_item_status) — ask before you do.');
    return lines.join('\n');
}
window.actionItemChatPrompt = actionItemChatPrompt;

function actionItemsChatPrompt(items) {
    const open = (items || []).filter(i => i.status === 'open' || i.status == null);
    if (!open.length) {
        return 'My Action Items list is empty. Call get_action_items and get_diagnostics to confirm nothing '
            + 'needs attention, then tell me the one thing most worth doing next.';
    }
    const lines = [`I have ${open.length} open action item${open.length === 1 ? '' : 's'}. Help me work through them in order of importance:`];
    open.slice(0, 20).forEach((i, n) => {
        lines.push(`${n + 1}. [${i.severity}] ${i.title}${i.detail ? ' — ' + i.detail : ''} (id ${i.id})`);
    });
    if (open.length > 20) lines.push(`… and ${open.length - 20} more (call get_action_items for the full list).`);
    lines.push('', 'For each one say whether it needs action, what exactly to do, or whether it can be marked checked. '
        + 'Ask before calling set_action_item_status.');
    return lines.join('\n');
}
window.actionItemsChatPrompt = actionItemsChatPrompt;

// kind: 'dup' | 'susp' | 'stale'
// Pure: the "Broker says" cell of a reconciliation row: the broker's own
// cash figure and its date, with Edit / Clear controls (Clear only for a
// figure typed here; an Account API figure comes from the provider).
function dqBrokerCashHtml(p) {
    const pid = esc(p.portfolio_id);
    const name = esc(p.portfolio_name || '');
    // A bank account's balance comes from its statements, not this check.
    if (p.account_type === 'bank') return '<span class="text-muted">—</span>';
    if (p.actual_cash == null) {
        return `<button type="button" class="btn btn-outline-secondary btn-sm dq-cash-edit" data-pid="${pid}" title="Add the cash balance your broker shows" aria-label="Add broker cash for ${name}"><i class="bi bi-plus-lg"></i><span class="d-none d-md-inline ms-1">Add</span></button>`;
    }
    const manual = p.actual_cash_source === 'manual';
    const cur = p.actual_cash_currency || 'EUR';
    const native = cur !== 'EUR'
        ? `<div class="small text-muted">${Fmt.amt(Fmt.money(p.actual_cash, 'EUR'))}</div>` : '';
    const src = manual ? 'typed in' : 'Account API';
    const clear = manual
        ? `<button type="button" class="btn btn-outline-secondary btn-sm dq-cash-clear" data-pid="${pid}" title="Clear" aria-label="Clear broker cash for ${name}"><i class="bi bi-x-lg"></i></button>` : '';
    return `<div class="font-monospace">${Fmt.amt(Fmt.money(p.actual_cash_amount, cur))}</div>${native}`
        + `<div class="small text-muted">on ${esc(Fmt.date(p.actual_cash_as_of))} · ${src}</div>`
        + `<div class="btn-group btn-group-sm mt-1"><button type="button" class="btn btn-outline-secondary btn-sm dq-cash-edit" data-pid="${pid}" title="${manual ? 'Edit' : 'Type a newer figure'}" aria-label="Edit broker cash for ${name}"><i class="bi bi-pencil"></i></button>${clear}</div>`;
}
window.dqBrokerCashHtml = dqBrokerCashHtml;

// Pure: the "Gap" cell (implied − broker, EUR). Over the threshold it is
// coloured and says so in words; a broker figure older than the latest trade
// says that instead of alarming. A checked finding reads neutral.
function dqCashGapHtml(p, status) {
    if (p.cash_gap == null) return '<span class="text-muted">—</span>';
    const over = !!p.cash_gap_over;
    const open = (status || 'open') === 'open';
    let cls = '';
    if (over && open) cls = p.cash_figure_stale ? 'text-warning-emphasis' : 'text-danger fw-semibold';
    const label = !over
        ? `within ${Fmt.money(p.cash_gap_threshold, 'EUR', 0)}`
        : p.cash_figure_stale
            ? `over ${Fmt.money(p.cash_gap_threshold, 'EUR', 0)}; cash figure dated ${Fmt.date(p.actual_cash_as_of)}, trades since then`
            : `over ${Fmt.money(p.cash_gap_threshold, 'EUR', 0)}`;
    return `<div class="font-monospace ${cls}">${Fmt.amt(Fmt.money(p.cash_gap, 'EUR'))}</div>`
        + `<div class="small text-muted">${esc(label)}</div>`;
}
window.dqCashGapHtml = dqCashGapHtml;

function dqFindingChatPrompt(kind, f) {
    const tx = t => `#${t.id} ${Fmt.date(t.date)} ${t.type} ${Fmt.num(t.quantity, 0, 4)} @ ${Fmt.num(t.price, 0, 4)}`;
    if (kind === 'dup') {
        return [
            `Possible duplicate transactions (${String(f.label || '').toUpperCase()}) in ${f.tx_a.portfolio} for ${f.tx_a.asset}${f.tx_a.asset_name ? ' (' + f.tx_a.asset_name + ')' : ''}:`,
            `- ${tx(f.tx_a)}`,
            `- ${tx(f.tx_b)}`,
            `Finding id: dq:${f.key}`,
            '',
            `Use get_transactions(symbol="${f.tx_a.asset}") to see the surrounding history and judge whether these are the same trade imported twice or two real fills. `
            + 'If one should be deleted, tell me which and why; if both are legitimate, offer to mark the finding checked with a note (set_action_item_status).',
        ].join('\n');
    }
    if (kind === 'cash') {
        return [
            `Broker cash gap in ${f.portfolio_name}: the ledger implies ${Fmt.money(f.implied_cash, 'EUR')} of cash, the broker reported ${Fmt.money(f.actual_cash, 'EUR')} on ${f.actual_as_of} (gap ${Fmt.money(f.gap, 'EUR')}, threshold ${Fmt.money(f.threshold, 'EUR')}).${f.stale ? ' The broker figure is older than the latest trade.' : ''}`,
            `Finding id: dq:${f.key}`,
            '',
            'Use get_transactions and the bookings of this portfolio to find what the ledger misses or double counts (missing deposits, fees, a foreign trade counted as euros). '
            + 'Tell me what to fix, or offer to mark it checked with a note (set_action_item_status).',
        ].join('\n');
    }
    if (kind === 'susp') {
        return [
            `Suspicious transaction pattern (${f.severity}) on ${f.asset}${f.asset_name ? ' (' + f.asset_name + ')' : ''}: ${f.description}`,
            `- Date ${f.date}, type ${f.type}${f.transaction_id ? `, transaction #${f.transaction_id}` : ''}`,
            `Finding id: dq:${f.key}`,
            '',
            `Use get_transactions(symbol="${f.asset}") and asset_details to check whether this is a data error (wrong units, missing buy, GBX/GBP) or expected. `
            + 'Tell me what to fix, or offer to mark it checked with a note (set_action_item_status).',
        ].join('\n');
    }
    return [
        `The price for ${f.name || f.symbol} (${f.symbol}) is ${f.reason}${f.age_days != null ? `: last price ${f.price_date}, ${f.age_days} days old` : ''}.`,
        '',
        'Use get_diagnostics, asset_details and get_quote to work out why (delisted, wrong ticker, no Yahoo data, auto-price off) and what I should do about it.',
    ].join('\n');
}
window.dqFindingChatPrompt = dqFindingChatPrompt;

// ── Diagnostics overview ────────────────────────────────────────────────────
// Parses the app_logs UTC timestamp; a bare "YYYY-MM-DDTHH:MM:SS" would be
// read as local time otherwise.
function utcDate(s) {
    const str = String(s || '');
    if (!str) return null;
    const hasZone = /([zZ]|[+-]\d\d:?\d\d)$/.test(str);
    const d = new Date(hasZone ? str : str.replace(' ', 'T') + 'Z');
    return isNaN(d.getTime()) ? null : d;
}
window.utcDate = utcDate;

// state: {fresh, runs, dups, susp, logs, acks}; now: Date (injectable).
// Returns {chips: [{key, tab, tone, label, value}], badges: {price, dq, logs}}.
function diagOverviewModel(state, now) {
    const s = state || {};
    const nowDt = now ? new Date(now) : new Date();
    const chips = [];
    const badges = { price: 0, dq: 0, logs: 0 };

    const fresh = s.fresh;
    if (fresh) {
        const ageH = fresh.refresh_age_hours;
        let tone = 'success', label = 'Prices fresh';
        if (ageH == null || ageH > 48) { tone = 'danger'; label = 'Prices very stale'; }
        else if (ageH > 30 || fresh.stale_count > 0) { tone = 'warning'; label = 'Prices aging'; }
        chips.push({ key: 'prices', tab: 'price', tone, label,
            value: `${relAge(ageH)}${fresh.stale_count ? ` · ${fresh.stale_count} stale` : ''}` });
        badges.price += fresh.stale_count || 0;
    } else {
        chips.push({ key: 'prices', tab: 'price', tone: 'secondary', label: 'Prices', value: 'unavailable' });
    }

    const run = (s.runs || [])[0];
    if (run) {
        const errs = run.error_count || 0;
        const when = run.finished_at ? Fmt.date(String(run.finished_at).replace(' ', 'T')) : '—';
        chips.push({ key: 'run', tab: 'price', tone: errs ? 'danger' : 'success', label: 'Last price update',
            value: `${when} · ${run.updated_count} updated${errs ? ` · ${errs} failed` : ''}` });
        badges.price += errs;
    } else {
        chips.push({ key: 'run', tab: 'price', tone: 'secondary', label: 'Last price update', value: 'no runs yet' });
    }

    const acks = s.acks || {};
    const dups = s.dups || [];
    const susp = s.susp || [];
    const openDups = dups.filter(d => findingStatus(acks, 'dq:' + d.key, nowDt) === 'open');
    const openSusp = susp.filter(i => findingStatus(acks, 'dq:' + i.key, nowDt) === 'open');
    const cash = s.cash || [];
    const openCash = cash.filter(c => findingStatus(acks, 'dq:' + c.key, nowDt) === 'open');
    const dqOpen = openDups.length + openSusp.length + openCash.length;
    const dqChecked = dups.length + susp.length + cash.length - dqOpen;
    const serious = openDups.some(d => d.label === 'likely') || openSusp.some(i => i.severity === 'warning')
        || openCash.some(c => c.severity === 'warning');
    chips.push({ key: 'dq', tab: 'dq', tone: dqOpen ? (serious ? 'danger' : 'warning') : 'success', label: 'Data quality',
        value: dqOpen
            ? `${dqOpen} open finding${dqOpen === 1 ? '' : 's'}${dqChecked ? ` · ${dqChecked} checked` : ''}`
            : (dqChecked ? `all ${dqChecked} checked` : 'no findings') });
    badges.dq = dqOpen;

    const cutoff = nowDt.getTime() - 24 * 3600 * 1000;
    let warnings24 = 0, errors24 = 0;
    (s.logs || []).forEach(e => {
        const d = utcDate(e.created_at);
        if (!d || d.getTime() < cutoff) return;
        const lvl = String(e.level || '').toUpperCase();
        if (lvl === 'ERROR' || lvl === 'CRITICAL') errors24 += 1;
        else if (lvl === 'WARNING') warnings24 += 1;
    });
    const problems24 = warnings24 + errors24;
    chips.push({ key: 'logs', tab: 'logs', tone: errors24 ? 'danger' : (problems24 ? 'warning' : 'success'), label: 'Log, last 24 h',
        value: problems24 ? `${errors24} error${errors24 === 1 ? '' : 's'} · ${warnings24} warning${warnings24 === 1 ? '' : 's'}` : 'no warnings or errors' });
    badges.logs = problems24;

    return { chips, badges };
}
window.diagOverviewModel = diagOverviewModel;

function diagnosticsChatPrompt(state, now) {
    const s = state || {};
    const model = diagOverviewModel(s, now);
    const lines = ['Here is the current state of my Portfolio Manager Diagnostics page:'];
    model.chips.forEach(c => lines.push(`- ${c.label}: ${c.value}`));
    const stale = (s.fresh && s.fresh.stale) || [];
    if (stale.length) {
        lines.push('Stale or unpriced holdings:');
        stale.slice(0, 10).forEach(x => lines.push(`  - ${x.name || x.symbol} (${x.symbol}): ${x.reason}${x.age_days != null ? `, ${x.age_days} days` : ''}`));
        if (stale.length > 10) lines.push(`  - … and ${stale.length - 10} more`);
    }
    const run = (s.runs || [])[0];
    if (run && (run.error_symbols || []).length) {
        lines.push(`Failed in the last price update: ${run.error_symbols.join(', ')}`);
        (run.api_errors || []).slice(0, 5).forEach(e => lines.push(`  - ${e}`));
    }
    lines.push('',
        'Call get_diagnostics for the full detail (open duplicate pairs and suspicious rows carry finding ids). '
        + 'Tell me what matters, what is noise, and what to do first. When I say a finding is fine, record it with set_action_item_status.');
    return lines.join('\n');
}
window.diagnosticsChatPrompt = diagnosticsChatPrompt;

// ── Diagnostics page ────────────────────────────────────────────────────────
// Everything the page fetched, so the overview, the tab badges and the DQ
// cards work from one snapshot (Re-run buttons refetch their own part).
let _diagState = { fresh: null, runs: [], dups: null, susp: null, cash: null, logs: [], acks: {} };

function _diagTone(tone) {
    return { success: 'var(--pfm-pos)', warning: 'var(--pfm-warn)', danger: 'var(--pfm-neg)' }[tone] || 'var(--viz-neutral)';
}

function renderDiagOverview() {
    const box = document.getElementById('diagOverview');
    if (!box) return;
    const { chips, badges } = diagOverviewModel(_diagState);
    box.innerHTML = chips.map(c => `
        <button type="button" class="btn btn-sm btn-light border d-inline-flex align-items-center gap-2 py-1" data-diag-open-tab="${esc(c.tab)}" title="Open the ${esc(c.tab === 'dq' ? 'Data quality' : c.tab === 'logs' ? 'Logs' : 'Price health')} tab">
            <span class="pfm-swatch" style="background:${_diagTone(c.tone)};border-radius:50%;" aria-hidden="true"></span>
            <span class="text-muted">${esc(c.label)}</span>
            <span class="fw-semibold">${esc(c.value)}</span>
        </button>`).join('');
    box.querySelectorAll('[data-diag-open-tab]').forEach(btn => {
        btn.addEventListener('click', () => showDiagTab(btn.dataset.diagOpenTab));
    });
    const set = (id, n, danger) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = n ? String(n) : '';
        el.className = `rounded-pill ms-1 ${pfmTagClass(danger ? 'bad' : 'warn')}`;
        el.style.display = n ? '' : 'none';
    };
    const run = _diagState.runs[0];
    set('diagTabPriceBadge', badges.price, !!(run && run.error_count));
    set('diagTabDQBadge', badges.dq, chips.some(c => c.key === 'dq' && c.tone === 'danger'));
    set('diagTabLogsBadge', badges.logs, chips.some(c => c.key === 'logs' && c.tone === 'danger'));
}
window.renderDiagOverview = renderDiagOverview;

function showDiagTab(tab) {
    const id = tab === 'dq' ? 'diagTabDQ' : tab === 'logs' ? 'diagTabLogs' : 'diagTabPrice';
    const btn = document.getElementById(id);
    if (!btn) return;
    if (window.bootstrap && window.bootstrap.Tab) {
        new window.bootstrap.Tab(btn).show();
    }
    // Panes already active fire no shown.bs.tab; load directly.
    if (tab === 'dq') loadDataQualityTab();
    else if (tab === 'logs') loadLogsTab();
}
window.showDiagTab = showDiagTab;

async function loadDiagnosticsPage() {
    const freshBox = document.getElementById('diagFreshness');
    const staleBody = document.getElementById('diagStaleBody');
    const runsBody = document.getElementById('diagRunsBody');
    if (!freshBox) return;

    _dqLoaded = false; // reset so DQ refreshes when tab is next activated

    // Wire the header buttons once.
    const refreshBtn = document.getElementById('refreshDiagnostics');
    if (refreshBtn && !refreshBtn._wired) {
        refreshBtn._wired = true;
        refreshBtn.addEventListener('click', () => {
            const dqPane = document.getElementById('diagDataQuality');
            const dqActive = dqPane && dqPane.classList.contains('active');
            const logPane = document.getElementById('diagLogs');
            if (logPane && logPane.classList.contains('active')) {
                loadLogsTab();
            } else if (dqActive) {
                _dqLoaded = false;
                loadDataQualityTab(true);
            } else {
                loadDiagnosticsPage();
            }
        });
    }
    const askBtn = document.getElementById('diagAskAi');
    if (askBtn && !askBtn._wired) {
        askBtn._wired = true;
        askBtn.addEventListener('click', () => {
            openChatWithContext(`Diagnostics ${localIsoDay()}`, diagnosticsChatPrompt(_diagState));
        });
    }

    // Wire DQ tab activation.  Use both shown.bs.tab (after animation) and click
    // (immediate, before Bootstrap fires its event) so loading is reliable regardless
    // of Bootstrap version or animation state.
    const dqTabBtn = document.getElementById('diagTabDQ');
    if (dqTabBtn && !dqTabBtn._dqWired) {
        dqTabBtn._dqWired = true;
        dqTabBtn.addEventListener('click', () => setTimeout(() => loadDataQualityTab(), 50));
        dqTabBtn.addEventListener('shown.bs.tab', () => loadDataQualityTab());
    }

    const logTabBtn = document.getElementById('diagTabLogs');
    if (logTabBtn && !logTabBtn._logWired) {
        logTabBtn._logWired = true;
        logTabBtn.addEventListener('shown.bs.tab', () => loadLogsTab());
    }

    // Restore last active tab, or ensure Price Health is active (nav clearing may have
    // stripped the active class from both tab buttons).
    const lastTab = localStorage.getItem('pfmDiagTab');
    const dqBtn2  = document.getElementById('diagTabDQ');
    const phBtn   = document.getElementById('diagTabPrice');
    const dqPane  = document.getElementById('diagDataQuality');
    const logPane = document.getElementById('diagLogs');
    if (lastTab === 'logs' && logTabBtn && window.bootstrap) {
        if (logPane && logPane.classList.contains('active')) loadLogsTab();
        else new window.bootstrap.Tab(logTabBtn).show();
    } else if (lastTab === 'dq' && dqBtn2 && window.bootstrap) {
        if (dqPane && dqPane.classList.contains('active')) {
            // Pane already visible; shown.bs.tab won't fire — load directly.
            loadDataQualityTab();
        } else {
            new window.bootstrap.Tab(dqBtn2).show();
            // shown.bs.tab fires → loadDataQualityTab() via listener above
        }
    } else if (phBtn && window.bootstrap && !phBtn.classList.contains('active')) {
        new window.bootstrap.Tab(phBtn).show();
    }

    // Persist active tab to localStorage on switch
    document.querySelectorAll('#diagTabs button[data-bs-toggle="tab"]').forEach(btn => {
        if (btn._persistWired) return;
        btn._persistWired = true;
        btn.addEventListener('shown.bs.tab', () => {
            const tab = btn.id === 'diagTabDQ' ? 'dq' : btn.id === 'diagTabLogs' ? 'logs' : 'price';
            localStorage.setItem('pfmDiagTab', tab);
        });
    });

    await migrateLocalDismissals();

    const [fresh, runsResp, acks, dupsResp, suspResp, logsResp] = await Promise.all([
        window.apiClient.getDataFreshness().catch(e => { _diagState.freshErr = e; return null; }),
        window.apiClient.getUpdateRuns(20).catch(() => ({ runs: [] })),
        window.apiClient.getActionItemAcks().catch(() => ({})),
        window.apiClient.getDQDuplicates().catch(() => null),
        window.apiClient.getDQSuspicious().catch(() => null),
        window.apiClient.getLogs({ level: 'WARNING' }).catch(() => ({ items: [] })),
    ]);
    _diagState.fresh = fresh;
    _diagState.runs = (runsResp && runsResp.runs) || [];
    _diagState.acks = acks || {};
    _diagState.dups = dupsResp ? (dupsResp.duplicates || []) : null;
    _diagState.susp = suspResp ? (suspResp.issues || []) : null;
    _diagState.logs = (logsResp && logsResp.items) || [];
    renderDiagOverview();

    // --- Freshness summary ---
    if (fresh) {
        const ageH = fresh.refresh_age_hours;
        let tone = '', txt = 'Fresh';
        if (ageH == null || ageH > 48) { tone = 'bad'; txt = 'Very stale'; }
        else if (ageH > 30 || fresh.stale_count > 0) { tone = 'warn'; txt = 'Aging'; }
        freshBox.innerHTML = `
            <div class="row g-3 small">
                <div class="col-6 col-md-3"><div class="text-muted">Status</div>${pfmTag(txt, tone)}</div>
                <div class="col-6 col-md-3"><div class="text-muted">Last refreshed</div><div class="fw-semibold">${relAge(ageH)}</div></div>
                <div class="col-6 col-md-3"><div class="text-muted">Prices as of</div><div class="fw-semibold">${fresh.prices_as_of ? Fmt.date(fresh.prices_as_of) : '—'}</div></div>
                <div class="col-6 col-md-3"><div class="text-muted">Priced holdings</div><div class="fw-semibold">${fresh.checked} priced · ${fresh.stale_count} stale</div></div>
            </div>`;
    } else {
        freshBox.innerHTML = cardErrorHtml('price freshness', _diagState.freshErr, 'loadDiagnosticsPage');
    }

    // --- Stale / unpriced holdings ---
    if (staleBody) {
        const stale = (fresh && fresh.stale) || [];
        if (!stale.length) {
            staleBody.innerHTML = '<tr><td colspan="4" class="text-success small"><i class="bi bi-check-circle me-1"></i>All auto-priced holdings are up to date.</td></tr>';
        } else {
            staleBody.innerHTML = stale.map((s, n) => {
                const age = s.age_days != null ? `${s.age_days}d` : '—';
                const reasonCls = s.reason === 'no price data' ? 'text-muted' : 'text-warning';
                return `<tr><td><code>${esc(s.symbol)}</code></td><td class="small">${esc(s.name)}</td>`
                    + `<td class="text-end">${age}</td><td class="small ${reasonCls} text-nowrap">${esc(s.reason)}`
                    + ` <button type="button" class="btn btn-link btn-sm p-0 ms-1 diag-stale-chat" data-n="${n}" title="Ask AI about this price"><i class="bi bi-robot"></i></button></td></tr>`;
            }).join('');
            staleBody.querySelectorAll('.diag-stale-chat').forEach(btn => {
                btn.addEventListener('click', () => {
                    const s = stale[parseInt(btn.dataset.n, 10)];
                    if (s) openChatWithContext(`Stale price: ${s.symbol}`, dqFindingChatPrompt('stale', s));
                });
            });
        }
    }

    // --- Update history ---
    if (runsBody) {
        const runs = _diagState.runs;
        if (!runs.length) {
            runsBody.innerHTML = '<tr><td colspan="7" class="text-muted small">No update runs recorded yet. The first run will appear after the next price update.</td></tr>';
        } else {
            runsBody.innerHTML = runs.map(r => {
                const when = r.finished_at ? Fmt.date(String(r.finished_at).replace(' ', 'T')) : '—';
                const dur = r.duration_seconds != null ? `${Fmt.num(parseFloat(r.duration_seconds), 1, 1)} s` : '—';
                const errCls = r.error_count > 0 ? 'text-danger fw-semibold' : '';
                const failed = r.error_symbols || [];
                const apiErrors = r.api_errors || [];
                const skipList = (r.skipped_symbols || []).join(', ');
                const parts = [];
                if (failed.length) {
                    const detail = apiErrors.length
                        ? `<details class="small mt-1"><summary class="text-muted">${apiErrors.length} API error${apiErrors.length === 1 ? '' : 's'}</summary>`
                          + apiErrors.map(x => `<div class="font-monospace text-break">${esc(x)}</div>`).join('') + '</details>'
                        : '';
                    parts.push(`<div class="small text-danger"><i class="bi bi-x-circle me-1"></i>Failed: ${esc(failed.join(', '))}</div>${detail}`);
                }
                if (skipList) {
                    parts.push(`<div class="small text-muted" title="${esc(skipList)}">Skipped: ${esc(skipList.length > 60 ? skipList.slice(0, 60) + '…' : skipList)}</div>`);
                }
                return `<tr><td class="small">${esc(when)}</td><td class="small">${esc(r.source)}</td>`
                    + `<td class="text-end small">${dur}</td><td class="text-end">${r.updated_count}</td>`
                    + `<td class="text-end">${r.skipped_count}</td><td class="text-end ${errCls}">${r.error_count}</td>`
                    + `<td>${parts.join('')}</td></tr>`;
            }).join('');
        }
    }
}
window.loadDiagnosticsPage = loadDiagnosticsPage;

// ── Data Quality tab ──────────────────────────────────────────────────────────

let _dqLoaded = false;

// Shared by the duplicates and suspicious cards: the follow-up buttons for one
// finding and what happens when one is pressed.
function _dqActionButtons(id, status, ack, extraHtml, name) {
    // Every finding has the same icon buttons: their accessible names say which.
    const of = name ? `: ${esc(name)}` : '';
    if (status !== 'open') {
        return `<span class="${pfmTagClass('')} me-1" title="${esc((ack && ack.note) || '')}"><i class="bi bi-check2 me-1"></i>${esc(ackLabel(ack))}</span>`
            + `<button type="button" class="btn btn-outline-secondary btn-sm dq-ack" data-id="${esc(id)}" data-status="open" title="Reopen" aria-label="Reopen${of}"><i class="bi bi-arrow-counterclockwise"></i></button>`
            + `<button type="button" class="btn btn-outline-primary btn-sm dq-chat" data-id="${esc(id)}" title="Ask AI" aria-label="Ask AI about this finding${of}"><i class="bi bi-robot"></i></button>`;
    }
    return (extraHtml || '')
        + `<button type="button" class="btn btn-outline-secondary btn-sm dq-ack" data-id="${esc(id)}" data-status="checked" title="Mark checked (looked at, fine)"><i class="bi bi-check2"></i><span class="d-none d-md-inline ms-1">Mark checked</span></button>`
        + `<button type="button" class="btn btn-outline-secondary btn-sm dropdown-toggle" data-bs-toggle="dropdown" title="Snooze" aria-label="Snooze${of}"><i class="bi bi-alarm"></i></button>`
        + `<ul class="dropdown-menu dropdown-menu-end">`
        + `<li><button type="button" class="dropdown-item dq-ack" data-id="${esc(id)}" data-status="snoozed" data-days="7">Snooze 7 days</button></li>`
        + `<li><button type="button" class="dropdown-item dq-ack" data-id="${esc(id)}" data-status="snoozed" data-days="30">Snooze 30 days</button></li>`
        + `</ul>`
        + `<button type="button" class="btn btn-outline-primary btn-sm dq-chat" data-id="${esc(id)}" title="Ask AI about this finding" aria-label="Ask AI about this finding${of}"><i class="bi bi-robot"></i></button>`;
}

async function _dqApplyAck(btn, title) {
    const id = btn.dataset.id;
    const status = btn.dataset.status;
    const opts = {};
    if (status === 'snoozed') opts.days = parseInt(btn.dataset.days, 10) || 30;
    if (status === 'checked') {
        const note = await noteDialog({
            title: 'Mark as checked',
            message: `${title}\n\nWhy is this fine? (optional, shown on the finding and to the AI chat)`,
            placeholder: 'e.g. two partial fills on the same day',
            confirmLabel: 'Mark checked',
        });
        if (note === null) return false;
        if (note) opts.note = note;
    }
    try {
        const ack = await setFindingStatus(id, status, opts);
        if (ack) _diagState.acks[id] = ack; else delete _diagState.acks[id];
        notify(status === 'open' ? 'Finding reopened' : status === 'snoozed' ? `Snoozed for ${opts.days} days` : 'Marked as checked', 'success');
        renderDiagOverview();
        return true;
    } catch (e) {
        notify('Could not save: ' + errText(e), 'danger');
        return false;
    }
}

async function loadDataQualityTab(force = false) {
    if (_dqLoaded && !force) return;
    _dqLoaded = true;

    function _wireOnce(id, fn) {
        const btn = document.getElementById(id);
        if (btn && !btn._dqWired) { btn._dqWired = true; btn.addEventListener('click', fn); }
    }
    _wireOnce('dqRerunRecon', () => { _dqLoaded = false; _loadReconCard(); });
    _wireOnce('dqRerunDups',  () => { _dqLoaded = false; _loadDupsCard(true); });
    _wireOnce('dqRerunSusp',  () => { _dqLoaded = false; _loadSuspCard(true); });

    if (!Object.keys(_diagState.acks).length) {
        try { _diagState.acks = (await window.apiClient.getActionItemAcks()) || {}; } catch (_) { /* keep empty */ }
    }

    await Promise.all([
        _loadReconCard().catch(() => {}),
        _loadDupsCard(force).catch(() => {}),
        _loadSuspCard(force).catch(() => {}),
    ]);

    async function _loadReconCard() {
        const el = document.getElementById('dqReconBody');
        if (!el) return;
        el.innerHTML = '<tr><td colspan="7" class="text-muted small p-3"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';
        let data = null;
        let loadErr = null;
        try { data = await window.apiClient.getDQReconciliation(); } catch (e) { loadErr = e; }
        if (!data) {
            el.innerHTML = cardErrorRowHtml('the reconciliation', loadErr, () => loadDataQualityTab(true), 7);
            return;
        }
        _diagState.cash = data.cash_findings || [];
        renderDiagOverview();
        const portfolios = Array.isArray(data) ? data : (data.portfolios || []);
        if (!portfolios.length) {
            el.innerHTML = '<tr><td colspan="7" class="text-muted small p-3">No portfolios found.</td></tr>';
            return;
        }
        el.innerHTML = portfolios.map(p => {
            const f = p.cash_finding;
            const id = f ? 'dq:' + f.key : '';
            const status = f ? findingStatus(_diagState.acks, id) : 'open';
            const ack = f ? _diagState.acks[id] : null;
            const actions = f
                ? `<div class="btn-group btn-group-sm flex-wrap mt-1">${_dqActionButtons(id, status, ack, '', `cash gap in ${p.portfolio_name}`)}</div>`
                : '';
            return `
            <tr data-recon-pid="${esc(p.portfolio_id)}">
                <td class="fw-semibold">${esc(p.portfolio_name)}</td>
                <td class="text-end font-monospace">${Fmt.amt(Fmt.num(p.implied_cash, 2, 2))}</td>
                <td class="text-end">${dqBrokerCashHtml(p)}</td>
                <td class="text-end">${dqCashGapHtml(p, status)}${actions}</td>
                <td class="text-end font-monospace">${Fmt.amt(Fmt.num(p.invested_value, 2, 2))}</td>
                <td class="text-end font-monospace fw-semibold">${Fmt.amt(Fmt.num(p.total_accounted, 2, 2))}</td>
                <td class="text-end small text-muted">${Fmt.amt(Fmt.num(p.net_bookings, 2, 2))}</td>
            </tr>`;
        }).join('');

        el.querySelectorAll('.dq-cash-edit').forEach(btn => {
            btn.addEventListener('click', () => {
                const p = portfolios.find(x => String(x.portfolio_id) === btn.dataset.pid);
                if (p) _openBrokerCashForm(btn.closest('tr'), p);
            });
        });
        el.querySelectorAll('.dq-cash-clear').forEach(btn => {
            btn.addEventListener('click', async () => {
                const p = portfolios.find(x => String(x.portfolio_id) === btn.dataset.pid);
                if (!p) return;
                if (!(await confirmDialog({ title: 'Clear broker cash', message: `Forget the cash figure you typed for ${p.portfolio_name}? The cash check stops for it until you add one again.`, confirmLabel: 'Clear' }))) return;
                try {
                    await window.apiClient.deleteBrokerCash(p.portfolio_id);
                    notify('Broker cash cleared', 'success');
                    await _loadReconCard();
                } catch (e) {
                    notify('Could not clear: ' + errText(e), 'danger');
                }
            });
        });
        el.querySelectorAll('.dq-ack').forEach(btn => {
            btn.addEventListener('click', async () => {
                const f = (_diagState.cash || []).find(x => 'dq:' + x.key === btn.dataset.id);
                const title = f ? `Cash gap in ${f.portfolio_name}` : btn.dataset.id;
                if (await _dqApplyAck(btn, title)) await _loadReconCard();
            });
        });
        el.querySelectorAll('.dq-chat').forEach(btn => {
            btn.addEventListener('click', () => {
                const f = (_diagState.cash || []).find(x => 'dq:' + x.key === btn.dataset.id);
                if (f) openChatWithContext(`Cash gap: ${f.portfolio_name}`, dqFindingChatPrompt('cash', f));
            });
        });
    }

    // Inline form under a reconciliation row: the broker's cash, its
    // currency and the day the broker showed it.
    function _openBrokerCashForm(row, p) {
        const next = row.nextElementSibling;
        if (next && next.classList.contains('dq-cash-form-row')) { next.remove(); return; }
        const pid = String(p.portfolio_id).replace(/\W/g, '');
        const manual = p.actual_cash_source === 'manual';
        const amount = manual && p.actual_cash_amount != null ? pfmFormatNumberText(p.actual_cash_amount, { money: true }) : '';
        const cur = manual && p.actual_cash_currency ? p.actual_cash_currency : 'EUR';
        const day = manual && p.actual_cash_as_of ? p.actual_cash_as_of : pfmLocalDate();
        const tr = document.createElement('tr');
        tr.className = 'dq-cash-form-row';
        tr.innerHTML = `<td colspan="7">
            <form class="row g-2 align-items-end" novalidate>
                <div class="col-12 col-sm-4 pfm-w-amount">
                    <label class="form-label small fw-semibold mb-1" for="dqCashAmt${pid}">Cash the broker shows</label>
                    <input type="text" inputmode="decimal" autocomplete="off" class="form-control form-control-sm text-end" id="dqCashAmt${pid}" data-pfm-num="money" value="${esc(amount)}">
                </div>
                <div class="col-4 col-sm-2">
                    <label class="form-label small fw-semibold mb-1" for="dqCashCur${pid}">Currency</label>
                    <input type="text" maxlength="3" autocomplete="off" class="form-control form-control-sm text-uppercase" id="dqCashCur${pid}" value="${esc(cur)}">
                </div>
                <div class="col-8 col-sm-3 pfm-w-date">
                    <label class="form-label small fw-semibold mb-1" for="dqCashDate${pid}">On</label>
                    <input type="date" class="form-control form-control-sm" id="dqCashDate${pid}" value="${esc(day)}" max="${esc(pfmLocalDate())}">
                </div>
                <div class="col-12 col-sm-3 d-flex gap-2">
                    <button type="submit" class="btn btn-primary btn-sm">Save</button>
                    <button type="button" class="btn btn-outline-secondary btn-sm dq-cash-cancel">Cancel</button>
                </div>
                <div class="col-12 small text-muted">The cash balance your broker's app or statement shows for ${esc(p.portfolio_name)}. The check compares it with the implied cash.</div>
                <div class="col-12 pfm-form-error" hidden></div>
            </form></td>`;
        row.insertAdjacentElement('afterend', tr);
        const form = tr.querySelector('form');
        const amtEl = tr.querySelector(`#dqCashAmt${pid}`);
        const curEl = tr.querySelector(`#dqCashCur${pid}`);
        const dateEl = tr.querySelector(`#dqCashDate${pid}`);
        const cancel = () => { tr.remove(); const b = row.querySelector('.dq-cash-edit'); if (b) b.focus(); };
        tr.querySelector('.dq-cash-cancel').addEventListener('click', cancel);
        amtEl.focus();
        form.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            pfmClearFieldErrors(form);
            const raw = pfmNumText(amtEl);
            const issue = pfmNumberIssue(raw, { required: true, kind: 'money' });
            if (issue) { pfmSetFieldError(amtEl, issue); amtEl.focus(); return; }
            const currency = String(curEl.value || '').trim().toUpperCase();
            if (!/^[A-Z]{3}$/.test(currency)) { pfmSetFieldError(curEl, 'Use a three-letter code, for example EUR.'); curEl.focus(); return; }
            if (!dateEl.value) { pfmSetFieldError(dateEl, 'Enter the day the broker showed this balance.'); dateEl.focus(); return; }
            if (dateEl.value > pfmLocalDate()) { pfmSetFieldError(dateEl, 'The date cannot be in the future.'); dateEl.focus(); return; }
            try {
                await window.apiClient.putBrokerCash(p.portfolio_id, {
                    amount: pfmParseNumber(raw).value, currency, as_of: dateEl.value,
                });
                notify(`Saved the broker cash for ${p.portfolio_name}`, 'success');
                await _loadReconCard();
                const again = document.querySelector(`#dqReconBody tr[data-recon-pid="${pid}"] .dq-cash-edit`);
                if (again) again.focus();
            } catch (e) {
                pfmShowSaveError(form, e, { amount: amtEl.id, currency: curEl.id, as_of: dateEl.id }, 'the broker cash');
            }
        });
    }

    async function _loadDupsCard(refetch = false) {
        const body   = document.getElementById('dqDupsBody');
        const footer = document.getElementById('dqDupsFooter');
        if (!body) return;
        if (refetch || !Array.isArray(_diagState.dups)) {
            body.innerHTML = '<div class="text-muted small p-3"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</div>';
            let data = null;
            let loadErr = null;
            try { data = await window.apiClient.getDQDuplicates(); } catch (e) { loadErr = e; }
            if (!data) {
                body.innerHTML = `<div class="p-3">${cardErrorHtml('possible duplicates', loadErr, () => loadDataQualityTab(true))}</div>`;
                return;
            }
            _diagState.dups = data.duplicates || [];
            renderDiagOverview();
        }
        const dups = _diagState.dups;
        if (!dups.length) {
            body.innerHTML = '<div class="text-success small p-3"><i class="bi bi-check-circle me-1"></i>No possible duplicates found.</div>';
            if (footer) footer.innerHTML = '';
            return;
        }

        let showResolved = false;
        const idOf = d => 'dq:' + d.key;
        const statusOf = d => findingStatus(_diagState.acks, idOf(d));

        function _renderDups() {
            const toShow = showResolved ? dups : dups.filter(d => statusOf(d) === 'open');
            if (!toShow.length) {
                body.innerHTML = '<div class="text-success small p-3"><i class="bi bi-check-circle me-1"></i>Every finding has been checked.</div>';
            } else {
                body.innerHTML = toShow.map(d => {
                    const status = statusOf(d);
                    const ack = _diagState.acks[idOf(d)];
                    const badge = d.label === 'likely'
                        ? pfmTag('Likely', 'bad')
                        : pfmTag('Possible', 'warn');
                    const olderId = d.tx_a.date <= d.tx_b.date ? d.tx_a.id : d.tx_b.id;
                    const op = status !== 'open' ? ' opacity-50' : '';
                    const deleteHtml = `
                                <button type="button" class="btn btn-outline-danger btn-sm dq-del-older" data-id="${olderId}" data-key="${esc(d.key)}"><i class="bi bi-trash me-1"></i>Delete older</button>
                                <button type="button" class="btn btn-outline-danger btn-sm dropdown-toggle dropdown-toggle-split" data-bs-toggle="dropdown" aria-label="More delete options"><span class="visually-hidden">Toggle dropdown</span></button>
                                <ul class="dropdown-menu dropdown-menu-end">
                                    <li><button type="button" class="dropdown-item dq-del-tx" data-id="${d.tx_a.id}" data-key="${esc(d.key)}">Delete #${esc(d.tx_a.id)} (${Fmt.date(d.tx_a.date)})</button></li>
                                    <li><button type="button" class="dropdown-item dq-del-tx" data-id="${d.tx_b.id}" data-key="${esc(d.key)}">Delete #${esc(d.tx_b.id)} (${Fmt.date(d.tx_b.date)})</button></li>
                                </ul>`;
                    return `<div class="border-bottom p-2${op}" data-dup-key="${esc(d.key)}">
                        <div class="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-1">
                            <div>${badge} <span class="small text-muted">${esc(d.tx_a.portfolio)}</span>${ack && ack.note ? `<div class="small text-muted"><i class="bi bi-chat-left-text me-1"></i>${esc(ack.note)}</div>` : ''}</div>
                            <div class="btn-group btn-group-sm flex-wrap">${_dqActionButtons(idOf(d), status, ack, deleteHtml, `possible duplicate in ${d.tx_a.portfolio || ''}`)}</div>
                        </div>
                        <div class="row small g-1">
                            <div class="col-6 bg-body-secondary rounded p-1">
                                <div class="fw-semibold">${esc(d.tx_a.asset)}${d.tx_a.asset_name && d.tx_a.asset_name !== d.tx_a.asset ? `<div class="small text-muted fw-normal">${esc(d.tx_a.asset_name)}</div>` : ''}</div>
                                <div>${esc(d.tx_a.type)} · ${Fmt.num(d.tx_a.quantity, 0, 4)} @ ${Fmt.num(d.tx_a.price, 0, 4)}</div>
                                <div class="text-muted">${Fmt.date(d.tx_a.date)} · #${d.tx_a.id}</div>
                            </div>
                            <div class="col-6 bg-body-secondary rounded p-1">
                                <div class="fw-semibold">${esc(d.tx_b.asset)}${d.tx_b.asset_name && d.tx_b.asset_name !== d.tx_b.asset ? `<div class="small text-muted fw-normal">${esc(d.tx_b.asset_name)}</div>` : ''}</div>
                                <div>${esc(d.tx_b.type)} · ${Fmt.num(d.tx_b.quantity, 0, 4)} @ ${Fmt.num(d.tx_b.price, 0, 4)}</div>
                                <div class="text-muted">${Fmt.date(d.tx_b.date)} · #${d.tx_b.id}</div>
                            </div>
                        </div>
                    </div>`;
                }).join('');

                body.querySelectorAll('.dq-del-older, .dq-del-tx').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const id  = parseInt(btn.dataset.id);
                        const key = btn.dataset.key;
                        if (!(await confirmDialog({ title: 'Delete transaction', message: `Delete transaction #${id}? Holdings, cost basis and tax figures are recalculated without it. This cannot be undone.`, danger: true }))) return;
                        try {
                            await window.apiClient.deleteTransaction(id);
                            // The pair no longer exists; record what was done for the audit trail.
                            try {
                                const ack = await setFindingStatus('dq:' + key, 'checked', { note: `Deleted transaction #${id}` });
                                if (ack) _diagState.acks['dq:' + key] = ack;
                            } catch (_) { /* the finding disappears anyway */ }
                            await _loadDupsCard(true);
                        } catch (e) {
                            notify('Failed to delete: ' + errText(e));
                        }
                    });
                });

                body.querySelectorAll('.dq-ack').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const d = dups.find(x => idOf(x) === btn.dataset.id);
                        const title = d ? `${d.tx_a.asset}: #${d.tx_a.id} and #${d.tx_b.id}` : btn.dataset.id;
                        if (await _dqApplyAck(btn, title)) { _renderDups(); _renderDupsFooter(); }
                    });
                });
                body.querySelectorAll('.dq-chat').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const d = dups.find(x => idOf(x) === btn.dataset.id);
                        if (d) openChatWithContext(`Duplicate? ${d.tx_a.asset} #${d.tx_a.id}/#${d.tx_b.id}`, dqFindingChatPrompt('dup', d));
                    });
                });
            }
        }

        function _renderDupsFooter() {
            if (!footer) return;
            const n = dups.filter(d => statusOf(d) !== 'open').length;
            if (!n) { footer.innerHTML = ''; return; }
            footer.innerHTML = `<button type="button" class="btn btn-link btn-sm p-0 text-muted">${showResolved ? 'Hide' : 'Show'} ${n} checked/snoozed</button>`;
            footer.querySelector('button').addEventListener('click', () => {
                showResolved = !showResolved;
                _renderDups();
                _renderDupsFooter();
            });
        }

        _renderDups();
        _renderDupsFooter();
    }

    async function _loadSuspCard(refetch = false) {
        const body   = document.getElementById('dqSuspBody');
        const footer = document.getElementById('dqSuspFooter');
        if (!body) return;
        if (refetch || !Array.isArray(_diagState.susp)) {
            body.innerHTML = '<tr><td colspan="6" class="text-muted small p-3"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Loading…</td></tr>';
            let data = null;
            let loadErr = null;
            try { data = await window.apiClient.getDQSuspicious(); } catch (e) { loadErr = e; }
            if (!data) {
                body.innerHTML = cardErrorRowHtml('suspicious patterns', loadErr, () => loadDataQualityTab(true), 6);
                return;
            }
            _diagState.susp = data.issues || [];
            renderDiagOverview();
        }
        const issues = _diagState.susp;
        if (!issues.length) {
            body.innerHTML = '<tr><td colspan="6" class="text-success small p-3"><i class="bi bi-check-circle me-1"></i>No suspicious patterns found.</td></tr>';
            if (footer) footer.innerHTML = '';
            return;
        }

        let showResolved = false;
        const idOf = i => 'dq:' + i.key;
        const statusOf = i => findingStatus(_diagState.acks, idOf(i));

        function _renderSusp() {
            const toShow = showResolved ? issues : issues.filter(i => statusOf(i) === 'open');
            if (!toShow.length) {
                body.innerHTML = '<tr><td colspan="6" class="text-success small p-3"><i class="bi bi-check-circle me-1"></i>Every finding has been checked.</td></tr>';
            } else {
                body.innerHTML = toShow.map(i => {
                    const status = statusOf(i);
                    const ack = _diagState.acks[idOf(i)];
                    const badge = i.severity === 'warning'
                        ? pfmTag('Warning', 'warn')
                        : pfmTag('Info');
                    const op = status !== 'open' ? ' class="opacity-50"' : '';
                    const extra = `<button type="button" class="btn btn-outline-secondary btn-sm dq-view-tx" data-asset="${esc(i.asset)}" title="View transactions" aria-label="View transactions of ${esc(i.asset_name || i.asset)}"><i class="bi bi-box-arrow-up-right"></i></button>`
                        + (i.transaction_id ? `<button type="button" class="btn btn-outline-danger btn-sm dq-del-susp" data-id="${i.transaction_id}" data-key="${esc(i.key)}" title="Delete transaction" aria-label="Delete transaction of ${esc(i.asset_name || i.asset)} on ${esc(Fmt.date(i.date))}"><i class="bi bi-trash"></i></button>` : '');
                    return `<tr${op}>
                        <td>${badge}</td>
                        <td><code>${esc(i.asset)}</code><div class="small text-muted">${esc(i.asset_name)}</div></td>
                        <td class="small pfm-date">${Fmt.date(i.date)}</td>
                        <td class="small">${esc(i.type)}</td>
                        <td class="small">${esc(i.description)}${ack && ack.note ? `<div class="text-muted"><i class="bi bi-chat-left-text me-1"></i>${esc(ack.note)}</div>` : ''}</td>
                        <td class="text-nowrap"><div class="btn-group btn-group-sm">${_dqActionButtons(idOf(i), status, ack, extra, `${i.asset_name || i.asset} on ${Fmt.date(i.date)}`)}</div></td>
                    </tr>`;
                }).join('');

                body.querySelectorAll('.dq-view-tx').forEach(btn => {
                    btn.addEventListener('click', () => {
                        if (window.navigationManager) window.navigationManager.showPage('transactions');
                        const f = document.getElementById('txAssetFilter');
                        if (f) { f.value = btn.dataset.asset; f.dispatchEvent(new Event('change')); }
                    });
                });

                body.querySelectorAll('.dq-del-susp').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const id = parseInt(btn.dataset.id);
                        if (!(await confirmDialog({ title: 'Delete transaction', message: `Delete transaction #${id}? Holdings, cost basis and tax figures are recalculated without it. This cannot be undone.`, danger: true }))) return;
                        try {
                            await window.apiClient.deleteTransaction(id);
                            try {
                                const ack = await setFindingStatus('dq:' + btn.dataset.key, 'checked', { note: `Deleted transaction #${id}` });
                                if (ack) _diagState.acks['dq:' + btn.dataset.key] = ack;
                            } catch (_) { /* the finding disappears anyway */ }
                            await _loadSuspCard(true);
                        } catch (e) {
                            notify('Failed to delete: ' + errText(e));
                        }
                    });
                });

                body.querySelectorAll('.dq-ack').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const i = issues.find(x => idOf(x) === btn.dataset.id);
                        const title = i ? `${i.asset} · ${i.description}` : btn.dataset.id;
                        if (await _dqApplyAck(btn, title)) { _renderSusp(); _renderSuspFooter(); }
                    });
                });
                body.querySelectorAll('.dq-chat').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const i = issues.find(x => idOf(x) === btn.dataset.id);
                        if (i) openChatWithContext(`Suspicious: ${i.asset} ${i.type}`, dqFindingChatPrompt('susp', i));
                    });
                });
            }
        }

        function _renderSuspFooter() {
            if (!footer) return;
            const n = issues.filter(i => statusOf(i) !== 'open').length;
            if (!n) { footer.innerHTML = ''; return; }
            footer.innerHTML = `<button type="button" class="btn btn-link btn-sm p-0 text-muted">${showResolved ? 'Hide' : 'Show'} ${n} checked/snoozed</button>`;
            footer.querySelector('button').addEventListener('click', () => {
                showResolved = !showResolved;
                _renderSusp();
                _renderSuspFooter();
            });
        }

        _renderSusp();
        _renderSuspFooter();
    }
}
window.loadDataQualityTab = loadDataQualityTab;

// Apply the user's default currency to the static "new entry" form fields
// (Add booking, new broker). Add-asset is handled on modal-show.
function applyDefaultCurrency() {
    const cur = (window.PREFS && window.PREFS.defaultCurrency) || 'EUR';
    ['addBookingCurrency', 'portfolioCurrency'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = cur;
    });
}
window.applyDefaultCurrency = applyDefaultCurrency;

// Collapsible sidebar sections — persisted in localStorage, defaulting to
// Portfolio open and the rest collapsed. Applies to both the desktop sidebar
// and the mobile offcanvas (matched by data-sect).
const _NAV_SECTION_DEFAULTS = { portfolio: true, insights: false, planning: false, tools: false, help: false };
function _applyNavSection(sect, open) {
    document.querySelectorAll(`.sidebar-section-toggle[data-sect="${sect}"]`)
        .forEach(b => b.classList.toggle('collapsed', !open));
    document.querySelectorAll(`.sidebar-section-items[data-sect-items="${sect}"]`)
        .forEach(d => d.classList.toggle('collapsed', !open));
}
function setupSidebarSections() {
    let state = {};
    try { state = JSON.parse(localStorage.getItem('pfm_nav_sections') || '{}'); } catch (e) { state = {}; }
    Object.keys(_NAV_SECTION_DEFAULTS).forEach(sect => {
        const open = (sect in state) ? state[sect] : _NAV_SECTION_DEFAULTS[sect];
        _applyNavSection(sect, open);
    });
    document.querySelectorAll('.sidebar-section-toggle').forEach(btn => {
        if (btn.dataset.wired) return;
        btn.dataset.wired = '1';
        btn.addEventListener('click', () => {
            const sect = btn.dataset.sect;
            const willOpen = btn.classList.contains('collapsed');
            _applyNavSection(sect, willOpen);
            state[sect] = willOpen;
            try { localStorage.setItem('pfm_nav_sections', JSON.stringify(state)); } catch (e) { /* ignore */ }
        });
    });
}
// Expand whichever section contains the given page (so the active item shows).
function expandNavSectionFor(pageName) {
    const link = document.querySelector(`.sidebar-section-items [data-page="${pageName}"]`);
    const items = link && link.closest('.sidebar-section-items');
    if (items) _applyNavSection(items.dataset.sectItems, true);
}

// Preselect the user's default broker (by name) in a populated <select>.
function selectDefaultBroker(selectEl) {
    const name = (window.PREFS && window.PREFS.defaultBroker) || '';
    if (!selectEl || !name) return;
    for (const opt of selectEl.options) {
        if (opt.textContent === name) { selectEl.value = opt.value; break; }
    }
}
window.selectDefaultBroker = selectDefaultBroker;

function applyTheme() {
    let t = window.PREFS.theme;
    if (t === 'auto') {
        t = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-bs-theme', t);
    // The browser/OS bar follows the app's theme, not only the OS setting:
    // the neutral top bar colour (white, or the dark sidebar grey).
    document.querySelectorAll('meta[name="theme-color"]').forEach(m => {
        m.setAttribute('content', t === 'dark' ? '#16191d' : '#ffffff');
    });
    // Charts created after a theme switch pick up matching axis colours.
    if (document.body) applyChartJsDefaults();
}
// Scroll behaviour for scrollIntoView/scrollTo: 'smooth', or 'auto' when the
// visitor asked the OS for reduced motion.
function pfmScrollBehavior() {
    const reduce = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return reduce ? 'auto' : 'smooth';
}
window.pfmScrollBehavior = pfmScrollBehavior;

function applyPrivacy() {
    if (document.body) document.body.classList.toggle('pfm-privacy', !!window.PREFS.privacy);
}
applyTheme();  // before first paint

// ---------------------------------------------------------------------------
// AssetSearch — shared asset autocomplete matching used by all search inputs
// ---------------------------------------------------------------------------
const AssetSearch = (() => {
    // Maps a term the user might type → lowercase fragment that must appear in the
    // asset name. Covers popular tickers with non-obvious Yahoo symbols, class-share
    // variants, and common company nicknames. `acronymOf` (below) derives first-letter
    // acronyms automatically, so this table only needs hand-crafted entries.
    const ALIASES = {
        // US Tech
        GOOGL: 'alphabet', GOOG: 'alphabet', GOOGLE: 'alphabet',
        META: 'meta platforms', FB: 'meta platforms', FACEBOOK: 'meta platforms',
        AMZN: 'amazon', MSFT: 'microsoft', AAPL: 'apple', NVDA: 'nvidia',
        TSLA: 'tesla', NFLX: 'netflix', PYPL: 'paypal', DIS: 'walt disney',
        AMD: 'advanced micro devices', INTC: 'intel corporation',
        AVGO: 'broadcom', QCOM: 'qualcomm',
        ORCL: 'oracle', CRM: 'salesforce', NOW: 'servicenow',
        ADBE: 'adobe', INTU: 'intuit',
        // Class-share / exchange variants
        ISRG: 'intuitive surgical',   // Yahoo may suffix with A (ISRGA)
        BRKB: 'berkshire', BRKA: 'berkshire', BRK: 'berkshire', BERKSHIRE: 'berkshire',
        // US Finance
        JPM: 'jpmorgan', GS: 'goldman sachs', MS: 'morgan stanley',
        WFC: 'wells fargo', BAC: 'bank of america', C: 'citigroup',
        V: 'visa', MA: 'mastercard', AXP: 'american express',
        BLK: 'blackrock', SCHW: 'charles schwab',
        // US Healthcare / Pharma
        JNJ: 'johnson', UNH: 'unitedhealth', LLY: 'eli lilly',
        ABBV: 'abbvie', MRK: 'merck', PFE: 'pfizer', CVS: 'cvs health',
        // US Consumer / Industrial
        NKE: 'nike', SBUX: 'starbucks', MCD: 'mcdonalds',
        KO: 'coca-cola', PEP: 'pepsico', PG: 'procter', PROCTER: 'procter',
        HD: 'home depot', LOW: 'lowe', TGT: 'target', WMT: 'walmart',
        BA: 'boeing', GE: 'general electric', MMM: '3m company', CAT: 'caterpillar',
        // European
        LVMH: 'lvmh', 'LOUIS VUITTON': 'lvmh', MOET: 'moet',
        LOREAL: "l'oreal", LOR: "l'oreal",
        NESTLE: 'nestle', NOVARTIS: 'novartis', ROCHE: 'roche',
        SIEMENS: 'siemens', ALLIANZ: 'allianz', BASF: 'basf',
        VW: 'volkswagen', VOLKSWAGEN: 'volkswagen',
        AIRBUS: 'airbus',
        // Semiconductors / Global
        TSM: 'taiwan semiconductor', TSMC: 'taiwan semiconductor',
        NVO: 'novo nordisk', NOVO: 'novo nordisk',
        ASML: 'asml',
    };

    // Strips exchange and currency-pair suffixes so users can omit them:
    // "ASML.AS" → "ASML",  "BTC-EUR" → "BTC",  "BRK.B" → "BRK"
    function baseTicker(symbol) {
        return (symbol || '').replace(/[.\-][A-Z0-9]+$/i, '').toUpperCase();
    }

    // First letter of each word in the name → "Advanced Micro Devices" → "AMD"
    function acronymOf(name) {
        const words = (name || '').replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
        if (words.length < 2) return '';
        return words.map(w => w[0]).join('').toUpperCase();
    }

    // Returns ALIASES keys whose target fragment appears in this asset's name.
    function aliasesFor(name) {
        const n = (name || '').toLowerCase();
        return Object.keys(ALIASES).filter(a => n.includes(ALIASES[a]));
    }

    // Produce a search-ready asset object. Pass extra fields (currency, source, …) as extras.
    function enrich(symbol, name, extras = {}) {
        return {
            symbol, name: name || '', ...extras,
            acronym: acronymOf(name),
            aliases: aliasesFor(name),
            base: baseTicker(symbol),
        };
    }

    // Score and rank assets against query. Returns up to `limit` best matches.
    function match(query, assets, limit = 10) {
        const q = (query || '').trim().toLowerCase();
        if (!q) return [];
        const scored = assets.map(s => {
            const sym  = (s.symbol  || '').toLowerCase();
            const name = (s.name    || '').toLowerCase();
            const acr  = (s.acronym || acronymOf(s.name)).toLowerCase();
            const base = (s.base    || baseTicker(s.symbol)).toLowerCase();
            const al   = (s.aliases || aliasesFor(s.name)).map(a => a.toLowerCase());
            let score = -1;
            if (sym === q)                                         score = 0;    // exact symbol
            else if (base === q)                                   score = 0.5;  // exact base (ASML ↔ ASML.AS)
            else if (sym.startsWith(q))                            score = 1;    // symbol prefix
            else if (base.startsWith(q))                           score = 1.5;  // base prefix
            else if (acr === q || al.some(a => a === q))           score = 2;    // exact acronym/alias
            else if (name.startsWith(q))                           score = 3;    // name prefix
            else if (acr.startsWith(q) || al.some(a => a.startsWith(q))) score = 3.5;
            else if (sym.includes(q))                              score = 4;
            else if (name.includes(q))                             score = 5;
            return { s, score };
        }).filter(x => x.score >= 0).sort((a, b) => a.score - b.score).slice(0, limit);
        return scored.map(x => x.s);
    }

    // Wire a full autocomplete UI on an input+dropdown pair.
    // opts: { getSuggestions, onSelect, onInput, renderItem, limit, clearOnEscape }
    function buildAutocomplete(inputEl, suggestEl, opts = {}) {
        const { getSuggestions, onSelect, onInput, limit = 10, clearOnEscape = false } = opts;
        const renderItem = opts.renderItem || (s => `
            <button type="button" class="list-group-item list-group-item-action py-1 px-2" data-sym="${s.symbol}">
                <strong>${esc(s.symbol)}</strong>
                ${s.name ? `<div class="small text-muted text-truncate">${esc(s.name)}</div>` : ''}
            </button>`);
        let activeIdx = -1;
        const hideSuggest = () => { suggestEl.style.display = 'none'; activeIdx = -1; };
        const showSuggest = (q) => {
            const assets = getSuggestions ? getSuggestions() : [];
            const hits = match(q, assets, limit);
            if (!hits.length) { hideSuggest(); return; }
            suggestEl.innerHTML = hits.map(renderItem).join('');
            suggestEl.querySelectorAll('[data-sym]').forEach(b => {
                b.addEventListener('mousedown', e => {
                    e.preventDefault();
                    const asset = hits.find(h => h.symbol === b.dataset.sym) || { symbol: b.dataset.sym };
                    inputEl.value = asset.symbol;
                    hideSuggest();
                    if (onSelect) onSelect(asset);
                });
            });
            activeIdx = -1;
            suggestEl.style.display = '';
        };
        inputEl.addEventListener('input', () => { showSuggest(inputEl.value); if (onInput) onInput(inputEl.value); });
        inputEl.addEventListener('focus', () => { if (inputEl.value) showSuggest(inputEl.value); });
        inputEl.addEventListener('blur', () => setTimeout(hideSuggest, 150));
        inputEl.addEventListener('keydown', e => {
            const items = suggestEl.querySelectorAll('[data-sym]');
            if (suggestEl.style.display !== 'none' && items.length) {
                if (e.key === 'ArrowDown') { e.preventDefault(); activeIdx = Math.min(activeIdx + 1, items.length - 1); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); activeIdx = Math.max(activeIdx - 1, 0); }
                else if (e.key === 'Enter' && activeIdx >= 0) { e.preventDefault(); items[activeIdx].dispatchEvent(new Event('mousedown')); return; }
                items.forEach((it, i) => it.classList.toggle('active', i === activeIdx));
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') return;
            }
            if (e.key === 'Escape') { hideSuggest(); if (clearOnEscape) { inputEl.value = ''; if (onInput) onInput(''); } }
        });
    }

    return { enrich, match, buildAutocomplete, baseTicker, acronymOf, aliasesFor };
})();

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function fmtPrice(amount, currency) {
    return currency ? Fmt.money(amount, currency, 2) : Fmt.num(amount, 2, 2);
}

// Build Yahoo Finance quote link + Simply Wall St lookup link for a symbol.
// Simply Wall St has no ticker-only deep link (its asset URLs need a
// country/sector/exchange/company-name slug we don't store), so this routes
// through a Google site-search instead of guessing a URL that would 404.
// `name` (or the symbol) goes into each link's accessible name, so a table of
// assets does not read as a column of identical "View on Yahoo Finance" links.
function assetLinks(symbol, name) {
    if (!symbol) return '';
    const s = encodeURIComponent(symbol);
    const who = esc(String(name || symbol).trim());
    return `
      <a href="https://finance.yahoo.com/quote/${s}" target="_blank" rel="noopener" class="text-decoration-none pfm-icon-link me-1" title="View on Yahoo Finance" aria-label="View ${who} on Yahoo Finance"><i class="bi bi-graph-up" aria-hidden="true"></i></a>
      <a href="https://www.google.com/search?q=${s}+site:simplywall.st" target="_blank" rel="noopener" class="text-decoration-none pfm-icon-link" title="Search for this asset on Simply Wall St" aria-label="Search for ${who} on Simply Wall St"><i class="bi bi-search" aria-hidden="true"></i></a>`;
}

// Where an asset trades, as one muted phrase ("Nasdaq · USD"). The Assets
// table has no Exchange or Currency column; this goes in the cell titles.
// Pure; "N/A" exchanges are dropped.
function assetListingText(exchange, currency) {
    const ex = String(exchange == null ? '' : exchange).trim();
    const cur = String(currency == null ? '' : currency).trim();
    return [ex && ex.toUpperCase() !== 'N/A' ? ex : '', cur].filter(Boolean).join(' · ');
}
window.assetListingText = assetListingText;

// Pure: the Assets table's Value cell. The column sorts by the EUR value
// (total_value_eur), so it shows the EUR value too; a position held in
// another currency carries its own-currency value on a muted line under it
// ("$1,234.00"), never a $ and a € figure mixed in one sorted column.
function assetValueCellHtml(row) {
    const r = row || {};
    const cur = String(r.currency || 'EUR').toUpperCase();
    const eur = r.total_value_eur ?? (cur === 'EUR' ? r.total_value : null);
    if (eur === null || eur === undefined || eur === '') {
        return `<span class="fw-bold">${Fmt.amt(esc(Fmt.money(r.total_value, cur, 0)))}</span>`;
    }
    const native = cur !== 'EUR' && r.total_value !== null && r.total_value !== undefined
        ? `<div class="small text-muted fw-normal">${Fmt.amt(esc(Fmt.money(r.total_value, cur, 0)))}</div>` : '';
    return `<span class="fw-bold">${Fmt.amt(esc(Fmt.money(eur, 'EUR', 0)))}</span>${native}`;
}
window.assetValueCellHtml = assetValueCellHtml;

// Assets table: a position's gain/loss, signed, in whole units of its own
// currency (DESIGN.md, the Cents Rule: whole euros for a gain per position;
// the One Minus Rule through Fmt.money). '—' without a figure.
function assetGainText(v, currency) {
    if (v === null || v === undefined || v === '' || isNaN(parseFloat(v))) return '—';
    const n = Math.round(parseFloat(v)) || 0;
    return (n > 0 ? '+' : '') + Fmt.money(n, currency || 'EUR', 0);
}
window.assetGainText = assetGainText;

// One compact row menu for an asset: Research, then the outside links that
// used to be two icons in their own column. The menu is positioned "fixed"
// so the table's scroll container does not clip it. Pure (returns HTML).
function assetRowMenuHtml(symbol, name) {
    const sym = String(symbol == null ? '' : symbol);
    const label = String(name || sym || 'this asset');
    const s = encodeURIComponent(sym);
    const research = `<li><button type="button" class="dropdown-item" onclick="openResearchModal(${esc(JSON.stringify(sym))}, ${esc(JSON.stringify(String(name || '')))})"><i class="bi bi-clipboard-data me-2" aria-hidden="true"></i>Research and valuation</button></li>`;
    const links = sym ? `<li><a class="dropdown-item" href="https://finance.yahoo.com/quote/${s}" target="_blank" rel="noopener"><i class="bi bi-box-arrow-up-right me-2" aria-hidden="true"></i>Yahoo Finance</a></li>`
        + `<li><a class="dropdown-item" href="https://www.google.com/search?q=${s}+site:simplywall.st" target="_blank" rel="noopener"><i class="bi bi-search me-2" aria-hidden="true"></i>Search Simply Wall St</a></li>` : '';
    return `<div class="dropdown pfm-row-menu"><button type="button" class="btn btn-sm btn-outline-secondary" data-bs-toggle="dropdown" data-bs-popper-config='{"strategy":"fixed"}' aria-expanded="false" title="Research and links for ${esc(label)}" aria-label="Research and links for ${esc(label)}"><i class="bi bi-three-dots" aria-hidden="true"></i></button>`
        + `<ul class="dropdown-menu dropdown-menu-end">${research}${links}</ul></div>`;
}
window.assetRowMenuHtml = assetRowMenuHtml;

// ---------------------------------------------------------------------------
// Startup: what a key check means (pure, unit-tested)
// ---------------------------------------------------------------------------
const STARTUP_CHECK_TIMEOUT_MS = 10000;
// Waits between automatic retries while the server cannot be reached.
const STARTUP_RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000];

// The result of apiClient.checkApiKey() -> 'enter' (key works), 'login'
// (the server refused the key: only 401 and 403 forget it) or 'retry'
// (no answer, a timeout or a server error: keep the key, try again).
function startupAuthAction(result) {
    const r = result || {};
    if (r.status === 200) return 'enter';
    if (r.status === 401 || r.status === 403) return 'login';
    return 'retry';
}
window.startupAuthAction = startupAuthAction;

// Pure: how a shared login ended, from the page address: 'done', 'failed' or
// null (this load is not the return of a sign-in).
function sharedLoginOutcome(search) {
    const m = /[?&]sso=(done|failed)(?:&|$)/.exec(search || '');
    return m ? m[1] : null;
}
window.sharedLoginOutcome = sharedLoginOutcome;

// Wait before automatic retry number `attempt` (0-based): 2 s, 5 s, 10 s,
// 20 s, then every 30 s.
function startupRetryDelay(attempt) {
    const n = Math.max(0, Math.floor(Number(attempt) || 0));
    return STARTUP_RETRY_DELAYS_MS[Math.min(n, STARTUP_RETRY_DELAYS_MS.length - 1)];
}
window.startupRetryDelay = startupRetryDelay;

// One sentence for the "Can't reach the server" page, from the same result.
// Plain words only: never the browser's own "(Failed to fetch)".
function startupErrorText(result) {
    const r = result || {};
    const cap = t => t.charAt(0).toUpperCase() + t.slice(1) + '.';
    if (r.error === 'timeout') return `${r.message || 'No answer in time'}.`;
    if (r.error === 'network') return 'No connection to the server.';
    if (r.status) return cap(pfmStatusReason(r.status) || `the server answered with error ${r.status}`);
    return 'No answer from the server.';
}
window.startupErrorText = startupErrorText;

// ---------------------------------------------------------------------------
// Shared GET requests. A page's blocks ask for the same endpoints (the
// Dashboard asked for /portfolios/ eight times and /networth/ three times on
// one load). createGetShare(env) hands every caller of an identical /api/ GET
// that is in flight, or answered less than env.ttlMs ago, a clone of the one
// response. Anything else goes straight through: a non-GET, a body, an
// AbortSignal, keepalive, cache: 'no-store' or a status poll. A non-GET clears the share
// (the data changed), an error answer is never kept, and a page load drops
// the answered ones (apiClient.clearGetCache), so a refresh asks the server
// again; a request still in flight stays shared.
// env: { now() → ms, ttlMs }. Pure; installed around window.fetch below.
// ---------------------------------------------------------------------------
const GET_SHARE_TTL_MS = 5000;

function getShareKey(input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!url.includes('/api/')) return null;
    // Job and progress polls (…-status, /status) must reach the server each time.
    if (/status(\/|$)/.test(url.split('?')[0])) return null;
    if (typeof input !== 'string' && input && input.method && input.method !== 'GET') return null;
    const o = init || {};
    if (o.method && String(o.method).toUpperCase() !== 'GET') return null;
    if (o.body || o.signal || o.keepalive || o.cache === 'no-store') return null;
    let key = '';
    const h = o.headers;
    if (h) key = typeof h.get === 'function' ? (h.get('X-API-Key') || '') : (h['X-API-Key'] || h['x-api-key'] || '');
    return url + '\n' + key;
}
window.getShareKey = getShareKey;

function createGetShare(env) {
    const e = env || {};
    const now = e.now || (() => Date.now());
    const ttl = e.ttlMs === undefined ? GET_SHARE_TTL_MS : e.ttlMs;
    const entries = new Map();
    const isWrite = (input, init) => {
        const m = (init && init.method) || (input && typeof input !== 'string' && input.method) || 'GET';
        return String(m).toUpperCase() !== 'GET' && String(m).toUpperCase() !== 'HEAD';
    };
    return {
        fetch(input, init, doFetch) {
            if (isWrite(input, init)) { entries.clear(); return doFetch(input, init); }
            const key = getShareKey(input, init);
            if (key === null) return doFetch(input, init);
            const hit = entries.get(key);
            if (hit && (hit.settledAt === null || now() - hit.settledAt < ttl)) {
                hit.shared += 1;
                return hit.promise.then(r => r.clone());
            }
            const entry = { promise: null, settledAt: null, shared: 0 };
            entry.promise = Promise.resolve(doFetch(input, init));
            entries.set(key, entry);
            entry.promise.then(r => {
                if (entries.get(key) !== entry) return;
                if (r && r.ok) entry.settledAt = now();
                else entries.delete(key);
            }, () => { if (entries.get(key) === entry) entries.delete(key); });
            return entry.promise.then(r => r.clone());
        },
        // Drops every answered entry; one still in flight stays shared (it
        // is no older than the page load) unless `all` (after a write).
        clear(all) {
            if (all) { entries.clear(); return; }
            for (const [k, v] of entries) if (v.settledAt !== null) entries.delete(k);
        },
        size() { return entries.size; },
    };
}
window.createGetShare = createGetShare;

if (typeof window !== 'undefined' && typeof window.fetch === 'function' && !window.__pfmGetShare) {
    const share = createGetShare();
    const baseFetch = window.fetch.bind(window);
    window.__pfmGetShare = share;
    window.fetch = (input, init) => share.fetch(input, init, baseFetch);
}

// ---------------------------------------------------------------------------
// API Client
// ---------------------------------------------------------------------------
function createAPIClient() {
    return {
        // Same-origin: API calls go to /api/... and are proxied to the backend
        // by the web container's nginx. Works for LAN (host:8080) and external
        // HTTPS (your domain) alike. Override via window.PORTF_API_BASE if
        // ever serving the API from a different origin.
        baseURL: (typeof window !== 'undefined' && window.PORTF_API_BASE) || '',
        apiKey: localStorage.getItem('apiKey'),

        setApiKey: function(key) {
            this.apiKey = key;
            localStorage.setItem('apiKey', key);
        },

        clearApiKey: function() {
            this.apiKey = null;
            localStorage.removeItem('apiKey');
            this.clearGetCache(true);
        },

        // A page load (and its Refresh) starts with fresh answers: drop the
        // answered shared GETs (createGetShare); `all` also drops the ones in
        // flight (sign-out).
        clearGetCache: function(all) {
            if (typeof window !== 'undefined' && window.__pfmGetShare) window.__pfmGetShare.clear(!!all);
        },

        // The startup check of a stored or typed key. Never throws: resolves
        // { status } when the server answered (200 good key, 401/403 bad
        // key, anything else the server's own trouble) or { error:
        // 'network'|'timeout', message } when it did not. startupAuthAction()
        // turns this into what the app does next.
        checkApiKey: async function(key, timeoutMs) {
            const ms = timeoutMs || STARTUP_CHECK_TIMEOUT_MS;
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
            try {
                const response = await fetch(this.baseURL + '/api/v1/transactions/?limit=1', {
                    method: 'GET',
                    headers: { 'X-API-Key': key },
                    signal: ctrl ? ctrl.signal : undefined,
                });
                return { status: response.status, statusText: response.statusText || '' };
            } catch (error) {
                if (error && error.name === 'AbortError') return { error: 'timeout', message: `No answer within ${Math.round(ms / 1000)} seconds` };
                return { error: 'network', message: (error && error.message) || 'No connection' };
            } finally {
                if (timer) clearTimeout(timer);
            }
        },

        // Username/password login → returns the API key the data endpoints need
        loginWithPassword: async function(username, password) {
            let resp;
            try {
                resp = await fetch(this.baseURL + '/api/v1/auth/login-key', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password })
                });
            } catch (error) {
                throw new Error('Cannot reach the server. Please check that the backend is running.');
            }
            if (!resp.ok) {
                const err = await resp.json().catch(() => ({}));
                throw pfmHttpError(resp, err.detail || 'Login failed');
            }
            // Remember username so the Settings → Change password form can prefill it
            try { localStorage.setItem('pfm_username', username); } catch (e) { /* ignore */ }
            return (await resp.json()).api_key;
        },

        // Shared login: does the server offer one? Any trouble means no button.
        sharedLoginEnabled: async function() {
            try {
                const resp = await fetch(this.baseURL + '/api/v1/auth/sso');
                return resp.ok && (await resp.json()).enabled === true;
            } catch (e) {
                return false;
            }
        },

        // After the login server sent the browser back (/?sso=done): swap the
        // one-time HttpOnly ticket for the API key.
        sharedLoginKey: async function() {
            let resp;
            try {
                resp = await fetch(this.baseURL + '/api/v1/auth/sso/key', { method: 'POST' });
            } catch (error) {
                throw new Error('Cannot reach the server. Please check that the backend is running.');
            }
            if (!resp.ok) {
                const err = await resp.json().catch(() => ({}));
                throw pfmHttpError(resp, err.detail || 'Sign-in failed');
            }
            return (await resp.json()).api_key;
        },

        // Change password (web/shared-key model: current password is the gate)
        changePassword: async function(username, currentPassword, newPassword) {
            const resp = await fetch(this.baseURL + '/api/v1/auth/change-password-key', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, current_password: currentPassword, new_password: newPassword })
            });
            if (!resp.ok) {
                const err = await resp.json().catch(() => ({}));
                throw pfmHttpError(resp, err.detail || 'Password change failed');
            }
            return resp.json();
        },

        // First-time account creation
        registerUser: async function(username, email, password) {
            const resp = await fetch(this.baseURL + '/api/v1/auth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, email, password })
            });
            if (!resp.ok) {
                const err = await resp.json().catch(() => ({}));
                const detail = Array.isArray(err.detail)
                    ? err.detail.map(d => d.msg).join(', ')
                    : (err.detail || 'Registration failed');
                throw pfmHttpError(resp, detail);
            }
            return resp.json();
        },

        async getAssets() {
            try {
                const response = await fetch(this.baseURL + '/api/v1/assets/', {
                    headers: { 'X-API-Key': this.apiKey }
                });
                const data = await response.json();
                return Array.isArray(data) ? data : [];
            } catch (error) {
                console.error('Error loading assets:', error);
                return [];
            }
        },

        // strict: a failed call throws (the Dashboard shows the reason)
        // instead of answering an empty list.
        async getTransactions(limit = 100, portfolioId = null, { strict = false } = {}) {
            if (strict) {
                let url = this.baseURL + `/api/v1/transactions/?limit=${limit}`;
                if (portfolioId) url += `&portfolio_id=${portfolioId}`;
                const resp = await fetch(url, { headers: { 'X-API-Key': this.apiKey } });
                if (!resp.ok) {
                    const err = new Error(errorDetailFromBody(await resp.text(), 'Failed to load transactions'));
                    err.status = resp.status;
                    throw err;
                }
                const data = await resp.json();
                return Array.isArray(data) ? data : [];
            }
            try {
                let url = this.baseURL + `/api/v1/transactions/?limit=${limit}`;
                if (portfolioId) url += `&portfolio_id=${portfolioId}`;
                const response = await fetch(url, {
                    headers: { 'X-API-Key': this.apiKey }
                });
                const data = await response.json();
                return Array.isArray(data) ? data : [];
            } catch (error) {
                console.error('Error loading transactions:', error);
                return [];
            }
        },

        async getPortfolioValues() {
            const response = await fetch(this.baseURL + '/api/v1/portfolios/values', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, await response.text());
            return response.json();
        },

        async getPortfolios() {
            try {
                const response = await fetch(this.baseURL + '/api/v1/portfolios/', {
                    headers: { 'X-API-Key': this.apiKey }
                });
                const data = await response.json();
                return Array.isArray(data) ? data : [];
            } catch (error) {
                console.error('Error loading portfolios:', error);
                return [];
            }
        },

        async createPortfolio(data) {
            const response = await fetch(this.baseURL + '/api/v1/portfolios/', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(data)
            });
            if (!response.ok) throw pfmHttpError(response, await response.text());
            return response.json();
        },

        async updatePortfolio(id, data) {
            const response = await fetch(this.baseURL + `/api/v1/portfolios/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(data)
            });
            if (!response.ok) throw pfmHttpError(response, await response.text());
            return response.json();
        },

        async deleteTransaction(id) {
            const response = await fetch(this.baseURL + `/api/v1/transactions/${id}`, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, await response.text());
        },

        async getTransaction(id) {
            const response = await fetch(this.baseURL + `/api/v1/transactions/${id}`, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, await response.text());
            return response.json();
        },

        async updateTransaction(id, data) {
            const response = await fetch(this.baseURL + `/api/v1/transactions/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(data)
            });
            if (!response.ok) {
                const e = await response.json().catch(() => ({}));
                throw pfmHttpError(response, e.detail || 'Failed to update the transaction');
            }
            return response.json();
        },

        async deletePortfolio(id) {
            const response = await fetch(this.baseURL + `/api/v1/portfolios/${id}`, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, await response.text());
        },

        // strict: a failed call throws instead of answering no holdings.
        async getHoldings(portfolioId = null, { strict = false } = {}) {
            const q = (portfolioId != null && portfolioId !== 'all')
                ? `?portfolio_id=${encodeURIComponent(portfolioId)}` : '';
            if (strict) {
                const resp = await fetch(this.baseURL + '/api/v1/portfolios/holdings' + q, {
                    headers: { 'X-API-Key': this.apiKey }
                });
                if (!resp.ok) {
                    const err = new Error(errorDetailFromBody(await resp.text(), 'Failed to load holdings'));
                    err.status = resp.status;
                    throw err;
                }
                return resp.json();
            }
            try {
                const response = await fetch(this.baseURL + '/api/v1/portfolios/holdings' + q, {
                    headers: { 'X-API-Key': this.apiKey }
                });
                const data = await response.json();
                return data;
            } catch (error) {
                console.error('Error loading holdings:', error);
                return { holdings: [], summary: {} };
            }
        },

        async extractTransactions(text) {
            const response = await fetch(this.baseURL + '/api/v1/llm/extract-transactions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ text })
            });
            if (!response.ok) {
                throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Extraction failed'));
            }
            return response.json();
        },

        async uploadBrokerFile(broker, file) {
            const form = new FormData();
            form.append('broker', broker);
            form.append('file', file);
            const response = await fetch(this.baseURL + '/api/v1/import/upload', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey },
                body: form
            });
            if (!response.ok) {
                const err = await response.text();
                throw pfmHttpError(response, `Parse failed: ${err}`);
            }
            return response.json();
        },

        // claimed: importClaimedIds(...), the stored rows paired with
        // preview rows left out of this save.
        async saveImportedTransactions(transactions, bookings = [], portfolioId = null, duplicateAction = 'skip', deposits = [], claimed = {}) {
            const response = await fetch(this.baseURL + '/api/v1/import/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ transactions, bookings, deposits, portfolio_id: portfolioId, duplicate_action: duplicateAction, ...claimed })
            });
            if (!response.ok) {
                const err = await response.text();
                throw pfmHttpError(response, `Save failed: ${err}`);
            }
            return response.json();
        },

        async uploadBankStatement(file, accountPortfolioId, accountName) {
            const form = new FormData();
            form.append('file', file);
            if (accountPortfolioId) form.append('account_portfolio_id', accountPortfolioId);
            if (accountName) form.append('account_name', accountName);
            const response = await fetch(this.baseURL + '/api/v1/spending/upload', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey },
                body: form
            });
            if (!response.ok) {
                let detail = 'Parse failed';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        // One-call import of a statement file into an existing account: the
        // bank or the broker import-file endpoint, by the account's type.
        async importStatementFile(account, file) {
            const form = new FormData();
            form.append('file', file, file.name);
            form.append('portfolio_id', account.id);
            const path = account.account_type === 'bank'
                ? '/api/v1/spending/import-file'
                : '/api/v1/import/import-file';
            const response = await fetch(this.baseURL + path, {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey },
                body: form
            });
            if (!response.ok) {
                throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Import failed'));
            }
            return response.json();
        },
        // Undo one import (the batch an import response names in `undo`).
        async undoImport(batchId) {
            const response = await fetch(this.baseURL + '/api/v1/import/undo/' + encodeURIComponent(batchId), {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey },
            });
            if (!response.ok) throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Could not undo the import'));
            return response.json();
        },
        async saveSpendingTransactions(accountPortfolioId, rows, duplicateAction = 'skip') {
            const response = await fetch(this.baseURL + '/api/v1/spending/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ account_portfolio_id: accountPortfolioId, rows, duplicate_action: duplicateAction })
            });
            if (!response.ok) {
                let detail = 'Save failed';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async suggestSpendingCategories(rows) {
            const response = await fetch(this.baseURL + '/api/v1/spending/suggest-categories', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ rows })
            });
            if (!response.ok) {
                let detail = 'Suggestion failed';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async getSpendingTransactions(params = {}) {
            // Array values (e.g. categories: ['A', 'B']) must become repeated
            // query params (?categories=A&categories=B) for FastAPI's
            // List[str] params -- URLSearchParams(plainObject) would instead
            // stringify the array as one comma-joined value.
            const qsParams = new URLSearchParams();
            Object.entries(params).forEach(([key, value]) => {
                if (value === undefined || value === null || value === '') return;
                if (Array.isArray(value)) value.forEach(v => qsParams.append(key, v));
                else qsParams.append(key, value);
            });
            const qs = qsParams.toString();
            const response = await fetch(this.baseURL + '/api/v1/spending/' + (qs ? '?' + qs : ''), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to load spending transactions');
            return response.json();
        },
        // The transfer matcher can only pair a counterpart that was actually
        // imported, so a genuine move to an untracked account needs to be
        // settled by hand or it counts as spending forever.
        async setSpendingTransferFlag(id, isTransfer) {
            const response = await fetch(this.baseURL + '/api/v1/spending/' + id, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ is_transfer: isTransfer })
            });
            if (!response.ok) {
                let detail = 'Failed to update transfer flag';
                try { const body = await response.json(); detail = body.detail || detail; }
                catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async updateSpendingCategory(id, category) {
            const response = await fetch(this.baseURL + '/api/v1/spending/' + id, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ category })
            });
            if (!response.ok) {
                let detail = 'Failed to update category';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async rescanTransfers() {
            const response = await fetch(this.baseURL + '/api/v1/spending/rescan-transfers', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) {
                let detail = 'Failed to rescan transfers';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        // Names the owner's own accounts as they appear in bank descriptions,
        // so a one-legged transfer to an untracked account is still flagged.
        async getOwnAccountPatterns() {
            return this._ownAccountsRequest('GET', '/own-account-patterns');
        },
        async setOwnAccountPatterns(patterns) {
            return this._ownAccountsRequest('PUT', '/own-account-patterns', { patterns });
        },
        async previewOwnAccountPattern(pattern) {
            return this._ownAccountsRequest('POST', '/own-account-patterns/preview', { pattern });
        },
        async _ownAccountsRequest(method, path, body) {
            const headers = { 'X-API-Key': this.apiKey };
            if (body !== undefined) headers['Content-Type'] = 'application/json';
            const response = await fetch(this.baseURL + '/api/v1/spending' + path, {
                method,
                headers,
                body: body === undefined ? undefined : JSON.stringify(body)
            });
            if (!response.ok) {
                let detail = 'Request failed';
                try {
                    const err = await response.json();
                    detail = err.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async rescanCategories(ids) {
            const response = await fetch(this.baseURL + '/api/v1/spending/rescan-categories', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(ids ? { ids } : {})
            });
            if (!response.ok) {
                let detail = 'Failed to rescan categories';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async getSpendingRules() {
            const response = await fetch(this.baseURL + '/api/v1/spending/rules', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) {
                let detail = 'Failed to load rules';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        // sort: 'status' (default) or 'yearly_cost'
        async getSpendingRecurring({ includeEnded = false, sort = 'status' } = {}) {
            const params = [];
            if (includeEnded) params.push('include_ended=true');
            if (sort && sort !== 'status') params.push('sort=' + encodeURIComponent(sort));
            const qs = params.length ? '?' + params.join('&') : '';
            const response = await fetch(this.baseURL + '/api/v1/spending/recurring' + qs, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to load recurring charges');
            return response.json();
        },
        // status: 'cancelled' | 'paid_elsewhere'
        async setRecurringResolution({ portfolio_id, merchant, status, note }) {
            const response = await fetch(this.baseURL + '/api/v1/spending/recurring/resolution', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ portfolio_id, merchant, status, note: note || null })
            });
            if (!response.ok) throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Failed to save'));
            return response.json();
        },
        async clearRecurringResolution(portfolioId, merchant) {
            const qs = '?portfolio_id=' + encodeURIComponent(portfolioId) + '&merchant=' + encodeURIComponent(merchant);
            const response = await fetch(this.baseURL + '/api/v1/spending/recurring/resolution' + qs, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Failed to clear'));
            return response.json();
        },
        // month: 'YYYY-MM' (default: the last complete month)
        async getMonthClose(month) {
            const qs = month ? '?month=' + encodeURIComponent(month) : '';
            const response = await fetch(this.baseURL + '/api/v1/spending/month-close' + qs, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Failed to load the month close'));
            return response.json();
        },
        async closeMonth({ month, notes, force }) {
            const response = await fetch(this.baseURL + '/api/v1/spending/month-close', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ month, notes: notes || null, force: !!force })
            });
            if (!response.ok) {
                const err = new Error(errorDetailFromBody(await response.text(), 'Failed to close the month'));
                err.status = response.status;
                throw err;
            }
            return response.json();
        },
        async reopenMonth(month) {
            const response = await fetch(this.baseURL + '/api/v1/spending/month-close?month=' + encodeURIComponent(month), {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Failed to reopen the month'));
            return response.json();
        },
        async getSpendingCategories() {
            const response = await fetch(this.baseURL + '/api/v1/spending/categories', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to load categories');
            return response.json();
        },
        async createSpendingCategory(name, parentName) {
            const response = await fetch(this.baseURL + '/api/v1/spending/categories', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ name, parent_name: parentName })
            });
            if (!response.ok) {
                let detail = 'Failed to create category';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async getSpendingCategoryTree() {
            const response = await fetch(this.baseURL + '/api/v1/spending/categories/tree', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to load category tree');
            return response.json();
        },
        async getSpendingTrend(months = 12) {
            const response = await fetch(this.baseURL + `/api/v1/spending/trend?months=${months}`, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to load spending trend');
            return response.json();
        },
        // Cost control: JSON GETs under /spending/ (compare, anomalies, tiers,
        // forecast). Params with null/empty values are left out.
        async _spendingGet(path, params, failMessage) {
            const qs = new URLSearchParams();
            Object.entries(params || {}).forEach(([key, value]) => {
                if (value !== undefined && value !== null && value !== '') qs.append(key, value);
            });
            const query = qs.toString();
            const response = await fetch(this.baseURL + '/api/v1/spending/' + path + (query ? '?' + query : ''), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, errorDetailFromBody(await response.text(), failMessage));
            return response.json();
        },
        async getSpendingCompare(params) {
            return this._spendingGet('compare', params, 'Failed to load the comparison');
        },
        async getSpendingAnomalies(days = 60) {
            return this._spendingGet('anomalies', { days }, 'Failed to load unusual charges');
        },
        async getSpendingTiers(months = 12) {
            return this._spendingGet('tiers', { months }, 'Failed to load the spending tiers');
        },
        // `extra` is the unsaved what-if: {amount, date, kind}; tax can be left out.
        async getCashflowForecast(months = 12, extra = null, includeTax = true) {
            const params = { months };
            if (extra) {
                params.extra_amount = extra.amount;
                params.extra_date = extra.date;
                params.extra_kind = extra.kind;
            }
            if (!includeTax) params.include_tax = 'false';
            return this._spendingGet('forecast', params, 'Failed to load the cash-flow forecast');
        },
        // JSON writes under /spending/ (planned items, queue classification).
        async _spendingSend(method, path, body, failMessage) {
            const response = await fetch(this.baseURL + '/api/v1/spending/' + path, {
                method,
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
            if (!response.ok) throw pfmHttpError(response, errorDetailFromBody(await response.text(), failMessage));
            return response.json();
        },
        async getPlannedItems(includeDone = true) {
            return this._spendingGet('planned', { include_done: includeDone ? 'true' : 'false' }, 'Failed to load planned items');
        },
        async createPlannedItem(payload) {
            return this._spendingSend('POST', 'planned', payload, 'Failed to add the planned item');
        },
        async updatePlannedItem(id, payload) {
            return this._spendingSend('PUT', 'planned/' + id, payload, 'Failed to update the planned item');
        },
        async deletePlannedItem(id) {
            return this._spendingSend('DELETE', 'planned/' + id, undefined, 'Failed to delete the planned item');
        },
        async getUncategorizedQueue(limit = 20, months = 12) {
            return this._spendingGet('uncategorized-queue', { limit, months }, 'Failed to load the uncategorised queue');
        },
        async classifyUncategorizedGroup(payload) {
            return this._spendingSend('POST', 'uncategorized-queue/classify', payload, 'Failed to classify the group');
        },
        async getSpendingYear(year) {
            return this._spendingGet('year', { year }, 'Failed to load the year view');
        },
        // One-off rows still count in every total; averages and baselines skip them.
        async setSpendingOneOff(id, oneOff) {
            const response = await fetch(this.baseURL + '/api/v1/spending/' + id, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ one_off: !!oneOff })
            });
            if (!response.ok) throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Failed to update the one-off flag'));
            return response.json();
        },
        async getSpendingCategoryBreakdown(parent, days) {
            const response = await fetch(
                this.baseURL + `/api/v1/spending/categories/breakdown?parent=${encodeURIComponent(parent)}&days=${days}`,
                { headers: { 'X-API-Key': this.apiKey } }
            );
            if (!response.ok) {
                let detail = 'Failed to load category breakdown';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                const error = new Error(detail);
                error.status = response.status;
                throw error;
            }
            return response.json();
        },
        async reparentSpendingCategory(name, newParentName) {
            const response = await fetch(
                this.baseURL + '/api/v1/spending/categories/' + encodeURIComponent(name) + '/parent',
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                    body: JSON.stringify({ new_parent_name: newParentName })
                }
            );
            if (!response.ok) {
                let detail = 'Failed to move category';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async renameSpendingCategory(oldName, newName) {
            const response = await fetch(
                this.baseURL + '/api/v1/spending/categories/' + encodeURIComponent(oldName),
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                    body: JSON.stringify({ new_name: newName })
                }
            );
            if (!response.ok) {
                let detail = 'Failed to rename category';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async createSpendingRule(pattern, category, conditions = {}) {
            const response = await fetch(this.baseURL + '/api/v1/spending/rules', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ pattern, category, ...conditions })
            });
            if (!response.ok) {
                let detail = 'Failed to create rule';
                try {
                    detail = apiErrorDetail(await response.json(), detail);
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        // Rows a not-yet-saved rule would match (count + up to 10 examples).
        async previewSpendingRule(payload) {
            const response = await fetch(this.baseURL + '/api/v1/spending/rules/preview', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!response.ok) {
                let detail = 'Failed to preview rule';
                try { detail = apiErrorDetail(await response.json(), detail); }
                catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async deleteSpendingRule(id) {
            const response = await fetch(this.baseURL + '/api/v1/spending/rules/' + id, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) {
                let detail = 'Failed to delete rule';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async updateSpendingRule(id, payload) {
            const response = await fetch(this.baseURL + '/api/v1/spending/rules/' + id, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!response.ok) {
                let detail = 'Failed to update rule';
                try {
                    detail = apiErrorDetail(await response.json(), detail);
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async getSpendingSummary(days = 30) {
            const response = await fetch(this.baseURL + '/api/v1/spending/summary?days=' + days, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) {
                let detail = 'Failed to load spending summary';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },
        async deleteSpendingTransaction(id) {
            const response = await fetch(this.baseURL + '/api/v1/spending/' + id, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) {
                let detail = 'Failed to delete transaction';
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                throw pfmHttpError(response, detail);
            }
            return response.json();
        },

        // ── Budget ─────────────────────────────────────────────────
        // All of these share one error shape: FastAPI's `detail` when the
        // response carries JSON, a generic message otherwise.
        async _budgetFetch(path, options = {}, fallback = 'Budget request failed') {
            const headers = { 'X-API-Key': this.apiKey };
            if (options.body) headers['Content-Type'] = 'application/json';
            const response = await fetch(this.baseURL + '/api/v1/budgets' + path, {
                ...options,
                headers
            });
            if (!response.ok) {
                let detail = fallback;
                try {
                    const body = await response.json();
                    detail = body.detail || detail;
                } catch (e) { /* response wasn't JSON, use the generic message */ }
                const error = new Error(detail);
                error.status = response.status;
                throw error;
            }
            return response.json();
        },
        async getBudgets() {
            return this._budgetFetch('/', {}, 'Failed to load budgets');
        },
        async getBudget(id) {
            return this._budgetFetch('/' + id, {}, 'Failed to load budget');
        },
        async createBudget(payload) {
            return this._budgetFetch('/', { method: 'POST', body: JSON.stringify(payload) }, 'Failed to create budget');
        },
        async updateBudget(id, payload) {
            return this._budgetFetch('/' + id, { method: 'PUT', body: JSON.stringify(payload) }, 'Failed to update budget');
        },
        async deleteBudget(id) {
            return this._budgetFetch('/' + id, { method: 'DELETE' }, 'Failed to delete budget');
        },
        async activateBudget(id) {
            return this._budgetFetch('/' + id + '/activate', { method: 'POST' }, 'Failed to activate budget');
        },
        async getBudgetLines(id) {
            return this._budgetFetch('/' + id + '/lines', {}, 'Failed to load budget lines');
        },
        async createBudgetLine(id, payload) {
            return this._budgetFetch('/' + id + '/lines', { method: 'POST', body: JSON.stringify(payload) }, 'Failed to add budget line');
        },
        async updateBudgetLine(id, lineId, payload) {
            return this._budgetFetch('/' + id + '/lines/' + lineId, { method: 'PUT', body: JSON.stringify(payload) }, 'Failed to update budget line');
        },
        async deleteBudgetLine(id, lineId) {
            return this._budgetFetch('/' + id + '/lines/' + lineId, { method: 'DELETE' }, 'Failed to delete budget line');
        },
        async bulkUpsertBudgetLines(id, lines) {
            return this._budgetFetch('/' + id + '/lines/bulk', { method: 'POST', body: JSON.stringify({ lines }) }, 'Failed to save budget lines');
        },
        async getBudgetVariance(id, months = 6, endMonth = null) {
            const params = new URLSearchParams({ months: String(months) });
            if (endMonth) params.append('end_month', endMonth);
            return this._budgetFetch('/' + id + '/variance?' + params.toString(), {}, 'Failed to load budget variance');
        },
        async getBudgetSeedProposals(id, months = 12) {
            return this._budgetFetch('/' + id + '/seed-proposals?months=' + months, {}, 'Failed to load suggestions');
        },
        async getBudgetSummary() {
            return this._budgetFetch('/summary', {}, 'Failed to load budget summary');
        },

        async sendChat(message, sessionId, tier, webSearch) {
            const body = { message, session_id: sessionId, live: false };
            if (tier) body.tier = tier;
            if (webSearch) body.web_search = true;
            const response = await fetch(this.baseURL + '/api/v1/llm/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!response.ok) {
                throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Chat failed'));
            }
            return response.json();
        },

        async getChatModels() {
            const response = await fetch(this.baseURL + '/api/v1/llm/chat/models', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) {
                throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Failed to load models'));
            }
            return response.json();
        },

        async getLogs(params = {}) {
            const qs = new URLSearchParams({ limit: '200', ...params }).toString();
            const response = await fetch(this.baseURL + '/api/v1/system/logs?' + qs, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) {
                throw pfmHttpError(response, errorDetailFromBody(await response.text(), 'Failed to load logs'));
            }
            return response.json();
        },

        async listChatSessions() {
            const response = await fetch(this.baseURL + '/api/v1/llm/chat/sessions', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to load sessions');
            return response.json();
        },

        async createChatSession(name) {
            const response = await fetch(this.baseURL + '/api/v1/llm/chat/sessions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ name })
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to create session');
            return response.json();
        },

        async deleteChatSession(id) {
            const response = await fetch(this.baseURL + '/api/v1/llm/chat/sessions/' + id, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok && response.status !== 404) throw pfmHttpError(response, 'Failed to delete session');
        },

        async renameChatSession(id, name) {
            const response = await fetch(this.baseURL + '/api/v1/llm/chat/sessions/' + id, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ name })
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to rename session');
            return response.json();
        },

        async getChatSessionMessages(id) {
            const response = await fetch(this.baseURL + '/api/v1/llm/chat/sessions/' + id + '/messages', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, 'Failed to load messages');
            return response.json();
        },

        // Saved reports (/saved-reports) and the thread-to-report writer. Errors
        // carry .status so a page can tell "not there" (404) from a failure.
        async _reportFetch(path, opts = {}, fallback = 'Request failed') {
            const headers = { 'X-API-Key': this.apiKey };
            if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
            const response = await fetch(this.baseURL + path, {
                method: opts.method || 'GET',
                headers,
                body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
            });
            if (!response.ok) {
                const err = new Error(errorDetailFromBody(await response.text(), fallback));
                err.status = response.status;
                throw err;
            }
            if (response.status === 204) return null;
            return response.json();
        },
        async listReports() {
            return this._reportFetch('/api/v1/saved-reports/', {}, 'Failed to load reports');
        },
        async getReport(id) {
            return this._reportFetch('/api/v1/saved-reports/' + encodeURIComponent(id), {}, 'Failed to load report');
        },
        async createReport(data) {
            return this._reportFetch('/api/v1/saved-reports/', { method: 'POST', body: data }, 'Failed to save report');
        },
        async updateReport(id, data) {
            return this._reportFetch('/api/v1/saved-reports/' + encodeURIComponent(id), { method: 'PUT', body: data }, 'Failed to update report');
        },
        async deleteReport(id) {
            return this._reportFetch('/api/v1/saved-reports/' + encodeURIComponent(id), { method: 'DELETE' }, 'Failed to delete report');
        },
        async writeReportFromSession(sessionId, data = {}) {
            return this._reportFetch('/api/v1/llm/chat/sessions/' + encodeURIComponent(sessionId) + '/report',
                { method: 'POST', body: data }, 'Failed to write report');
        },

        // Spending category essentiality (fixed / flexible / optional)
        async setCategoryEssentiality(name, essentiality) {
            return this._reportFetch('/api/v1/spending/categories/' + encodeURIComponent(name) + '/essentiality',
                { method: 'PUT', body: { essentiality } }, 'Failed to save essentiality');
        },
        async suggestCategoryEssentiality() {
            return this._reportFetch('/api/v1/spending/categories/suggest-essentiality',
                { method: 'POST' }, 'Failed to get suggestions');
        },

        exportUrl(format) {
            return `${this.baseURL}/api/v1/export/${format}`;
        },

        async createAsset(assetData) {
            try {
                const response = await fetch(this.baseURL + '/api/v1/assets/', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-API-Key': this.apiKey
                    },
                    body: JSON.stringify(assetData)
                });

                if (response.status === 201) {
                    return response.json();
                }
                // The server's own sentence ("Asset with symbol … already
                // exists"), never the raw JSON body.
                const e = await response.json().catch(() => ({}));
                throw pfmHttpError(response, e.detail || 'Failed to create the asset');
            } catch (error) {
                console.error('Error creating asset:', error);
                throw error;
            }
        },

        async resolveAssetTickers() {
            const r = await fetch(this.baseURL + '/api/v1/assets/resolve-tickers', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey },
            });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },

        async getBookings() {
            const resp = await fetch(this.baseURL + '/api/v1/bookings/', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load bookings');
            return resp.json();
        },

        async getNetworth() {
            const resp = await fetch(this.baseURL + '/api/v1/networth/', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load net worth');
            return resp.json();
        },
        async createManualAsset(payload) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to add');
            return resp.json();
        },
        async updateManualAsset(id, payload) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/' + id, {
                method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to update');
            return resp.json();
        },
        async deleteManualAsset(id) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/' + id, { method: 'DELETE', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to delete');
            return resp.json().catch(() => ({}));
        },
        async getDeployable() {
            const resp = await fetch(this.baseURL + '/api/v1/allocate/deployable', {
                method: 'GET', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load deployable cash');
            return resp.json().catch(() => ({}));
        },
        async getNextEuro(amount) {
            const q = (amount === undefined || amount === null || amount === '') ? '' : '?amount=' + encodeURIComponent(amount);
            const resp = await fetch(this.baseURL + '/api/v1/allocate/next-euro' + q, {
                method: 'GET', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load next-euro proposal');
            return resp.json().catch(() => ({}));
        },
        async getAllocatorSettings() {
            const resp = await fetch(this.baseURL + '/api/v1/allocate/settings', {
                method: 'GET', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load allocator settings');
            return resp.json().catch(() => ({}));
        },
        async updateAllocatorSettings(body) {
            const resp = await fetch(this.baseURL + '/api/v1/allocate/settings', {
                method: 'PUT', headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            if (!resp.ok) {
                const d = (await resp.json().catch(() => ({}))).detail;
                throw pfmHttpError(resp, typeof d === 'string' ? d : (Array.isArray(d) ? d.map(x => (x && x.msg) || JSON.stringify(x)).join('; ') : (d && d.msg) || 'Failed to save allocator settings'));
            }
            return resp.json().catch(() => ({}));
        },
        async getRetirementReadiness() {
            const resp = await fetch(this.baseURL + '/api/v1/retirement/readiness', {
                method: 'GET', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load retirement readiness');
            return resp.json().catch(() => ({}));
        },
        async getRetirementPlan() {
            const resp = await fetch(this.baseURL + '/api/v1/retirement/plan', {
                method: 'GET', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load retirement plan');
            return resp.json().catch(() => ({}));
        },
        async updateRetirementPlan(body) {
            const resp = await fetch(this.baseURL + '/api/v1/retirement/plan', {
                method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to save retirement plan');
            return resp.json().catch(() => ({}));
        },
        async getRetirementIncomes() {
            const resp = await fetch(this.baseURL + '/api/v1/retirement/incomes', {
                method: 'GET', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load retirement incomes');
            return resp.json().catch(() => ({}));
        },
        async createRetirementIncome(body) {
            const resp = await fetch(this.baseURL + '/api/v1/retirement/incomes', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to add income');
            return resp.json().catch(() => ({}));
        },
        async updateRetirementIncome(id, body) {
            const resp = await fetch(this.baseURL + '/api/v1/retirement/incomes/' + id, {
                method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to update income');
            return resp.json().catch(() => ({}));
        },
        async deleteRetirementIncome(id) {
            const resp = await fetch(this.baseURL + '/api/v1/retirement/incomes/' + id, {
                method: 'DELETE', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to delete income');
            return resp.json().catch(() => ({}));
        },
        async getBalanceSheet() {
            const resp = await fetch(this.baseURL + '/api/v1/networth/balance-sheet', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load balance sheet');
            return resp.json().catch(() => ({}));
        },
        // Saved Wealth Simulator scenarios (projection + tracking server-side).
        async getWealthScenarios() {
            const resp = await fetch(this.baseURL + '/api/v1/wealth-scenarios/', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load scenarios');
            return resp.json();
        },
        async getWealthPrefill() {
            const resp = await fetch(this.baseURL + '/api/v1/wealth-scenarios/prefill', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to read your data');
            return resp.json();
        },
        async getWealthScenario(id) {
            const resp = await fetch(this.baseURL + '/api/v1/wealth-scenarios/' + id, { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load scenario');
            return resp.json();
        },
        async createWealthScenario(body) {
            const resp = await fetch(this.baseURL + '/api/v1/wealth-scenarios/', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to save scenario');
            return resp.json();
        },
        async updateWealthScenario(id, body) {
            const resp = await fetch(this.baseURL + '/api/v1/wealth-scenarios/' + id, {
                method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to update scenario');
            return resp.json();
        },
        async rebaselineWealthScenario(id) {
            const resp = await fetch(this.baseURL + '/api/v1/wealth-scenarios/' + id + '/rebaseline', {
                method: 'POST', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to re-baseline scenario');
            return resp.json();
        },
        async deleteWealthScenario(id) {
            const resp = await fetch(this.baseURL + '/api/v1/wealth-scenarios/' + id, {
                method: 'DELETE', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to delete scenario');
            return resp.json();
        },
        async getLoans() {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load loans');
            return resp.json().catch(() => ({}));
        },
        async createLoan(body) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to add loan');
            return resp.json().catch(() => ({}));
        },
        async updateLoan(id, body) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans/' + id, {
                method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to update loan');
            return resp.json().catch(() => ({}));
        },
        async deleteLoan(id) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans/' + id, { method: 'DELETE', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to delete loan');
            return resp.json().catch(() => ({}));
        },
        async getLoanOverview(id, category) {
            const q = category ? '?category=' + encodeURIComponent(category) : '';
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans/' + id + '/overview' + q, { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load loan overview');
            return resp.json().catch(() => ({}));
        },
        async detectLoan(query) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans/detect' + (query ? '?' + query : ''), { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to look at the bank rows');
            return resp.json().catch(() => ({}));
        },
        async createLoanRatePeriod(loanId, body) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans/' + loanId + '/rate-periods', {
                method: 'POST', headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to add the period');
            return resp.json().catch(() => ({}));
        },
        async updateLoanRatePeriod(loanId, periodId, body) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans/' + loanId + '/rate-periods/' + periodId, {
                method: 'PUT', headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to update the period');
            return resp.json().catch(() => ({}));
        },
        // Utilities page. A 409 carries {message, id} as its detail.
        async _utilities(path, opts, what) {
            const resp = await fetch(this.baseURL + '/api/v1/utilities' + path, Object.assign({}, opts, {
                headers: Object.assign({ 'X-API-Key': this.apiKey }, (opts && opts.headers) || {}) }));
            if (!resp.ok) {
                const detail = (await resp.json().catch(() => ({}))).detail;
                throw pfmHttpError(resp, (detail && detail.message) || detail || what);
            }
            return resp.json();
        },
        _utilitiesJson(method, path, body, what) {
            return this._utilities(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, what);
        },
        async getUtilitySummary() { return this._utilities('/summary?months=24', {}, 'Failed to load the summary'); },
        async getUtilityBills() { return this._utilities('/bills', {}, 'Failed to load the bills'); },
        async parseUtilityBill(file) {
            const body = new FormData();
            body.append('file', file);
            return this._utilities('/parse', { method: 'POST', body }, 'Failed to read the file');
        },
        async createUtilityBill(body) { return this._utilitiesJson('POST', '/bills', body, 'Failed to save the bill'); },
        async updateUtilityBill(id, body) { return this._utilitiesJson('PUT', '/bills/' + id, body, 'Failed to save the bill'); },
        async deleteUtilityBill(id) { return this._utilities('/bills/' + id, { method: 'DELETE' }, 'Failed to delete the bill'); },
        async getUtilityCandidates(id) { return this._utilities('/bills/' + id + '/candidates', {}, 'Failed to look at the bank rows'); },
        async linkUtilityBill(id, spendingId) { return this._utilitiesJson('PUT', '/bills/' + id + '/link', { spending_id: spendingId }, 'Failed to change the link'); },
        async deleteLoanRatePeriod(loanId, periodId) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans/' + loanId + '/rate-periods/' + periodId, {
                method: 'DELETE', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to delete the period');
            return resp.json().catch(() => ({}));
        },
        async getLoanWhatIf(id, query) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/loans/' + id + '/what-if' + (query ? '?' + query : ''), { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to calculate');
            return resp.json().catch(() => ({}));
        },
        async getValuations() {
            const resp = await fetch(this.baseURL + '/api/v1/networth/valuations', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to load valuations');
            return resp.json().catch(() => ({}));
        },
        async createValuation(body) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/valuations', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to add valuation');
            return resp.json().catch(() => ({}));
        },
        async deleteValuation(pid) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/valuations/' + pid, { method: 'DELETE', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to delete valuation');
            return resp.json().catch(() => ({}));
        },
        async refreshValuations() {
            const resp = await fetch(this.baseURL + '/api/v1/networth/valuations/refresh', { method: 'POST', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to refresh valuations');
            return resp.json().catch(() => ({}));
        },

        async getDeposits() {
            const resp = await fetch(this.baseURL + '/api/v1/deposits/', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load deposits');
            return resp.json();
        },
        async createDeposit(payload) {
            const resp = await fetch(this.baseURL + '/api/v1/deposits/', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to create deposit');
            return resp.json();
        },
        async deleteDeposit(id) {
            const resp = await fetch(this.baseURL + '/api/v1/deposits/' + id, { method: 'DELETE', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to delete deposit');
            return resp.json().catch(() => ({}));
        },
        async getCashflow() {
            const resp = await fetch(this.baseURL + '/api/v1/networth/cashflow', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load cash flow');
            return resp.json();
        },
        async createCashflowEntry(payload) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/cashflow', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to add entry');
            return resp.json();
        },
        async deleteCashflowEntry(id) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/cashflow/' + id, { method: 'DELETE', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to delete entry');
            return resp.json().catch(() => ({}));
        },
        async matureDeposit(id, payload) {
            const resp = await fetch(this.baseURL + '/api/v1/deposits/' + id + '/mature', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to mature deposit');
            return resp.json();
        },
        async extractDepositsLLM(text) {
            const resp = await fetch(this.baseURL + '/api/v1/llm/extract-deposits', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ text })
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'LLM extraction failed');
            return resp.json();
        },

        async getTaxReport(year) {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/tax-report' + (year ? `?year=${year}` : ''), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load tax report');
            return resp.json();
        },

        async getTaxOptimizer(year) {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/tax-optimizer' + (year ? `?year=${year}` : ''), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load tax optimizer');
            return resp.json();
        },

        async getForeignAssets(year) {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/foreign-assets' + (year ? `?year=${year}` : ''), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async saveForeignDeclaration(year, block, body) {
            const resp = await fetch(this.baseURL + `/api/v1/analytics/foreign-assets/declarations/${year}/${block}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async deleteForeignDeclaration(year, block) {
            const resp = await fetch(this.baseURL + `/api/v1/analytics/foreign-assets/declarations/${year}/${block}`, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
        },

        async getResearchAlerts() {
            const resp = await fetch(this.baseURL + '/api/v1/research/alerts/check', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to check alerts');
            return resp.json();
        },

        async getWatchlistAlerts() {
            const resp = await fetch(this.baseURL + '/api/v1/watchlist/alerts/check', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to check watchlist alerts');
            return resp.json();
        },

        // The Dashboard's first screen in one call: KPI figures, bridge
        // parts and the attention strip's groups, each part {ok, error, data}.
        async getDashboardSummary() {
            const resp = await fetch(this.baseURL + '/api/v1/dashboard/summary', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) {
                const err = new Error(errorDetailFromBody(await resp.text(), 'Failed to load the dashboard'));
                err.status = resp.status;
                throw err;
            }
            return resp.json();
        },

        async getDataFreshness() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/data-freshness', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to check data freshness');
            return resp.json();
        },

        async getUpdateRuns(limit = 20) {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/update-runs?limit=' + limit, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load update runs');
            return resp.json();
        },

        async getDQReconciliation() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/dq/reconciliation', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load reconciliation data');
            return resp.json();
        },

        // The broker's own cash balance for the Data quality cash check.
        async putBrokerCash(portfolioId, body) {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/dq/broker-cash/' + encodeURIComponent(portfolioId), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to save the broker cash'));
            return resp.json();
        },

        async deleteBrokerCash(portfolioId) {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/dq/broker-cash/' + encodeURIComponent(portfolioId), {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to clear the broker cash');
            return resp.json();
        },

        async getDQDuplicates() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/dq/duplicates', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load duplicates');
            return resp.json();
        },

        async getDQSuspicious() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/dq/suspicious', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load suspicious patterns');
            return resp.json();
        },

        // status: 'open' (default) hides checked/snoozed items; 'all' returns
        // every item with its status/ack. Both carry {summary, acks}.
        // grouped: fold families of 3+ open items into one group entry and add
        // `top` (the first 5 open entries).
        async getActionItems(status = 'open', { grouped = false } = {}) {
            const qs = '?status=' + encodeURIComponent(status) + (grouped ? '&grouped=true' : '');
            const resp = await fetch(this.baseURL + '/api/v1/action-items/' + qs, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load action items');
            return resp.json();
        },

        async getNetworthSnapshots(months = 24) {
            const resp = await fetch(this.baseURL + '/api/v1/networth/history?months=' + encodeURIComponent(months), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to load net-worth history'));
            return resp.json();
        },

        // start/end: 'YYYY-MM-DD' (both optional; the server snaps to stored snapshots)
        async getNetworthSnapshotChange(start, end) {
            const params = [];
            if (start) params.push('start=' + encodeURIComponent(start));
            if (end) params.push('end=' + encodeURIComponent(end));
            const resp = await fetch(this.baseURL + '/api/v1/networth/history/change' + (params.length ? '?' + params.join('&') : ''), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to load what changed'));
            return resp.json();
        },

        async takeNetworthSnapshot() {
            const resp = await fetch(this.baseURL + '/api/v1/networth/history/snapshot', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Snapshot failed'));
            return resp.json();
        },

        // Held positions with the biggest latest price move: {up, down, as_of, counted, skipped}
        async getMovers(limit = 3) {
            const resp = await fetch(this.baseURL + '/api/v1/portfolios/movers?limit=' + encodeURIComponent(limit), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to load the movers'));
            return resp.json();
        },

        // Dashboard layout: {order: [block id], hidden: [block id]}; empty = default.
        async getDashboardLayout() {
            const resp = await fetch(this.baseURL + '/api/v1/system/dashboard-layout', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to load the dashboard layout'));
            return resp.json();
        },

        async saveDashboardLayout(layout) {
            const resp = await fetch(this.baseURL + '/api/v1/system/dashboard-layout', {
                method: 'PUT',
                headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' },
                // lead: the lead tile's figure, left out when it is the default.
                body: JSON.stringify(Object.assign({ order: layout.order || [], hidden: layout.hidden || [] }, layout.lead ? { lead: layout.lead } : {}))
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to save the dashboard layout'));
            return resp.json();
        },

        async getActionItemAcks() {
            const resp = await fetch(this.baseURL + '/api/v1/action-items/acks', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to load follow-up state'));
            return (await resp.json()).acks || {};
        },

        // {id, status: 'open'|'checked'|'snoozed', note?, days?, until?}
        async setActionItemStatus(body) {
            const resp = await fetch(this.baseURL + '/api/v1/action-items/ack', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to save follow-up state'));
            return resp.json();
        },

        // {ids: [...], status, note?, days?, until?} → {status, ids written}
        async setActionItemStatusBulk(body) {
            const resp = await fetch(this.baseURL + '/api/v1/action-items/ack/bulk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Failed to save follow-up state'));
            return resp.json();
        },

        async deleteBooking(id) {
            const resp = await fetch(this.baseURL + '/api/v1/bookings/' + id, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to delete booking');
            return resp.json().catch(() => ({}));
        },

        async createTransaction(payload) {
            const resp = await fetch(this.baseURL + '/api/v1/transactions/', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!resp.ok) {
                const e = await resp.json().catch(() => ({}));
                throw pfmHttpError(resp, e.detail || 'Failed to create transaction');
            }
            return resp.json();
        },

        // GET /transactions/duplicate-check: {possible_duplicate} for a
        // transaction about to be entered by hand. Writes nothing.
        async checkTransactionDuplicate(payload) {
            const q = new URLSearchParams();
            ['asset_id', 'portfolio_id', 'transaction_type', 'quantity', 'price', 'transaction_date'].forEach(k => {
                const v = payload[k];
                if (v !== null && v !== undefined && !(typeof v === 'number' && isNaN(v))) q.set(k, String(v));
            });
            const resp = await fetch(this.baseURL + '/api/v1/transactions/duplicate-check?' + q.toString(), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Duplicate check failed');
            return resp.json();
        },

        async setAssetPrice(assetId, price) {
            const today = new Date().toISOString().slice(0, 10);
            const resp = await fetch(this.baseURL + `/api/v1/assets/${assetId}/prices`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ price, price_date: today, price_type: 'close', source: 'manual' })
            });
            if (!resp.ok) {
                const e = await resp.json().catch(() => ({}));
                throw pfmHttpError(resp, e.detail || 'Failed to set price');
            }
            return resp.json();
        },

        async createBooking(booking) {
            const resp = await fetch(this.baseURL + '/api/v1/bookings/', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify(booking)
            });
            if (!resp.ok) {
                const e = await resp.json().catch(() => ({}));
                throw pfmHttpError(resp, e.detail || 'Failed to create booking');
            }
            return resp.json();
        },

        async extractAsync(text) {
            const response = await fetch(this.baseURL + '/api/v1/llm/extract-async', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ text })
            });
            if (!response.ok) throw pfmHttpError(response, 'Could not start extraction');
            return response.json();
        },

        async getExtractStatus(jobId) {
            const response = await fetch(this.baseURL + '/api/v1/llm/extract-status/' + encodeURIComponent(jobId), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!response.ok) throw pfmHttpError(response, 'Lost track of the extraction job');
            return response.json();
        },

        // Submit text, then poll until the extraction job finishes (or times out).
        async extractTransactionsAndBookings(text, onProgress) {
            const { job_id } = await this.extractAsync(text);
            const started = Date.now();
            const maxMs = 180000; // 3 min ceiling
            while (Date.now() - started < maxMs) {
                await new Promise(r => setTimeout(r, 1800));
                const s = await this.getExtractStatus(job_id);
                if (onProgress) onProgress(Math.round((Date.now() - started) / 1000));
                if (s.status === 'done') return { transactions: s.transactions || [], bookings: s.bookings || [], warnings: s.warnings || [] };
                if (s.status === 'error') throw new Error(s.error || 'Extraction failed');
            }
            throw new Error('Extraction is taking too long — try a shorter statement or split it.');
        },

        async startBackfill(force = false) {
            const r = await fetch(this.baseURL + '/api/v1/analytics/backfill-snapshots' + (force ? '?force=true' : ''), {
                method: 'POST', headers: { 'X-API-Key': this.apiKey }
            });
            if (!r.ok) throw pfmHttpError(r, 'Could not start backfill');
            return r.json();
        },
        async getBackfillStatus() {
            const r = await fetch(this.baseURL + '/api/v1/analytics/backfill-status', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!r.ok) throw pfmHttpError(r, 'status failed');
            return r.json();
        },

        async checkDuplicates(transactions, bookings = [], portfolioId = null) {
            const response = await fetch(this.baseURL + '/api/v1/import/check-duplicates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ transactions, bookings, portfolio_id: portfolioId })
            });
            if (!response.ok) throw pfmHttpError(response, 'Duplicate check failed');
            return response.json();
        },

        async extractBookings(text) {
            const resp = await fetch(this.baseURL + '/api/v1/llm/extract-bookings', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify({ text })
            });
            if (!resp.ok) {
                const e = await resp.json().catch(() => ({}));
                throw pfmHttpError(resp, e.detail || 'Failed to extract bookings');
            }
            return resp.json();
        },

        async getSyncConfig() {
            const resp = await fetch(this.baseURL + '/api/v1/sync/pdt-config', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Config fetch failed');
            return resp.json();
        },

        async saveSyncConfig(sheetId) {
            const resp = await fetch(this.baseURL + '/api/v1/sync/pdt-config', {
                method: 'PUT',
                headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify({ spreadsheet_id: sheetId }),
            });
            if (!resp.ok) { const t = await resp.text(); throw pfmHttpError(resp, t); }
            return resp.json();
        },

        async syncBackup(sheetId) {
            const params = new URLSearchParams();
            if (sheetId) params.set('spreadsheet_id', sheetId);
            const url = this.baseURL + '/api/v1/sync/pdt-backup?' + params.toString();
            const resp = await fetch(url, { method: 'POST', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) { const t = await resp.text(); throw pfmHttpError(resp, t); }
            return resp.json();
        },

        async syncDownload(sheetId, fmt = 'xlsx') {
            const params = new URLSearchParams({ fmt });
            if (sheetId) params.set('spreadsheet_id', sheetId);
            const url = this.baseURL + '/api/v1/sync/pdt-download?' + params.toString();
            const resp = await fetch(url, { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) { const t = await resp.text(); throw pfmHttpError(resp, t); }
            const blob = await resp.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `pdt-backup-${new Date().toISOString().slice(0, 10)}.${fmt}`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(a.href);
        },

        async syncPull(sheetId) {
            const url = this.baseURL + '/api/v1/sync/pdt-pull'
                + (sheetId ? `?spreadsheet_id=${encodeURIComponent(sheetId)}` : '');
            const resp = await fetch(url, { method: 'POST', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) { const t = await resp.text(); throw new Error(t); }
            return resp.json();
        },

        // Compare with PDT over its API (push=false) or create the missing rows.
        // A failure carries PDT's own lines in err.lines and err.forceAvailable.
        async pdtApiSync(push, force) {
            const url = this.baseURL + '/api/v1/sync/pdt-api-' + (push ? 'push' : 'preview')
                + (push && force ? '?force=true' : '');
            const resp = await fetch(url, { method: 'POST', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) {
                const body = await resp.json().catch(() => ({}));
                const d = body && body.detail;
                const err = new Error(typeof d === 'string' ? d : ((d && d.message) || `HTTP ${resp.status}`));
                err.lines = (d && Array.isArray(d.errors)) ? d.errors : [];
                err.forceAvailable = !!(d && d.force_available);
                throw err;
            }
            return resp.json();
        },

        async syncPush(sheetId) {
            const url = this.baseURL + '/api/v1/sync/pdt-push'
                + (sheetId ? `?spreadsheet_id=${encodeURIComponent(sheetId)}` : '');
            const resp = await fetch(url, { method: 'POST', headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) { const t = await resp.text(); throw pfmHttpError(resp, t); }
            return resp.json();
        },

        // Fetch a URL and trigger a file download in the browser
        async downloadBlob(url, filename) {
            const r = await fetch(url, { headers: { 'X-API-Key': this.apiKey } });
            if (!r.ok) throw pfmHttpError(r, 'Export failed: ' + r.status);
            const blob = await r.blob();
            const objectUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = objectUrl;
            link.download = filename;
            link.click();
            URL.revokeObjectURL(objectUrl);
        },

        async getRebalanceTargets() {
            const resp = await fetch(this.baseURL + '/api/v1/rebalance/targets', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async setRebalanceTargets(targets) {
            const resp = await fetch(this.baseURL + '/api/v1/rebalance/targets', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(targets)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getRebalanceAnalysis() {
            const resp = await fetch(this.baseURL + '/api/v1/rebalance/analysis', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getRebalancePlan(requestBody) {
            const resp = await fetch(this.baseURL + '/api/v1/rebalance/plan', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(requestBody)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getResearchReport(symbol) {
            const resp = await fetch(this.baseURL + `/api/v1/research/${encodeURIComponent(symbol)}`, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (resp.status === 404) return null;
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async generateResearchReport(symbol) {
            const resp = await fetch(this.baseURL + `/api/v1/research/${encodeURIComponent(symbol)}/generate`, {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, errorDetailFromBody(await resp.text(), 'Analysis failed'));
            return resp.json();
        },

        async researchLookup(symbol) {
            const r = await fetch(this.baseURL + `/api/v1/research/${encodeURIComponent(symbol)}/lookup`, { headers: { 'X-API-Key': this.apiKey } });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },
        async researchSave(symbol, body) {
            const r = await fetch(this.baseURL + `/api/v1/research/${encodeURIComponent(symbol)}/save`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey }, body: JSON.stringify(body)
            });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },
        async researchHistory(symbol) {
            const r = await fetch(this.baseURL + `/api/v1/research/${encodeURIComponent(symbol)}/history`, { headers: { 'X-API-Key': this.apiKey } });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },
        async researchCompare() {
            const r = await fetch(this.baseURL + '/api/v1/research/compare', { headers: { 'X-API-Key': this.apiKey } });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },

        async getPortfolioAnalysis(portfolioId = null, refresh = false) {
            const params = new URLSearchParams();
            if (portfolioId) params.set('portfolio_id', portfolioId);
            if (refresh) params.set('refresh', 'true');
            const qs = params.toString() ? '?' + params.toString() : '';
            const r = await fetch(this.baseURL + '/api/v1/research/portfolio-analysis' + qs, { headers: { 'X-API-Key': this.apiKey } });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },

        async getAdvisorSettings() {
            const r = await fetch(this.baseURL + '/api/v1/research/portfolio-analysis/settings', { headers: { 'X-API-Key': this.apiKey } });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },

        async getVapidKey() {
            const r = await fetch(this.baseURL + '/api/v1/notifications/vapid-key');
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },

        async subscribePush(sub) {
            const r = await fetch(this.baseURL + '/api/v1/notifications/subscribe', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify(sub),
            });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },

        async unsubscribePush(sub) {
            const r = await fetch(this.baseURL + '/api/v1/notifications/subscribe', {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify(sub),
            });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },

        async putAdvisorSettings(cacheTtlHours) {
            const r = await fetch(this.baseURL + '/api/v1/research/portfolio-analysis/settings', {
                method: 'PUT',
                headers: { 'X-API-Key': this.apiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify({ cache_ttl_hours: cacheTtlHours }),
            });
            if (!r.ok) throw pfmHttpError(r, await r.text());
            return r.json();
        },

        async getPriceTargets(symbol) {
            const resp = await fetch(this.baseURL + `/api/v1/research/${encodeURIComponent(symbol)}/targets`, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async setPriceTargets(symbol, body) {
            const resp = await fetch(this.baseURL + `/api/v1/research/${encodeURIComponent(symbol)}/targets`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getDividends() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/dividends', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getPerformance(benchmark, period = 'all') {
            const params = [];
            if (benchmark) params.push(`benchmark=${encodeURIComponent(benchmark)}`);
            params.push(`period=${encodeURIComponent(period || 'all')}`);
            const url = this.baseURL + '/api/v1/analytics/performance?' + params.join('&');
            const resp = await fetch(url, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // What drove the return: gain per position, asset type and broker.
        async getAttribution(period = 'ytd') {
            const url = this.baseURL + '/api/v1/analytics/attribution?period=' + encodeURIComponent(period || 'ytd');
            const resp = await fetch(url, { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // Same, for an explicit window (start and end as YYYY-MM-DD).
        async getAttributionRange(start, end) {
            const url = this.baseURL + '/api/v1/analytics/attribution?start=' + encodeURIComponent(start)
                + '&end=' + encodeURIComponent(end);
            const resp = await fetch(url, { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // Position / sector / asset-type caps.
        async getCaps() {
            const resp = await fetch(this.baseURL + '/api/v1/caps/', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },
        async getCapStatus() {
            const resp = await fetch(this.baseURL + '/api/v1/caps/status', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },
        async createCap(body) {
            const resp = await fetch(this.baseURL + '/api/v1/caps/', {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey }, body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Could not create cap');
            return resp.json();
        },
        async updateCap(id, body) {
            const resp = await fetch(this.baseURL + `/api/v1/caps/${encodeURIComponent(id)}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey }, body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Could not update cap');
            return resp.json();
        },
        async deleteCap(id) {
            const resp = await fetch(this.baseURL + `/api/v1/caps/${encodeURIComponent(id)}`, {
                method: 'DELETE', headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Could not delete cap');
            return true;
        },

        // Shock stress test: presets and one run.
        async getStressScenarios() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/stress/scenarios', { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },
        async getStressShock(scenario) {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/stress?scenario=' + encodeURIComponent(scenario || 'equity_bear'), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Stress test failed');
            return resp.json();
        },

        // Research scorecard: every stored report scored against the price.
        async getResearchScorecard(symbol) {
            const q = symbol ? '?symbol=' + encodeURIComponent(symbol) : '';
            const resp = await fetch(this.baseURL + '/api/v1/research/scorecard' + q, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // Raw report + manual-note entries for one symbol, newest first.
        async getResearchHistory(symbol) {
            const resp = await fetch(this.baseURL + '/api/v1/research/history/' + encodeURIComponent(symbol), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getNetworthHistory() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/networth-history', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getTaxEstimate(year) {
            const url = this.baseURL + '/api/v1/analytics/tax-estimate'
                + (year ? `?year=${encodeURIComponent(year)}` : '');
            const resp = await fetch(url, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // Each company's weight with the part held inside funds added.
        async getIssuerExposure(minPct = 1.5) {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/issuer-exposure?min_pct=' + encodeURIComponent(minPct), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // Daily distance below the running high, for the Risk chart.
        async getDrawdown(window = '1y') {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/drawdown?window=' + encodeURIComponent(window), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // Holdings with each gain split into price, exchange rate and costs.
        async getHoldingsGainSplit() {
            const resp = await fetch(this.baseURL + '/api/v1/portfolios/holdings?gain_split=true', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getDiversification() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/diversification', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getFundOverlap() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/fund-overlap', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getFundProfiles() {
            const resp = await fetch(this.baseURL + '/api/v1/fund-profiles/', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load fund profiles');
            return resp.json();
        },

        async getBenchmarks() {
            const resp = await fetch(this.baseURL + '/api/v1/fund-profiles/benchmarks', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load benchmarks');
            return resp.json();
        },

        async getFundProfile(assetId) {
            const resp = await fetch(this.baseURL + '/api/v1/fund-profiles/' + assetId, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (resp.status === 404) return null;
            if (!resp.ok) throw pfmHttpError(resp, 'Failed to load fund profile');
            return resp.json();
        },

        async saveFundProfile(assetId, payload) {
            const resp = await fetch(this.baseURL + '/api/v1/fund-profiles/' + assetId, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(payload)
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Failed to save profile');
            return resp.json();
        },

        async refreshFundProfile(assetId, benchmarkKey, force = false) {
            const resp = await fetch(this.baseURL + '/api/v1/fund-profiles/' + assetId + '/refresh', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify({ benchmark_key: benchmarkKey, force })
            });
            if (!resp.ok) {
                const err = new Error((await resp.json().catch(() => ({}))).detail || 'Failed to refresh profile');
                // Callers need to tell "hand-edited profile, needs confirmation"
                // (409) apart from every other failure mode.
                err.status = resp.status;
                throw err;
            }
            return resp.json();
        },

        async suggestFundProfile(assetId) {
            const resp = await fetch(this.baseURL + '/api/v1/fund-profiles/' + assetId + '/suggest', {
                method: 'POST',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, (await resp.json().catch(() => ({}))).detail || 'Suggestion failed');
            return resp.json();
        },

        async getProgress(benchmark) {
            const qs = new URLSearchParams();
            if (benchmark) qs.set('benchmark', benchmark);
            const resp = await fetch(this.baseURL + '/api/v1/analytics/progress?' + qs, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getRisk(benchmark, window = 'all') {
            const qs = new URLSearchParams({ window });
            if (benchmark) qs.set('benchmark', benchmark);
            const resp = await fetch(this.baseURL + '/api/v1/analytics/risk?' + qs, {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getFees() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/fees', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getStressTest(scenario, fromDate, toDate) {
            let url = this.baseURL + '/api/v1/analytics/stress-test';
            if (scenario) {
                url += '?scenario=' + encodeURIComponent(scenario);
            } else {
                url += '?from=' + encodeURIComponent(fromDate) + '&to=' + encodeURIComponent(toDate);
            }
            const resp = await fetch(url, { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getCorrelation(portfolioId = null, days = 90) {
            let url = this.baseURL + '/api/v1/analytics/correlation?days=' + days;
            if (portfolioId != null) url += '&portfolio_id=' + portfolioId;
            const resp = await fetch(url, { headers: { 'X-API-Key': this.apiKey } });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getPortfolioComparison() {
            const resp = await fetch(this.baseURL + '/api/v1/analytics/portfolio-comparison', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async getWatchlist() {
            const resp = await fetch(this.baseURL + '/api/v1/watchlist/', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async addWatchlist(body) {
            const resp = await fetch(this.baseURL + '/api/v1/watchlist/', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async deleteWatchlist(symbol) {
            const resp = await fetch(this.baseURL + `/api/v1/watchlist/${encodeURIComponent(symbol)}`, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
        },

        async getGoals() {
            const resp = await fetch(this.baseURL + '/api/v1/goals/', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // Goals plus the status counts, one call for the page strip and the
        // dashboard card.
        async getGoalsSummary() {
            const resp = await fetch(this.baseURL + '/api/v1/goals/summary', {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async createGoal(body) {
            const resp = await fetch(this.baseURL + '/api/v1/goals/', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async updateGoal(id, body) {
            const resp = await fetch(this.baseURL + `/api/v1/goals/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(body)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        // Decision journal
        async getDecisions(status = 'open') {
            const resp = await fetch(this.baseURL + '/api/v1/decisions/?status=' + encodeURIComponent(status || 'open'), {
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async createDecision(data) {
            const resp = await fetch(this.baseURL + '/api/v1/decisions/', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(data)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async reviewDecision(id, data) {
            const resp = await fetch(this.baseURL + `/api/v1/decisions/${id}/review`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
                body: JSON.stringify(data)
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
            return resp.json();
        },

        async deleteDecision(id) {
            const resp = await fetch(this.baseURL + `/api/v1/decisions/${id}`, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
        },

        async deleteGoal(id) {
            const resp = await fetch(this.baseURL + `/api/v1/goals/${id}`, {
                method: 'DELETE',
                headers: { 'X-API-Key': this.apiKey }
            });
            if (!resp.ok) throw pfmHttpError(resp, await resp.text());
        }
    };
}

// ---------------------------------------------------------------------------
// Modal Manager
// ---------------------------------------------------------------------------
function createModalManager() {
    return {
        setupAddAssetModal: function() {
            const form = document.getElementById('addAssetForm');
            if (!form) {
                console.error('Add Asset form not found!');
                return;
            }

            // Pre-fill the currency from the user's default each time it opens.
            const addAssetModalEl = document.getElementById('addAssetModal');
            if (addAssetModalEl) {
                addAssetModalEl.addEventListener('show.bs.modal', () => {
                    const c = document.getElementById('assetCurrency');
                    if (c) c.value = (window.PREFS && window.PREFS.defaultCurrency) || 'EUR';
                });
            }

            form.addEventListener('submit', async (e) => {
                e.preventDefault();

                const symbolEl   = document.getElementById('assetSymbol');
                const nameEl     = document.getElementById('assetName');
                const typeEl     = document.getElementById('assetType');
                const exchangeEl = document.getElementById('assetExchange');
                const currencyEl = document.getElementById('assetCurrency');
                const sectorEl   = document.getElementById('assetSector');
                const descEl     = document.getElementById('assetDescription');

                if (!symbolEl || !nameEl || !typeEl) {
                    notify('Form elements not found. Please refresh the page.');
                    return;
                }

                const assetData = {
                    symbol:      symbolEl.value || null,
                    name:        nameEl.value || null,
                    asset_type:  typeEl.value || null,
                    exchange:    exchangeEl ? (exchangeEl.value || null) : null,
                    currency:    currencyEl ? (currencyEl.value || 'USD') : 'USD',
                    sector:      sectorEl ? (sectorEl.value || null) : null,
                    description: descEl ? (descEl.value || null) : null
                };

                const issues = {};
                if (!assetData.symbol) issues.symbol = 'Enter the ticker symbol.';
                if (!assetData.name) issues.name = 'Enter a name.';
                if (!assetData.asset_type) issues.type = 'Pick the asset type.';
                if (!/^[A-Za-z]{3}$/.test(assetData.currency || '')) issues.currency = 'Enter a three-letter currency code, for example EUR.';
                const ids = { symbol: 'assetSymbol', name: 'assetName', type: 'assetType', currency: 'assetCurrency' };
                let firstBad = null;
                Object.entries(ids).forEach(([k, id]) => {
                    const el = document.getElementById(id);
                    pfmSetFieldError(el, issues[k] || '');
                    if (issues[k] && !firstBad) firstBad = el;
                });
                if (firstBad) { firstBad.focus(); return; }
                assetData.currency = assetData.currency.toUpperCase();

                try {
                    const created = await window.apiClient.createAsset(assetData);
                    pfmMarkClean(form);
                    form.reset();
                    await pfmHideModal(document.getElementById('addAssetModal'));

                    // The Assets table hides assets without a holding: say
                    // where the new one shows up instead of letting it vanish.
                    const label = assetData.symbol.toUpperCase();
                    if (window.navigationManager.currentPage === 'assets') {
                        await window.pageManager.loadAssetsPage();
                        const row = created && created.id != null
                            ? document.querySelector(`#assetsPage tr[data-asset-id="${created.id}"]`) : null;
                        if (row && _pfmVisible(row)) { pfmSaved(`Added ${label}.`, row); return; }
                    }
                    notify(`Added ${label}. It appears on Assets once it has a transaction.`, 'success');
                } catch (error) {
                    const status = Number(error && error.status) || 0;
                    // A duplicate symbol is the symbol field's problem.
                    if ((status === 400 || status === 409) && /already exists/i.test(error.message || '')) {
                        const el = document.getElementById('assetSymbol');
                        pfmSetFieldError(el, `${errText(error)}.`);
                        el.focus();
                        return;
                    }
                    pfmShowSaveError(form, error, { symbol: 'assetSymbol', name: 'assetName', asset_type: 'assetType', currency: 'assetCurrency' }, 'the asset');
                }
            });
        }
    };
}

// ---------------------------------------------------------------------------
// Import helpers
// ---------------------------------------------------------------------------

const BROKER_HINTS = {
    indexacapital: 'Export from IndexaCapital → "Mis fondos" → Download CSV.',
    coinbase: 'Export from Coinbase → Reports → Generate → Transaction History CSV.',
    pdt: 'Export from Portfolio Dividend Tracker (app.portfoliodividendtracker.com) → Download XLSX.',
    generic: 'Universal CSV for any broker. Required columns: date, symbol, type (buy/sell/dividend/interest), quantity, price, currency. Optional: name, fees, asset_type, notes. <a href="#" onclick="downloadGenericTemplate();return false;">Download template</a>.',
    bookings: 'Generic cash CSV with columns: date, action (deposit/withdrawal), amount, currency, broker (optional). Delimiter and decimal style are auto-detected.',
    deposits: 'Generic fixed-deposit CSV with columns: name, principal, interest_rate, start_date, maturity_date, currency (default EUR), portfolio (optional). Delimiter and European/US numbers are auto-detected.',
};

// Toggle duplicate-row checkboxes when the dup action changes.
function _applyDupCheckboxes(action) {
    const shouldCheck = action !== 'skip';
    document.querySelectorAll('.file-tx-select[data-dup="1"], .io-tx-select[data-dup="1"], .file-dep-select[data-dup="1"]').forEach(cb => {
        cb.checked = shouldCheck;
    });
}

// Shown above an import preview when some rows already exist in the DB. The
// <select id="ioDupAction"> value is read by the save handlers.
function _dupControl(transactions, bookings, deposits) {
    const dupTx = (transactions || []).filter(t => t.is_duplicate).length;
    const dupBk = (bookings || []).filter(b => b.is_duplicate).length;
    const dupDep = (deposits || []).filter(d => d.is_duplicate).length;
    const total = dupTx + dupBk + dupDep;
    if (total === 0) return '';
    return `
        <div class="alert alert-warning py-2 small d-flex flex-wrap align-items-center gap-2 mb-2">
            <span><i class="bi bi-exclamation-triangle me-1"></i><strong>${total}</strong> ${pluralWord(total, 'row')} already ${pluralWord(total, 'exists', 'exist')} (marked <span class="badge pfm-chip pfm-tag pfm-chip-warn">Duplicate</span> below). Duplicates are unchecked by default.</span>
            <label class="ms-auto mb-0 d-flex align-items-center">On duplicates:
                <select id="ioDupAction" class="form-select form-select-sm d-inline-block w-auto ms-1" onchange="_applyDupCheckboxes(this.value)">
                    <option value="skip">Skip them</option>
                    <option value="add">Import anyway (add copy)</option>
                    <option value="overwrite">Overwrite existing</option>
                </select>
            </label>
        </div>`;
}

// Badge for a booking flagged as already stored, with the reason (e.g. the
// same amount one day apart) as its tooltip.
function _bookingDupBadge(bk) {
    if (!bk.is_duplicate) return '';
    const title = bk.duplicate_reason ? ` title="${esc('Matches ' + bk.duplicate_reason)}"` : '';
    return `<span class="badge pfm-chip pfm-tag pfm-chip-warn ms-1"${title}>Duplicate</span>`;
}

// Bookings whose checkbox (selector) is ticked, in preview order. A ticked
// duplicate is sent with force=true: the "On duplicates" choice applies to
// transactions only, so a booking is re-added only when ticked by hand.
function _selectedBookings(root, selector, bookings) {
    return Array.from(root.querySelectorAll(selector + ':checked'))
        .map(cb => {
            const bk = bookings[parseInt(cb.dataset.idx)];
            return bk ? Object.assign({}, bk, { force: !!bk.is_duplicate }) : null;
        })
        .filter(Boolean);
}
window._selectedBookings = _selectedBookings;

// Pure: the stored rows the preview paired with rows left out of this save,
// for /import/save (claimed_transaction_ids, claimed_booking_ids). Of two
// identical statement lines against one stored row the preview flags one;
// left unticked it keeps the stored row, so the ticked twin is saved as new.
// txIdxs / bkIdxs: preview indices of the rows being saved.
function importClaimedIds(transactions, txIdxs, bookings, bkIdxs) {
    const pick = (rows, idxs) => {
        const sent = new Set(idxs || []);
        return (rows || [])
            .map((r, i) => (r && r.is_duplicate && r.duplicate_of != null && !sent.has(i) ? r.duplicate_of : null))
            .filter(id => id !== null);
    };
    return {
        claimed_transaction_ids: pick(transactions, txIdxs),
        claimed_booking_ids: pick(bookings, bkIdxs),
    };
}
window.importClaimedIds = importClaimedIds;

// Preview indices of the ticked checkboxes matching selector.
function _checkedIdxs(root, selector) {
    return Array.from(root.querySelectorAll(selector + ':checked')).map(cb => parseInt(cb.dataset.idx));
}

function _dupAction() {
    const el = document.getElementById('ioDupAction');
    return el ? el.value : 'skip';
}

function _toggleImportType(btn, type) {
    // btn lives in a flex div that is a direct child of the preview container (#ioFilePreview etc.)
    const container = btn.parentElement && btn.parentElement.parentElement;
    if (!container) return;
    const checkboxes = [...container.querySelectorAll('.file-tx-select')];
    if (type === 'all')  { checkboxes.forEach(cb => cb.checked = true);  return; }
    if (type === 'none') { checkboxes.forEach(cb => cb.checked = false); return; }
    const targets = checkboxes.filter(cb => cb.closest('tr') && cb.closest('tr').dataset.txtype === type);
    const allChecked = targets.length > 0 && targets.every(cb => cb.checked);
    targets.forEach(cb => cb.checked = !allChecked);
}

// Pure: what Save says when no row is ticked. A re-imported file whose rows
// are all duplicates (unticked by the preview) says so, like the bank import.
function importNothingSelectedText(transactions, bookings, deposits) {
    const all = [].concat(transactions || [], bookings || [], deposits || []);
    const dups = all.filter(r => r && r.is_duplicate).length;
    if (all.length && dups === all.length) {
        return `Nothing new to import: all ${all.length} ${pluralWord(all.length, 'row')} ${all.length === 1 ? 'is' : 'are'} already in pfm.`;
    }
    return 'No rows selected: tick the rows to import.';
}
window.importNothingSelectedText = importNothingSelectedText;

/**
 * Mark an extracted row's date with "*" when the source date reads validly
 * both day/month and month/day ("03/12/2026"); txDateFootnoteHtml explains it.
 * Only a warning: nothing is blocked.
 * @param {string} html The date cell's content (text or an input).
 * @param {{date_ambiguity?: {read_as: string, alternative: string}}} tx Row.
 * @returns {string} HTML.
 */
function withDateMark(html, tx) {
    const amb = tx && tx.date_ambiguity;
    if (!amb) return html;
    const other = amb.read_as === 'day/month' ? 'month/day (US)' : 'day/month (local)';
    const tip = `Read as ${amb.read_as}; as ${other} it is ${Fmt.date(amb.alternative)}`;
    return `<span class="d-inline-flex align-items-center gap-1">${html}<span class="text-warning fw-bold" title="${esc(tip)}" aria-label="${esc(tip)}">*</span></span>`;
}

/**
 * Footnote for the "*" date marks of withDateMark: which reading was used
 * and that the other one gives a different date. Empty when no row is marked.
 * @param {Array<{date_ambiguity?: {read_as: string}}>} transactions Rows.
 * @returns {string} HTML.
 */
function txDateFootnoteHtml(transactions) {
    const marked = (transactions || []).filter(t => t && t.date_ambiguity);
    if (!marked.length) return '';
    const label = { 'day/month': 'day/month (local)', 'month/day': 'month/day (US)' };
    const used = [...new Set(marked.map(t => t.date_ambiguity.read_as))];
    const how = used.length === 1
        ? `read as ${label[used[0]]}; read as ${label[used[0] === 'day/month' ? 'month/day' : 'day/month']} ${marked.length === 1 ? 'it gives' : 'they give'} a different date`
        : 'some read as day/month (local), some as month/day (US); hover the * for the other reading';
    return `<p class="small text-muted mb-2"><span class="text-warning fw-bold">*</span> Ambiguous ${pluralWord(marked.length, 'date')}: ${how}. Check before saving.</p>`;
}

function _buildPreviewTable(transactions, bookings, deposits) {
    bookings = bookings || [];
    deposits = deposits || [];
    const dupControl = _dupControl(transactions, bookings, deposits);
    const hasBroker = transactions.some(tx => tx.broker) || bookings.some(b => b.broker);
    const dupBadge = '<span class="badge pfm-chip pfm-tag pfm-chip-warn ms-1">Duplicate</span>';

    // Merge transactions + bookings sorted newest-first so dates interleave correctly.
    const merged = [
        ...transactions.map((tx, i) => ({ kind: 'tx', i, date: tx.date || '', d: tx })),
        ...bookings.map((bk, i)    => ({ kind: 'bk', i, date: bk.date || '', d: bk })),
    ].sort((a, b) => b.date.localeCompare(a.date));

    const mergedRows = merged.map(({ kind, i, d }) => {
        if (kind === 'tx') {
            const tx = d;
            return `
        <tr class="${tx.is_duplicate ? 'table-warning' : ''}" data-txtype="${esc(tx.tx_type || '')}">
            <td class="pfm-m-c1"><input class="form-check-input file-tx-select" type="checkbox" ${(tx.is_duplicate || tx.skip) ? '' : 'checked'} data-idx="${i}" data-dup="${tx.is_duplicate ? '1' : '0'}" aria-label="Import ${esc(tx.tx_type || '')} ${esc(tx.symbol || '')} of ${esc(Fmt.date(tx.date))}"></td>
            ${hasBroker ? `<td class="pfm-m-c2 pfm-m-meta"><small>${esc(tx.broker || '')}</small></td>` : ''}
            <td class="pfm-m-c2 pfm-m-meta"><span class="pfm-date">${Fmt.date(tx.date)}</span>${tx.is_duplicate ? dupBadge : ''}</td>
            <td class="position-relative pfm-m-c2 pfm-m-r1">
              <input class="form-control form-control-sm symbol-edit border-0 fw-bold px-1" style="width:110px" data-idx="${i}" value="${esc(tx.symbol || '')}" autocomplete="off" spellcheck="false" placeholder="SYMBOL">
              <div class="list-group position-absolute shadow symbol-suggest" style="min-width:210px;max-height:180px;overflow-y:auto;display:none;z-index:1050"></div>
              <small class="text-muted d-block">${esc(tx.name || '')}</small>
            </td>
            <td class="pfm-m-c2">${txTypeTag(tx.tx_type)}</td>
            <td class="text-end pfm-m-c3 pfm-m-r1" data-m-label="Qty">${parseFloat(tx.quantity || 0).toLocaleString(Fmt.loc(), {maximumFractionDigits: 4})}</td>
            <td class="text-end pfm-m-c3" data-m-label="Price">${parseFloat(tx.price || 0).toFixed(4)}</td>
            <td class="pfm-m-c3 pfm-m-meta">${esc(tx.currency || '')}</td>
            <td class="text-end pfm-m-c3" data-m-label="Fees">${parseFloat(tx.fees || 0).toFixed(2)}</td>
        </tr>`;
        } else {
            const bk = d;
            return `
        <tr class="table-info${bk.is_duplicate ? ' table-warning' : ''}" data-txtype="deposit">
            <td class="pfm-m-c1"><input class="form-check-input file-bk-select" type="checkbox" ${bk.is_duplicate ? '' : 'checked'} data-idx="${i}" title="Cash booking" aria-label="Import cash ${esc(String(bk.action || '').toLowerCase())} of ${esc(Fmt.date(bk.date))}"></td>
            ${hasBroker ? `<td class="pfm-m-c2 pfm-m-meta"><small>${esc(bk.broker || '')}</small></td>` : ''}
            <td class="pfm-m-c2 pfm-m-meta"><span class="pfm-date">${Fmt.date(bk.date)}</span>${_bookingDupBadge(bk)}</td>
            <td class="pfm-m-c2 pfm-m-r1"><em class="text-muted">${esc(bk.action || '')} ${esc(bk.currency || '')}</em></td>
            <td class="pfm-m-c2">${pfmTag(sentenceCase(bk.action))}</td>
            <td class="text-end pfm-m-c3 pfm-m-r1">${parseFloat(bk.amount || 0).toFixed(2)}</td>
            <td class="text-end pfm-m-hide">—</td>
            <td class="pfm-m-c3 pfm-m-meta">${esc(bk.currency || '')}</td>
            <td class="text-end pfm-m-hide">—</td>
        </tr>`;
        }
    }).join('');

    const depRows = deposits.map((dep, i) => `
        <tr class="${dep.is_duplicate ? 'table-warning' : ''}">
            <td class="pfm-m-c1"><input class="form-check-input file-dep-select" type="checkbox" ${dep.is_duplicate ? '' : 'checked'} data-idx="${i}" data-dup="${dep.is_duplicate ? '1' : '0'}" aria-label="Import deposit ${esc(dep.name || '')}"></td>
            <td class="pfm-m-c2 pfm-m-r1">${esc(dep.name || '')}${dep.is_duplicate ? dupBadge : ''}</td>
            <td class="text-end pfm-m-c3 pfm-m-r1">${Fmt.money(dep.principal || 0, dep.currency, 2)}</td>
            <td class="text-end pfm-m-c3" data-m-label="Rate">${parseFloat(dep.interest_rate || 0).toFixed(3)}%</td>
            <td class="pfm-date pfm-m-c2 pfm-m-meta" data-m-label="Start">${Fmt.date(dep.start_date)}</td>
            <td class="pfm-date pfm-m-c2 pfm-m-meta" data-m-label="Maturity">${Fmt.date(dep.maturity_date)}</td>
            <td class="pfm-m-c2 pfm-m-meta">${esc(dep.broker || '')}</td>
        </tr>
    `).join('');

    const totalRows = transactions.length + bookings.length + deposits.length;
    if (totalRows === 0) {
        return dupControl + '<div class="alert alert-warning">No importable data found in this file.</div>';
    }
    const bkNote = bookings.length > 0
        ? ` ${pfmTag(`${bookings.length} cash ${pluralWord(bookings.length, 'booking')} included`, '', '', 'bi-bank')}`
        : '';
    const types = [...new Set(transactions.map(t => t.tx_type))];
    const hasDeposits = bookings.length > 0;
    const filterBtns = (types.length + (hasDeposits ? 1 : 0)) > 1 ? `
        <div class="d-flex align-items-center gap-1 flex-wrap mb-2">
            <small class="text-muted me-1">Select:</small>
            <button type="button" class="btn btn-sm py-0 btn-outline-secondary" onclick="_toggleImportType(this,'all')">All</button>
            <button type="button" class="btn btn-sm py-0 btn-outline-secondary" onclick="_toggleImportType(this,'none')">None</button>
            ${types.includes('buy')      ? '<button type="button" class="btn btn-sm py-0 btn-outline-secondary"   onclick="_toggleImportType(this,\'buy\')">Buy</button>' : ''}
            ${types.includes('sell')     ? '<button type="button" class="btn btn-sm py-0 btn-outline-secondary"    onclick="_toggleImportType(this,\'sell\')">Sell</button>' : ''}
            ${types.includes('dividend') ? '<button type="button" class="btn btn-sm py-0 btn-outline-secondary" onclick="_toggleImportType(this,\'dividend\')">Dividend</button>' : ''}
            ${types.includes('interest') ? '<button type="button" class="btn btn-sm py-0 btn-outline-secondary"      onclick="_toggleImportType(this,\'interest\')">Interest</button>' : ''}
            ${hasDeposits               ? '<button type="button" class="btn btn-sm py-0 btn-outline-secondary"      onclick="_toggleImportType(this,\'deposit\')">Deposit</button>' : ''}
        </div>` : '';

    let html = dupControl + `
        <p class="text-muted small mb-2">Found <strong>${transactions.length}</strong> ${pluralWord(transactions.length, 'transaction')}${bookings.length > 0 ? ` + <strong>${bookings.length}</strong> cash ${pluralWord(bookings.length, 'booking')}` : ''}${deposits.length > 0 ? ` + <strong>${deposits.length}</strong> fixed ${pluralWord(deposits.length, 'deposit')}` : ''}. Uncheck rows to skip.
        ${hasBroker ? ` ${pfmTag('Portfolios auto-assigned')}` : ''}${bkNote}</p>
        ${filterBtns}`;
    if (transactions.length > 0 || bookings.length > 0) {
        html += `
        <div class="table-responsive">
            <table class="table table-sm table-hover pfm-cardtable pfm-import-preview">
                <thead><tr><th><span class="visually-hidden">Import</span></th>${hasBroker ? '<th>Portfolio</th>' : ''}<th>Date</th><th>Asset / Action</th><th>Type</th><th class="text-end">Qty / Amount</th><th class="text-end">Price</th><th>Currency</th><th class="text-end">Fees</th></tr></thead>
                <tbody>${mergedRows}</tbody>
            </table>
        </div>`;
    }
    if (deposits.length > 0) {
        html += `
        <h6 class="mt-3 mb-1">Fixed deposits <span class="badge rounded-pill pfm-chip">${deposits.length}</span></h6>
        <div class="table-responsive">
            <table class="table table-sm table-hover pfm-cardtable pfm-import-preview">
                <thead><tr><th><span class="visually-hidden">Import</span></th><th>Name</th><th class="text-end">Principal</th><th class="text-end">Rate</th><th>Start</th><th>Maturity</th><th>Broker</th></tr></thead>
                <tbody>${depRows}</tbody>
            </table>
        </div>`;
    }
    return html;
}

// Wire AssetSearch autocomplete on all .symbol-edit inputs inside containerEl.
// Called after setting innerHTML on a preview container.
async function _wireImportSymbolSearch(containerEl) {
    let assets;
    try {
        assets = await window.apiClient.getAssets();
    } catch (e) {
        return;
    }
    const enriched = (assets || []).map(a => AssetSearch.enrich(a.symbol, a.name, { currency: a.currency }));
    containerEl.querySelectorAll('.symbol-edit').forEach(input => {
        const suggest = input.nextElementSibling;
        if (!suggest || !suggest.classList.contains('symbol-suggest')) return;
        AssetSearch.buildAutocomplete(input, suggest, {
            getSuggestions: () => enriched,
            onSelect: (a) => { input.value = a.symbol; },
        });
    });
}

// ---------------------------------------------------------------------------
// File Import Modal (Transactions page)
// ---------------------------------------------------------------------------

function setupFileImportModal() {
    const modal = document.getElementById('fileImportModal');
    if (!modal) return;

    const step1 = document.getElementById('fileImportStep1');
    const step2 = document.getElementById('fileImportStep2');
    const parseBtn = document.getElementById('fileImportParseBtn');
    const saveBtn = document.getElementById('fileImportSaveBtn');
    const backBtn = document.getElementById('fileImportBackBtn');
    const brokerSelect = document.getElementById('fileImportBroker');
    const fileInput = document.getElementById('fileImportFile');
    const hint = document.getElementById('fileImportHint');
    const results = document.getElementById('fileImportResults');

    let parsedTransactions = [];
    let parsedBookings = [];
    let parsedDeposits = [];

    brokerSelect.addEventListener('change', () => {
        const h = BROKER_HINTS[brokerSelect.value];
        // BROKER_HINTS is a static literal — safe for innerHTML. Never interpolate user/server data here.
        if (h) { hint.innerHTML = h; hint.style.display = ''; }
        else hint.style.display = 'none';
    });

    function showStep1() {
        step1.style.display = '';
        step2.style.display = 'none';
        parseBtn.style.display = '';
        saveBtn.style.display = 'none';
        backBtn.style.display = 'none';
    }

    function showStep2(transactions, bookings, skippedCount, deposits) {
        deposits = deposits || [];
        step1.style.display = 'none';
        step2.style.display = '';
        parseBtn.style.display = 'none';
        saveBtn.style.display = (transactions.length > 0 || bookings.length > 0 || deposits.length > 0) ? '' : 'none';
        backBtn.style.display = '';
        let html = _buildPreviewTable(transactions, bookings, deposits);
        if (skippedCount > 0) {
            html += `<p class="text-muted small mt-2"><i class="bi bi-info-circle me-1"></i>${skippedCount} ${pluralWord(skippedCount, 'row')} skipped (non-trade entries, incomplete data, etc.)</p>`;
        }
        results.innerHTML = html;
        _wireImportSymbolSearch(results);
    }

    modal.addEventListener('hidden.bs.modal', () => {
        fileInput.value = '';
        brokerSelect.value = '';
        hint.style.display = 'none';
        parsedTransactions = [];
        parsedBookings = [];
        parsedDeposits = [];
        showStep1();
    });

    backBtn.addEventListener('click', showStep1);

    parseBtn.addEventListener('click', async () => {
        const broker = brokerSelect.value;
        const file = fileInput.files[0];
        if (!broker) { notify('Please select a broker.'); return; }
        if (!file) { notify('Please select a file.'); return; }

        parseBtn.disabled = true;
        parseBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Parsing…';
        try {
            const data = await window.apiClient.uploadBrokerFile(broker, file);
            parsedTransactions = data.transactions || [];
            parsedBookings = data.bookings || [];
            parsedDeposits = data.deposits || [];
            showStep2(parsedTransactions, parsedBookings, data.skipped_count || 0, parsedDeposits);
        } catch (err) {
            notify('Error parsing file: ' + errText(err));
        } finally {
            parseBtn.disabled = false;
            parseBtn.innerHTML = '<i class="bi bi-search me-2"></i>Parse file';
        }
    });

    saveBtn.addEventListener('click', async () => {
        const selected = Array.from(document.querySelectorAll('.file-tx-select:checked'))
            .map(cb => {
                const tx = Object.assign({}, parsedTransactions[parseInt(cb.dataset.idx)]);
                const inp = cb.closest('tr')?.querySelector('.symbol-edit');
                if (inp && inp.value.trim()) tx.symbol = inp.value.trim().toUpperCase();
                return tx;
            });
        const selectedDeps = Array.from(document.querySelectorAll('.file-dep-select:checked'))
            .map(cb => parsedDeposits[parseInt(cb.dataset.idx)]);
        const selectedBookings = _selectedBookings(document, '.file-bk-select', parsedBookings);
        if (selected.length === 0 && selectedBookings.length === 0 && selectedDeps.length === 0) {
            notify(importNothingSelectedText(parsedTransactions, parsedBookings, parsedDeposits), 'info');
            return;
        }

        saveBtn.disabled = true;
        saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Saving…';
        try {
            const claimed = importClaimedIds(parsedTransactions, _checkedIdxs(document, '.file-tx-select'),
                parsedBookings, _checkedIdxs(document, '.file-bk-select'));
            const result = await window.apiClient.saveImportedTransactions(selected, selectedBookings, null, _dupAction(), selectedDeps, claimed);
            saveBtn.disabled = false;
            saveBtn.innerHTML = '<i class="bi bi-check-lg me-2"></i>Save selected';
            showImportResult(result, { afterModal: modal, actions: [_VIEW_TX_ACTION] });
            bootstrap.Modal.getInstance(modal).hide();
            window.pageManager.loadTransactionsPage();
        } catch (err) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = '<i class="bi bi-check-lg me-2"></i>Save selected';
            notify('Error saving: ' + errText(err));
        }
    });
}

// ---------------------------------------------------------------------------
// LLM Import Modal (Transactions page)
// ---------------------------------------------------------------------------

function setupLlmImportModal() {
    const modal = document.getElementById('llmImportModal');
    if (!modal) return;

    const step1 = document.getElementById('llmImportStep1');
    const step2 = document.getElementById('llmImportStep2');
    const extractBtn = document.getElementById('llmImportExtractBtn');
    const saveBtn = document.getElementById('llmImportSaveBtn');
    const backBtn = document.getElementById('llmImportBackBtn');
    const textarea = document.getElementById('llmImportText');
    const results = document.getElementById('llmImportResults');
    const portfolioSelect = document.getElementById('llmImportPortfolio');

    let extractedTransactions = [];

    // Populate portfolio dropdown when modal opens
    modal.addEventListener('show.bs.modal', async () => {
        if (portfolioSelect && portfolioSelect.options.length <= 1) {
            try {
                const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                portfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id;
                    opt.textContent = p.name;
                    portfolioSelect.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        }
    });

    function showStep1() {
        step1.style.display = '';
        step2.style.display = 'none';
        extractBtn.style.display = '';
        saveBtn.style.display = 'none';
        backBtn.style.display = 'none';
    }

    function showStep2(transactions) {
        step1.style.display = 'none';
        step2.style.display = '';
        extractBtn.style.display = 'none';
        saveBtn.style.display = transactions.length > 0 ? '' : 'none';
        backBtn.style.display = '';

        if (transactions.length === 0) {
            results.innerHTML = '<div class="alert alert-warning">No transactions could be extracted from the provided text.</div>';
            return;
        }

        const rows = transactions.map((tx, i) => `
            <tr>
                <td><input class="form-check-input tx-select" type="checkbox" checked data-idx="${i}"></td>
                <td class="pfm-date">${withDateMark(Fmt.date(tx.date), tx)}</td>
                <td><strong>${esc(tx.symbol || '')}</strong><br><small class="text-muted">${esc(tx.asset_name || '')}</small></td>
                <td>${txTypeTag(tx.tx_type)}</td>
                <td class="text-end">${parseFloat(tx.quantity || 0).toLocaleString(Fmt.loc(), {maximumFractionDigits: 4})}</td>
                <td class="text-end">${parseFloat(tx.price || 0).toFixed(4)}</td>
                <td>${esc(tx.currency || '')}</td>
                <td class="text-end text-muted">${(parseFloat(tx.fees) || 0) > 0 ? parseFloat(tx.fees).toFixed(2) : '—'}</td>
            </tr>
        `).join('');

        results.innerHTML = `
            <p class="text-muted small mb-2">Found <strong>${transactions.length}</strong> ${pluralWord(transactions.length, 'transaction')}. Uncheck any you don't want to import.</p>
            <div class="table-responsive">
                <table class="table table-sm table-hover">
                    <thead><tr><th></th><th>Date</th><th>Asset</th><th>Type</th><th class="text-end">Qty</th><th class="text-end">Price</th><th>Currency</th><th class="text-end">Fees</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
            ${txDateFootnoteHtml(transactions)}
        `;
    }

    modal.addEventListener('hidden.bs.modal', () => {
        textarea.value = '';
        extractedTransactions = [];
        showStep1();
    });

    backBtn.addEventListener('click', showStep1);

    extractBtn.addEventListener('click', async () => {
        const text = textarea.value.trim();
        if (!text) { notify('Please paste some broker statement text first.'); return; }

        extractBtn.disabled = true;
        extractBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Extracting…';

        try {
            const data = await window.apiClient.extractTransactions(text);
            extractedTransactions = data.transactions || [];
            showStep2(extractedTransactions);
        } catch (err) {
            notify('Error extracting transactions: ' + errText(err));
        } finally {
            extractBtn.disabled = false;
            extractBtn.innerHTML = '<i class="bi bi-magic me-2"></i>Extract transactions';
        }
    });

    saveBtn.addEventListener('click', async () => {
        const checked = Array.from(document.querySelectorAll('.tx-select:checked'))
            .map(cb => extractedTransactions[parseInt(cb.dataset.idx)]);

        if (checked.length === 0) { notify('No transactions selected.'); return; }

        // Normalise LLM transactions to the import/save schema
        const normalized = checked.map(tx => ({
            symbol: tx.symbol,
            name: tx.asset_name || tx.symbol,
            asset_type: 'stock',
            tx_type: tx.tx_type,
            date: tx.date,
            quantity: tx.quantity,
            price: tx.price,
            currency: tx.currency || 'EUR',
            fees: parseFloat(tx.fees) || 0.0,
            notes: tx.raw_text || ''
        }));

        saveBtn.disabled = true;
        saveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Saving…';

        try {
            const portfolioId = portfolioSelect && portfolioSelect.value ? parseInt(portfolioSelect.value) : null;
            const result = await window.apiClient.saveImportedTransactions(normalized, [], portfolioId);
            saveBtn.disabled = false;
            saveBtn.innerHTML = '<i class="bi bi-check-lg me-2"></i>Save all';
            showImportResult(result, { afterModal: modal, actions: [_VIEW_TX_ACTION] });
            bootstrap.Modal.getInstance(modal).hide();
            window.pageManager.loadTransactionsPage();
        } catch (err) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = '<i class="bi bi-check-lg me-2"></i>Save all';
            notify('Error saving: ' + errText(err));
        }
    });
}

// Non-blocking notifications (replaces native notify(), which froze the page
// and couldn't be styled). Toasts stack top-right; errors stay longer and
// never auto-hide while hovered. level: success | info | warning | danger.
function notifyLevel(msg) {
    const m = String(msg || '').toLowerCase();
    // Validation nudges first: "... cannot be empty" is a form hint, not a failure.
    if (/(required|cannot be empty|at least one|please |first\.$)/.test(m) && !/\berror\b|\bfailed\b/.test(m)) return 'warning';
    if (/\b(error|failed|failure|could not|couldn't|cannot|can't|invalid|not found)\b/.test(m)) return 'danger';
    if (/\b(success|successfully|saved|created|imported|updated|deleted|done)\b/.test(m)) return 'success';
    if (/^(please|no |nothing|select|paste|open |choose|enter )/.test(m.trim())) return 'warning';
    return 'info';
}
window.notifyLevel = notifyLevel;

const NOTIFY_STYLE = {
    success: { icon: 'bi-check-circle-fill', cls: 'text-success', title: 'Done', delay: 4000 },
    info:    { icon: 'bi-info-circle-fill', cls: 'text-info', title: 'Info', delay: 6000 },
    warning: { icon: 'bi-exclamation-triangle-fill', cls: 'text-warning', title: 'Check this', delay: 7000 },
    danger:  { icon: 'bi-x-octagon-fill', cls: 'text-danger', title: 'Something went wrong', delay: 12000 },
};

// The one toast stack (top right), shared by notify() and actionToast().
function _pfmToastHost() {
    let host = document.getElementById('pfmToastStack');
    if (!host) {
        host = document.createElement('div');
        host.id = 'pfmToastStack';
        host.className = 'toast-container position-fixed top-0 end-0 p-3';
        host.style.zIndex = '2100';
        host.setAttribute('aria-live', 'polite');
        document.body.appendChild(host);
    }
    return host;
}

function notify(msg, level) {
    const lvl = NOTIFY_STYLE[level] ? level : notifyLevel(msg);
    const st = NOTIFY_STYLE[lvl];
    const host = _pfmToastHost();
    const el = document.createElement('div');
    el.className = `toast pfm-toast pfm-toast-${lvl}`;
    el.setAttribute('role', lvl === 'danger' ? 'alert' : 'status');
    el.innerHTML = `
        <div class="toast-header">
            <i class="bi ${st.icon} ${st.cls} me-2"></i>
            <strong class="me-auto">${st.title}</strong>
            <button type="button" class="btn-close" data-bs-dismiss="toast" aria-label="Close"></button>
        </div>
        <div class="toast-body" style="white-space:pre-line;"></div>`;
    el.querySelector('.toast-body').textContent = String(msg == null ? '' : msg);
    host.appendChild(el);
    // Keep at most 4 on screen; the oldest goes first. (Undo toasts have
    // their own stack, #pfmActionToastStack; one is never pushed out.)
    while (host.children.length > 4) {
        const old = host.querySelector('.pfm-toast:not(.pfm-toast-action)');
        if (!old || old === el) break;
        old.remove();
    }
    if (typeof bootstrap !== 'undefined' && bootstrap.Toast) {
        const t = new bootstrap.Toast(el, { delay: st.delay, autohide: true });
        el.addEventListener('hidden.bs.toast', () => el.remove());
        t.show();
    } else {
        setTimeout(() => el.remove(), st.delay);
    }
}
window.notify = notify;

// ---------------------------------------------------------------------------
// Dialogs: one styled confirm and one result box, used everywhere instead of
// native confirm()/alert() so every question and outcome looks the same.
// ---------------------------------------------------------------------------
function _pfmDialogEl() {
    let el = document.getElementById('pfmDialog');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'pfmDialog';
    el.className = 'modal fade';
    el.tabIndex = -1;
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = `
        <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable">
            <div class="modal-content">
                <div class="modal-header py-2">
                    <h6 class="modal-title d-flex align-items-center gap-2 mb-0" id="pfmDialogTitle"></h6>
                    <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
                </div>
                <div class="modal-body" id="pfmDialogBody"></div>
                <div class="modal-footer py-2" id="pfmDialogFooter"></div>
            </div>
        </div>`;
    document.body.appendChild(el);
    // May open on top of another modal (fund profile, research): lift it and
    // its own backdrop above the one underneath.
    el.style.zIndex = '1065';
    el.addEventListener('shown.bs.modal', () => {
        const drops = document.querySelectorAll('.modal-backdrop');
        if (drops.length > 1) drops[drops.length - 1].style.zIndex = '1062';
    });
    el.addEventListener('hidden.bs.modal', () => {
        // Bootstrap removes body.modal-open when any modal closes; restore it
        // if another modal is still open underneath so it keeps scrolling.
        if (document.querySelector('.modal.show')) document.body.classList.add('modal-open');
    });
    return el;
}

const _DIALOG_ICON = {
    danger: 'bi-exclamation-octagon-fill text-danger',
    warning: 'bi-exclamation-triangle-fill text-warning',
    success: 'bi-check-circle-fill text-success',
    info: 'bi-info-circle-fill text-info',
    question: 'bi-question-circle-fill text-primary',
};

// Styled replacement for window.confirm(). Resolves true on confirm, false on
// cancel / close / Esc. opts: string, or { title, message (plain text, keeps
// line breaks), detailHtml (trusted markup), confirmLabel, cancelLabel, danger }.
function confirmDialog(opts) {
    const o = typeof opts === 'string' ? { message: opts } : (opts || {});
    if (typeof bootstrap === 'undefined' || !bootstrap.Modal) {
        return Promise.resolve(window.confirm(o.message || o.title || 'Are you sure?'));
    }
    const el = _pfmDialogEl();
    const danger = !!o.danger;
    el.querySelector('#pfmDialogTitle').innerHTML =
        `<i class="bi ${_DIALOG_ICON[danger ? 'danger' : 'question']}"></i><span></span>`;
    el.querySelector('#pfmDialogTitle span').textContent = o.title || (danger ? 'Are you sure?' : 'Please confirm');
    const body = el.querySelector('#pfmDialogBody');
    body.innerHTML = '<p class="mb-0" style="white-space:pre-line;"></p>' + (o.detailHtml || '');
    body.querySelector('p').textContent = o.message || '';
    const footer = el.querySelector('#pfmDialogFooter');
    footer.innerHTML = `
        <button type="button" class="btn btn-sm btn-outline-secondary" data-act="cancel"></button>
        <button type="button" class="btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok"></button>`;
    footer.querySelector('[data-act="cancel"]').textContent = o.cancelLabel || 'Cancel';
    footer.querySelector('[data-act="ok"]').textContent = o.confirmLabel || (danger ? 'Delete' : 'OK');
    return new Promise(resolve => {
        let result = false;
        const modal = bootstrap.Modal.getOrCreateInstance(el);
        footer.querySelector('[data-act="ok"]').onclick = () => { result = true; modal.hide(); };
        footer.querySelector('[data-act="cancel"]').onclick = () => { result = false; modal.hide(); };
        el.addEventListener('hidden.bs.modal', () => resolve(result), { once: true });
        el.addEventListener('shown.bs.modal', () => {
            // Focus the safe choice for destructive actions, the action otherwise.
            const f = footer.querySelector(danger ? '[data-act="cancel"]' : '[data-act="ok"]');
            if (f) f.focus();
        }, { once: true });
        modal.show();
    });
}
window.confirmDialog = confirmDialog;

// confirmDialog with a free-text field. Resolves to the trimmed text ('' when
// left empty) or null when cancelled.
async function noteDialog(opts) {
    const o = opts || {};
    const ok = await confirmDialog({
        title: o.title,
        message: o.message,
        confirmLabel: o.confirmLabel || 'Save',
        detailHtml: `<textarea class="form-control form-control-sm mt-2" id="pfmDialogNote" rows="2" maxlength="2000" placeholder="${esc(o.placeholder || '')}">${esc(o.value || '')}</textarea>`,
    });
    if (!ok) return null;
    const ta = document.getElementById('pfmDialogNote');
    return ta ? ta.value.trim() : '';
}
window.noteDialog = noteDialog;

// ---------------------------------------------------------------------------
// Undo for single-row deletes. The row goes at once and a toast offers Undo
// for ~8 seconds; the DELETE is only sent when the toast runs out, when the
// user moves to another page, or when the tab is hidden or closed (then with
// fetch keepalive). Undo puts the row back without any request. A DELETE
// that fails puts the row back and says so. Bulk and destructive-at-scale
// actions (a whole portfolio, a budget with its lines, a restore) keep
// confirmDialog.
// ---------------------------------------------------------------------------
const DEFERRED_DELETE_MS = 8000;
// A paused toast (hovered or focused) gets at least this long once resumed.
const DEFERRED_DELETE_RESUME_MS = 2000;

// The queue behind deferredDelete(), with its clock, timers and toast passed
// in so the JS tests can drive it with fake timers. env: { setTimer,
// clearTimer, now, showToast({label, durationMs, onUndo, onPause, onResume,
// onDismiss}) -> {close, countdown({remaining, total, paused})},
// notify(msg, level), withKeepalive(fn) }. countdown is called whenever the
// timer starts, pauses or resumes, so the toast shows the real time left.
function createDeferredDeleteQueue(env) {
    const e = env || {};
    const pending = new Map();
    const afterCommit = [];
    let seq = 0;
    let inflight = 0;
    // kind:id of every row that is waiting for Undo, being deleted, or
    // deleted but not yet reloaded: list renderers leave those rows out
    // (isPendingDelete), so a re-render inside the window cannot bring one
    // back and invite a second DELETE.
    const keys = new Map();
    // Deleted on the server, waiting for the reload (onCommitted) to drop
    // them from the page's cached list.
    const gone = new Set();
    const keyOf = (kind, id) => (kind == null || id == null ? null : `${kind}:${id}`);
    function holdKey(k) { if (k) keys.set(k, (keys.get(k) || 0) + 1); }
    function dropKey(k) {
        if (!k || !keys.has(k)) return;
        const n = keys.get(k) - 1;
        if (n > 0) keys.set(k, n); else keys.delete(k);
    }

    function arm(entry, ms) {
        entry.due = (e.now ? e.now() : 0) + ms;
        entry.timer = e.setTimer(() => commit(entry.id), ms);
        tell(entry, ms, false);
    }
    // The toast's countdown follows the queue's timer: time left, the whole
    // span, and whether it is paused.
    function tell(entry, remaining, paused) {
        if (entry.toast && entry.toast.countdown) {
            try { entry.toast.countdown({ remaining, total: entry.total, paused }); } catch (_) { /* toast gone */ }
        }
    }
    function closeToast(entry) {
        if (entry.toast && entry.toast.close) {
            try { entry.toast.close(); } catch (_) { /* already gone */ }
        }
    }
    function restore(entry, reason) {
        if (!entry.opts.restoreUi) return;
        try { entry.opts.restoreUi(reason); } catch (err) { console.error('restoreUi failed', err); }
    }

    // opts: { label, kind, key, removeUi(), restoreUi(reason: 'undo'|'failed'),
    // commit() -> Promise, onCommitted(), delay }. kind + key (the row's id)
    // let list renderers skip the row while it is pending (isPending).
    // Returns the entry id.
    function add(opts) {
        const o = opts || {};
        if (typeof o.commit !== 'function') throw new Error('deferredDelete needs a commit function');
        const id = ++seq;
        const total = o.delay != null ? o.delay : DEFERRED_DELETE_MS;
        const key = keyOf(o.kind, o.key);
        const entry = { id, opts: o, key, label: String(o.label || 'item'), timer: null, due: 0, paused: null, toast: null, total };
        holdKey(key);
        if (o.removeUi) o.removeUi();
        pending.set(id, entry);
        if (e.showToast) {
            entry.toast = e.showToast({
                label: entry.label,
                durationMs: total,
                onUndo: () => undo(id),
                onPause: () => pause(id),
                onResume: () => resume(id),
                onDismiss: () => commit(id),
            });
        }
        arm(entry, total);
        return id;
    }

    function pause(id) {
        const entry = pending.get(id);
        if (!entry || entry.paused != null) return;
        e.clearTimer(entry.timer);
        entry.paused = Math.max(0, entry.due - (e.now ? e.now() : 0));
        tell(entry, entry.paused, true);
    }

    function resume(id) {
        const entry = pending.get(id);
        if (!entry || entry.paused == null) return;
        const ms = Math.max(entry.paused, DEFERRED_DELETE_RESUME_MS);
        entry.paused = null;
        arm(entry, ms);
    }

    // Undo: nothing was sent, so only the row comes back.
    function undo(id) {
        const entry = pending.get(id);
        if (!entry) return false;
        pending.delete(id);
        e.clearTimer(entry.timer);
        closeToast(entry);
        dropKey(entry.key);
        restore(entry, 'undo');
        runAfterCommit();
        return true;
    }

    // Send the DELETE now. opt.keepalive: the page is going away, so the
    // request must outlive it. Resolves true once deleted, false otherwise.
    async function commit(id, opt) {
        const entry = pending.get(id);
        if (!entry) return false;
        pending.delete(id);
        e.clearTimer(entry.timer);
        closeToast(entry);
        const run = () => entry.opts.commit();
        let ok = true;
        inflight++;
        try {
            const keep = opt && opt.keepalive && e.withKeepalive;
            await (keep ? e.withKeepalive(run) : run());
        } catch (err) {
            // 404: the row is already gone on the server (deleted in another
            // tab, or by an earlier request), which is what was asked for.
            if (!(err && Number(err.status) === 404)) {
                ok = false;
                dropKey(entry.key);
                restore(entry, 'failed');
                // A plain reason: "no connection to the server", never "Failed to fetch".
                const why = errText(err);
                if (e.notify) e.notify(`Could not delete ${entry.label}: ${why}. It is back in the list.`, 'danger');
            }
        }
        inflight--;
        if (ok) {
            if (entry.key) gone.add(entry.key);
            if (entry.opts.onCommitted) afterCommit.push(entry.opts.onCommitted);
        }
        await runAfterCommit();
        return ok;
    }

    // The reloads (onCommitted) wait until nothing else is pending or in
    // flight: reloading a list while another of its rows waits for Undo
    // would bring that row back from the server.
    async function runAfterCommit() {
        if (pending.size || inflight) return;
        const fns = afterCommit.splice(0);
        for (const fn of fns) {
            try { await fn(); } catch (err) { console.error('onCommitted failed', err); }
        }
        // The reloads read the server's list, where the deleted rows are
        // gone: their keys can be released (an id may be used again).
        if (!pending.size && !inflight) {
            gone.forEach(dropKey);
            gone.clear();
        }
    }

    // True while the row kind/id waits for Undo, is being deleted, or is
    // deleted and not yet reloaded.
    function isPending(kind, rowId) {
        const k = keyOf(kind, rowId);
        return !!k && keys.has(k);
    }

    // Send every waiting DELETE now (page change, tab hidden or closed).
    function flush(opt) {
        return Promise.all(Array.from(pending.keys()).map(id => commit(id, opt)));
    }

    return { add, undo, commit, flush, pause, resume, isPending, size: () => pending.size, has: id => pending.has(id) };
}
window.createDeferredDeleteQueue = createDeferredDeleteQueue;

// Run fn with every fetch it starts synchronously marked keepalive, so a
// DELETE sent while the tab closes still reaches the server. The API client
// methods call fetch before their first await, which is what this relies on.
function pfmWithKeepalive(fn) {
    const orig = window.fetch;
    window.fetch = (input, init) => orig(input, Object.assign({}, init, { keepalive: true }));
    try {
        return fn();
    } finally {
        window.fetch = orig;
    }
}
window.pfmWithKeepalive = pfmWithKeepalive;

// Action toasts (Undo) have their own stack at the bottom right (bottom
// centre on a phone), away from the page headers' buttons at the top right,
// and lifted above a bar stuck to the bottom of the screen (the Wealth
// Simulator's result bar, or anything marked [data-pfm-sticky-bottom]).
function _pfmActionToastHost() {
    let host = document.getElementById('pfmActionToastStack');
    if (!host) {
        host = document.createElement('div');
        host.id = 'pfmActionToastStack';
        host.className = 'toast-container pfm-action-toasts';
        host.setAttribute('aria-live', 'polite');
        document.body.appendChild(host);
    }
    host.style.setProperty('--pfm-toast-lift', `${pfmStickyBottomLift()}px`);
    return host;
}

// Height of the visible bars stuck to the bottom of the viewport (0 when none).
function pfmStickyBottomLift() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return 0;
    const vh = window.innerHeight || 0;
    let lift = 0;
    document.querySelectorAll('.fc-sticky-sum:not([hidden]), [data-pfm-sticky-bottom]').forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.bottom >= vh - 2 && r.top < vh) lift = Math.max(lift, Math.ceil(vh - r.top));
    });
    return lift;
}

// "8 s": the countdown as text, shown instead of the bar under reduced motion.
function pfmCountdownLabel(ms) {
    return `${Math.max(0, Math.ceil((Number(ms) || 0) / 1000))} s`;
}
window.pfmCountdownLabel = pfmCountdownLabel;

// Toast with one action button ("Deleted goal · Undo"). It has no timer of
// its own: the caller closes it and drives its countdown (countdown({remaining,
// total, paused}): a slim bar that empties, or the seconds as text under
// reduced motion). Hover or keyboard focus pauses the caller's timer
// (onPause/onResume) so Undo can be reached without a race. Returns
// { el, close, focusAction, countdown }.
function actionToast(o) {
    const opts = o || {};
    const host = _pfmActionToastHost();
    const el = document.createElement('div');
    el.className = 'toast show pfm-toast pfm-toast-action';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-atomic', 'true');
    el.innerHTML = `
        <div class="toast-body d-flex align-items-center gap-2">
            <i class="bi ${/^bi-[a-z0-9-]+$/.test(opts.icon || '') ? opts.icon : 'bi-trash3'} text-body-secondary" aria-hidden="true"></i>
            <span class="pfm-toast-msg me-auto"></span>
            <span class="pfm-toast-secs" aria-hidden="true"></span>
            <button type="button" class="btn btn-sm btn-outline-primary pfm-toast-act"></button>
            <button type="button" class="btn-close pfm-toast-dismiss" title="Dismiss"></button>
        </div>
        <div class="pfm-toast-timer" aria-hidden="true"><div class="pfm-toast-timer-bar"></div></div>`;
    el.querySelector('.pfm-toast-msg').textContent = String(opts.message || '');
    const act = el.querySelector('.pfm-toast-act');
    act.textContent = opts.actionLabel || 'Undo';
    if (opts.actionAriaLabel) act.setAttribute('aria-label', opts.actionAriaLabel);
    const dismiss = el.querySelector('.pfm-toast-dismiss');
    dismiss.setAttribute('aria-label', opts.dismissAriaLabel || 'Dismiss');
    let closed = false;
    // Countdown: the bar shrinks with a linear transform transition; the
    // seconds text ticks once a second (it is what shows under reduced
    // motion). Both stop while paused.
    const bar = el.querySelector('.pfm-toast-timer-bar');
    const secs = el.querySelector('.pfm-toast-secs');
    let tick = null;
    const countdown = ({ remaining, total, paused }) => {
        if (closed) return;
        const left = Math.max(0, Number(remaining) || 0);
        const span = Math.max(left, Number(total) || left || 1);
        if (tick) { clearInterval(tick); tick = null; }
        secs.textContent = pfmCountdownLabel(left);
        bar.style.transition = 'none';
        bar.style.transform = `scaleX(${left / span})`;
        el.classList.toggle('pfm-toast-paused', !!paused);
        if (paused || !left) return;
        // Commit the start width before the transition to zero begins.
        void bar.offsetWidth;
        bar.style.transition = `transform ${left}ms linear`;
        bar.style.transform = 'scaleX(0)';
        const end = Date.now() + left;
        tick = setInterval(() => { secs.textContent = pfmCountdownLabel(end - Date.now()); }, 250);
    };
    const close = () => {
        if (closed) return;
        closed = true;
        if (tick) clearInterval(tick);
        el.remove();
    };
    act.addEventListener('click', () => { if (opts.onAction) opts.onAction(); close(); });
    dismiss.addEventListener('click', () => { if (opts.onDismiss) opts.onDismiss(); close(); });
    // Focus the app moves here itself (the deleted row had it) does not
    // pause the countdown; a hover or a user's Tab into the toast does.
    let quietFocus = false;
    const pause = () => { if (!quietFocus && opts.onPause) opts.onPause(); };
    const resume = () => { if (opts.onResume) opts.onResume(); };
    el.addEventListener('mouseenter', pause);
    el.addEventListener('mouseleave', () => { if (!el.contains(document.activeElement)) resume(); });
    el.addEventListener('focusin', pause);
    const focusAction = () => {
        quietFocus = true;
        act.focus();
        quietFocus = false;
    };
    el.addEventListener('focusout', (ev) => { if (!el.contains(ev.relatedTarget) && !el.matches(':hover')) resume(); });
    host.appendChild(el);
    if (opts.durationMs) countdown({ remaining: opts.durationMs, total: opts.durationMs, paused: false });
    return { el, close, focusAction, countdown };
}
window.actionToast = actionToast;

// Undo for a change that is already saved (an inline edit saved on blur):
// a toast "<message> · Undo" for DEFERRED_DELETE_MS (hover or focus pauses
// it); Undo calls restore(), which writes the previous value back, then
// after() (the list's reload). A failed restore says so and keeps the new
// value. opts: { message, what (for the aria label), restore, after }.
function pfmUndoChangeToast(opts) {
    const o = opts || {};
    let timer = null;
    let due = Date.now() + DEFERRED_DELETE_MS;
    let left = DEFERRED_DELETE_MS;
    let t = null;
    const arm = (ms) => {
        clearTimeout(timer);
        due = Date.now() + ms;
        timer = setTimeout(() => { if (t) t.close(); }, ms);
        if (t) t.countdown({ remaining: ms, total: DEFERRED_DELETE_MS, paused: false });
    };
    t = actionToast({
        message: String(o.message || 'Changed'),
        icon: 'bi-pencil',
        actionLabel: 'Undo',
        actionAriaLabel: `Undo: put back ${o.what || 'the previous value'}`,
        onAction: async () => {
            clearTimeout(timer);
            try {
                await o.restore();
            } catch (err) {
                notify(`Could not undo the change: ${errText(err)}. The new value stays.`, 'danger');
            }
            if (o.after) {
                try { await o.after(); } catch (err) { console.error('reload after undo failed', err); }
            }
        },
        onDismiss: () => clearTimeout(timer),
        onPause: () => {
            clearTimeout(timer);
            left = Math.max(0, due - Date.now());
            t.countdown({ remaining: left, total: DEFERRED_DELETE_MS, paused: true });
        },
        onResume: () => arm(Math.max(left, DEFERRED_DELETE_RESUME_MS)),
    });
    arm(DEFERRED_DELETE_MS);
    return t;
}
window.pfmUndoChangeToast = pfmUndoChangeToast;

// The app's one queue: real timers and the action toast.
const pfmDeletes = createDeferredDeleteQueue({
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: t => clearTimeout(t),
    now: () => Date.now(),
    notify: (msg, level) => notify(msg, level),
    withKeepalive: fn => pfmWithKeepalive(fn),
    showToast: ({ label, durationMs, onUndo, onPause, onResume, onDismiss }) => {
        // The row that held focus is gone; keep keyboard users next to the
        // one thing they can still do about it.
        const ae = document.activeElement;
        const lostFocus = !ae || ae === document.body || !!(ae.closest && ae.closest('[hidden]'));
        const t = actionToast({
            message: `Deleted ${label}`,
            actionLabel: 'Undo',
            actionAriaLabel: `Undo: put back ${label}`,
            dismissAriaLabel: `Dismiss and delete ${label} now`,
            durationMs,
            onAction: onUndo, onPause, onResume, onDismiss,
        });
        if (lostFocus) t.focusAction();
        return t;
    },
});
window.pfmDeletes = pfmDeletes;

// Delete one row with Undo instead of a confirmation. opts: { label (the
// thing, e.g. 'goal "Holiday"'), kind + key (the row's list and id, see
// isPendingDelete), removeUi, restoreUi, commit, onCommitted, rerender }.
function deferredDelete(opts) {
    return pfmDeletes.add(opts);
}
window.deferredDelete = deferredDelete;

// Pure: the thing an Undo toast names, with the details that tell two rows
// of the same list apart: undoLabel('buy EXCO', ['5 Jan 2026', '€1,000'])
// → 'buy EXCO (5 Jan 2026, €1,000)'. Empty details are left out.
function undoLabel(thing, details) {
    const parts = (Array.isArray(details) ? details : [details])
        .map(d => (d == null ? '' : String(d).trim())).filter(Boolean);
    const t = String(thing == null ? '' : thing).trim() || 'item';
    return parts.length ? `${t} (${parts.join(', ')})` : t;
}
window.undoLabel = undoLabel;

// True while row `id` of list `kind` waits for Undo or is being deleted.
// Every list renderer of a kind deferredDelete is used for leaves such rows
// out, so a re-render inside the Undo window (a filter change, a reload
// after another edit) does not show them again.
function isPendingDelete(kind, id) {
    return pfmDeletes.isPending(kind, id);
}
window.isPendingDelete = isPendingDelete;

// Pure apart from the queue: `rows` without the ones pending deletion.
// idOf: the row's key (default row.id).
function withoutPendingDeletes(kind, rows, idOf) {
    const get = typeof idOf === 'function' ? idOf : (r => r && r.id);
    return (Array.isArray(rows) ? rows : []).filter(r => !isPendingDelete(kind, get(r)));
}
window.withoutPendingDeletes = withoutPendingDeletes;

// removeUi/restoreUi for the common case: hide the row around the clicked
// button (a table row, list item or anything marked [data-pfm-row]) and, on
// Undo, show it again and give the button its focus back.
function pfmRowUi(trigger, selector) {
    const row = trigger && trigger.closest
        ? trigger.closest(selector || '[data-pfm-row], tr, li, .list-group-item')
        : null;
    return {
        row,
        removeUi() { if (row) row.hidden = true; },
        restoreUi(reason) {
            if (!row) return;
            row.hidden = false;
            if (reason === 'undo' && trigger && trigger.isConnected && trigger.focus) trigger.focus();
        },
    };
}
window.pfmRowUi = pfmRowUi;

// One-call form for a row button: hide its row, wait, then commit. When the
// list was re-rendered meanwhile (the hidden row is no longer on the page:
// the renderer left it out), Undo or a failed DELETE re-renders the list
// with opts.rerender (default: onCommitted, the list's reload).
function deferredDeleteRow(trigger, opts) {
    const o = opts || {};
    const ui = pfmRowUi(trigger, o.rowSelector);
    const restoreUi = (reason) => {
        if (ui.row && !ui.row.isConnected) {
            const again = o.rerender || o.onCommitted;
            if (typeof again === 'function') {
                try { Promise.resolve(again()).catch(err => console.error('rerender failed', err)); } catch (err) { console.error('rerender failed', err); }
            }
            return;
        }
        ui.restoreUi(reason);
    };
    return deferredDelete(Object.assign({}, o, { removeUi: ui.removeUi, restoreUi }));
}
window.deferredDeleteRow = deferredDeleteRow;

// A closing or hidden tab sends what is waiting (keepalive); the sandbox the
// JS tests load this file into has no window events, hence the guards.
if (typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => { pfmDeletes.flush({ keepalive: true }); });
}
if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') pfmDeletes.flush({ keepalive: true });
    });
}

// Result box: headline + stat chips + key facts + collapsible lists.
// model: { title, level, chips: [{label, value, cls}], facts: [{label, value}],
//          lists: [{title, items: [string], level, open}], note, actions: [{label, onClick}] }
function showResultDialog(model) {
    const m = model || {};
    if (typeof bootstrap === 'undefined' || !bootstrap.Modal) { notify(m.title || 'Done', m.level); return; }
    const el = _pfmDialogEl();
    el.querySelector('#pfmDialogTitle').innerHTML =
        `<i class="bi ${_DIALOG_ICON[m.level] || _DIALOG_ICON.info}"></i><span></span>`;
    el.querySelector('#pfmDialogTitle span').textContent = m.title || 'Done';
    const chips = (m.chips || []).map(c => `
        <div class="pfm-stat ${c.cls || ''}">
            <div class="pfm-stat-value">${esc(String(c.value))}</div>
            <div class="pfm-stat-label">${esc(c.label)}</div>
        </div>`).join('');
    const facts = (m.facts || []).map(f => `
        <div class="pfm-fact"><span class="text-muted">${esc(f.label)}</span><span class="text-end">${esc(String(f.value))}</span></div>`).join('');
    const lists = (m.lists || []).filter(l => l.items && l.items.length).map((l, i) => {
        const id = `pfmDialogList${i}`;
        const MAX = 50;
        const shown = l.items.slice(0, MAX).map(t => `<li>${esc(t)}</li>`).join('');
        const more = l.items.length > MAX ? `<li class="text-muted">… and ${l.items.length - MAX} more</li>` : '';
        const badge = 'rounded-pill ' + pfmTagClass(l.level);
        return `
            <div class="mt-2">
                <button class="btn btn-link btn-sm p-0 text-decoration-none d-flex align-items-center gap-2" type="button"
                        data-bs-toggle="collapse" data-bs-target="#${id}" aria-expanded="${l.open ? 'true' : 'false'}">
                    <i class="bi bi-chevron-right pfm-chev"></i><span>${esc(l.title)}</span>
                    <span class="badge ${badge}">${l.items.length}</span>
                </button>
                <div id="${id}" class="collapse${l.open ? ' show' : ''}">
                    <ul class="small mb-0 mt-1 ps-4 pfm-result-list">${shown}${more}</ul>
                </div>
            </div>`;
    }).join('');
    const body = el.querySelector('#pfmDialogBody');
    body.innerHTML = `
        ${chips ? `<div class="pfm-stats mb-3">${chips}</div>` : ''}
        ${facts ? `<div class="pfm-facts">${facts}</div>` : ''}
        ${lists}
        ${m.note ? `<div class="small text-muted mt-3"></div>` : ''}`;
    if (m.note) body.lastElementChild.textContent = m.note;
    const footer = el.querySelector('#pfmDialogFooter');
    footer.innerHTML = '';
    const modal = bootstrap.Modal.getOrCreateInstance(el);
    (m.actions || []).forEach(a => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-sm btn-outline-primary';
        b.textContent = a.label;
        if (a.danger) b.className = 'btn btn-sm btn-outline-danger me-auto';
        b.onclick = () => {
            // afterHidden: the action opens another dialog in this same
            // element, so it waits until this one has closed.
            if (a.afterHidden && a.onClick) el.addEventListener('hidden.bs.modal', () => a.onClick(), { once: true });
            modal.hide();
            if (!a.afterHidden && a.onClick) a.onClick();
        };
        footer.appendChild(b);
    });
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'btn btn-sm btn-primary';
    ok.textContent = 'Close';
    ok.onclick = () => modal.hide();
    footer.appendChild(ok);
    modal.show();
}
window.showResultDialog = showResultDialog;

function _fmtMoneyMap(map) {
    return Object.entries(map || {})
        .filter(([, v]) => v)
        .map(([ccy, v]) => {
            try {
                return Number(v).toLocaleString(Fmt.loc(), { style: 'currency', currency: ccy, maximumFractionDigits: 2 });
            } catch (e) {
                return `${Fmt.money(v, ccy, 2)}`;
            }
        }).join(' + ');
}

function _dateSpan(from, to) {
    if (!from) return null;
    return from === to ? Fmt.date(from) : `${Fmt.date(from)} → ${Fmt.date(to)}`;
}

const _TX_TYPE_LABEL = {
    buy: ['buy', 'buys'], sell: ['sell', 'sells'], dividend: ['dividend', 'dividends'],
    interest: ['interest payment', 'interest payments'], split: ['split', 'splits'],
};

// Pure: turn an /import/save response into the result-box model, so the five
// import flows (file, text/LLM, legacy modal x2, chat) all say the same thing.
function importResultModel(r) {
    const res = r || {};
    const errors = (res.errors || []).filter(e => !String(e).startsWith('DUPLICATE'));
    const dups = (res.errors || []).filter(e => String(e).startsWith('DUPLICATE'))
        .map(e => String(e).replace(/^DUPLICATE:\s*/, ''));
    const saved = res.saved || 0;
    const bookings = res.saved_bookings || 0;
    const deposits = res.saved_deposits || 0;
    const written = saved + bookings + deposits + (res.overwritten || 0);
    const level = errors.length ? (written ? 'warning' : 'danger') : (written ? 'success' : 'info');
    const title = errors.length
        ? (written ? 'Import finished with problems' : 'Nothing imported')
        : (written ? 'Import complete' : 'Nothing new to import');

    const chips = [{ label: saved === 1 ? 'transaction' : 'transactions', value: saved, cls: saved ? 'pfm-stat-good' : '' }];
    if (bookings) chips.push({ label: bookings === 1 ? 'cash movement' : 'cash movements', value: bookings, cls: 'pfm-stat-good' });
    if (deposits) chips.push({ label: deposits === 1 ? 'fixed deposit' : 'fixed deposits', value: deposits, cls: 'pfm-stat-good' });
    if (res.overwritten) chips.push({ label: 'overwritten', value: res.overwritten, cls: 'pfm-stat-info' });
    if (res.duplicates_skipped) chips.push({ label: 'duplicates skipped', value: res.duplicates_skipped, cls: 'pfm-stat-muted' });
    if (errors.length) chips.push({ label: errors.length === 1 ? 'error' : 'errors', value: errors.length, cls: 'pfm-stat-bad' });

    const facts = [];
    const types = Object.entries(res.by_type || {}).filter(([, n]) => n)
        .map(([t, n]) => `${n} ${(_TX_TYPE_LABEL[t] || [t, t])[n === 1 ? 0 : 1]}`);
    if (types.length) facts.push({ label: 'Breakdown', value: types.join(' · ') });
    const span = _dateSpan(res.date_from, res.date_to);
    if (span) facts.push({ label: 'Dates', value: span });
    if ((res.portfolios || []).length) facts.push({ label: res.portfolios.length === 1 ? 'Account' : 'Accounts', value: res.portfolios.join(', ') });
    const bt = res.booking_totals || {};
    if (bt.Deposit) facts.push({ label: 'Deposited', value: _fmtMoneyMap(bt.Deposit) });
    if (bt.Withdrawal) facts.push({ label: 'Withdrawn', value: _fmtMoneyMap(bt.Withdrawal) });

    const lists = [
        { title: 'Errors', items: errors, level: 'danger', open: true },
        { title: 'New assets created', items: res.new_assets || [], level: 'info', open: (res.new_assets || []).length <= 5 },
        { title: 'Asset types corrected', items: res.asset_types_corrected || [], level: 'info' },
        { title: 'Skipped as duplicates', items: dups, level: 'secondary' },
    ];
    let note = null;
    if ((res.new_assets || []).length) note = 'New assets get prices on the next price refresh. Check their type and ticker on the Assets page.';
    else if (!written && res.duplicates_skipped) note = 'Everything in this file was already imported.';
    return { title, level, chips, facts, lists, note };
}
window.importResultModel = importResultModel;

// Pure: same for a bank-statement (/spending/save) response.
function spendingImportResultModel(r) {
    const res = r || {};
    const errors = res.errors || [];
    const written = (res.saved || 0) + (res.overwritten || 0);
    const level = errors.length ? (written ? 'warning' : 'danger') : (written ? 'success' : 'info');
    const title = errors.length
        ? (written ? 'Import finished with problems' : 'Nothing imported')
        : (written ? 'Bank statement imported' : 'Nothing new to import');
    const chips = [{ label: res.saved === 1 ? 'row' : 'rows', value: res.saved || 0, cls: res.saved ? 'pfm-stat-good' : '' }];
    if (res.overwritten) chips.push({ label: 'overwritten', value: res.overwritten, cls: 'pfm-stat-info' });
    if (res.duplicates_skipped) chips.push({ label: 'duplicates skipped', value: res.duplicates_skipped, cls: 'pfm-stat-muted' });
    if (res.transfers_linked) chips.push({ label: 'transfers linked', value: res.transfers_linked, cls: 'pfm-stat-info' });
    if (res.uncategorized) chips.push({ label: 'to categorise', value: res.uncategorized, cls: 'pfm-stat-warn' });
    if (errors.length) chips.push({ label: errors.length === 1 ? 'error' : 'errors', value: errors.length, cls: 'pfm-stat-bad' });
    const facts = [];
    if (res.account_name) facts.push({ label: 'Account', value: res.account_name });
    const span = _dateSpan(res.date_from, res.date_to);
    if (span) facts.push({ label: 'Dates', value: span });
    const inTxt = _fmtMoneyMap(res.money_in), outTxt = _fmtMoneyMap(res.money_out);
    if (inTxt) facts.push({ label: 'Money in', value: inTxt });
    if (outTxt) facts.push({ label: 'Money out', value: outTxt });
    if (res.latest_balance != null) {
        facts.push({
            label: 'Balance',
            value: _fmtMoneyMap({ [res.latest_balance_currency || 'EUR']: res.latest_balance })
                + (res.latest_balance_date ? ` on ${Fmt.date(res.latest_balance_date)}` : ''),
        });
    }
    let note = null;
    if (res.uncategorized) note = `${res.uncategorized} ${pluralWord(res.uncategorized, 'row')} matched no rule. Use "Select all uncategorized" → "Suggest categories (AI)" on the Spending page to file them.`;
    else if (!written && res.duplicates_skipped) note = 'Everything in this statement was already imported.';
    return { title, level, chips, facts, lists: [{ title: 'Errors', items: errors, level: 'danger', open: true }], note };
}
window.spendingImportResultModel = spendingImportResultModel;

// Show the import result once `modalEl` (the import modal being closed) has
// finished hiding — opening a second modal mid-animation leaves a stray backdrop.
function showImportResult(result, opts) {
    const o = opts || {};
    const model = (o.kind === 'spending' ? spendingImportResultModel : importResultModel)(result);
    if (o.actions) model.actions = o.actions;
    addUndoImportAction(model, result && result.undo, o.onUndone);
    // A single row added by hand words the dialog as that, not an import.
    if (o.title) model.title = o.title;
    if (o.note !== undefined) model.note = o.note;
    const open = () => showResultDialog(model);
    if (o.afterModal && o.afterModal.classList.contains('show')) {
        o.afterModal.addEventListener('hidden.bs.modal', open, { once: true });
    } else {
        open();
    }
}
window.showImportResult = showImportResult;

// ── Undo import ──────────────────────────────────────────────────────────
// Every import that writes rows returns `undo` ({batch_id, kind, expires_at,
// counts}); the result dialog offers "Undo import" until the next import of
// that kind or 30 minutes. The server removes exactly the rows that import
// created and puts back the values it overwrote (import_undo.py).

// Pure: "2 transactions, 1 cash movement and 3 bank rows" ('' for none).
function importUndoCountText(counts) {
    const c = counts || {};
    const parts = [];
    const add = (n, one, many) => { if (n) parts.push(`${n} ${n === 1 ? one : many}`); };
    add(c.transactions, 'transaction', 'transactions');
    add(c.bookings, 'cash movement', 'cash movements');
    add(c.deposits, 'fixed deposit', 'fixed deposits');
    add(c.bank_rows, 'bank row', 'bank rows');
    if (parts.length < 2) return parts.join('');
    return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}
window.importUndoCountText = importUndoCountText;

// Pure: the confirmation that names what goes and what comes back.
function importUndoConfirmText(undo) {
    const c = (undo && undo.counts) || {};
    const added = importUndoCountText(c);
    const lines = [];
    lines.push(added
        ? `Remove the ${added} this import added?`
        : 'Undo this import?');
    if (c.overwritten) {
        lines.push(`${c.overwritten} existing ${pluralWord(c.overwritten, 'row')} it overwrote ${c.overwritten === 1 ? 'gets its' : 'get their'} previous values back.`);
    }
    lines.push('Rows that were there before the import stay. Rows you changed since the import are kept.');
    return lines.join('\n');
}
window.importUndoConfirmText = importUndoConfirmText;

// Pure: the toast after an undo, from POST /import/undo's answer.
function importUndoResultText(out) {
    const r = (out && out.removed) || {};
    const gone = importUndoCountText({
        transactions: r.transactions, bookings: r.bookings,
        deposits: r.deposits, bank_rows: r.bank_rows,
    });
    let text = gone ? `Import undone: removed ${gone}.` : 'Import undone.';
    if (out && out.restored) text += ` ${out.restored} ${pluralWord(out.restored, 'row')} put back as before.`;
    if (out && out.kept) text += ` ${out.kept} changed since the import ${out.kept === 1 ? 'was' : 'were'} kept.`;
    return text;
}
window.importUndoResultText = importUndoResultText;

// Adds "Undo import" to a result-box model when the import wrote rows.
function addUndoImportAction(model, undo, onUndone) {
    if (!model || !undo || !undo.batch_id) return model;
    model.actions = (model.actions || []).concat([{
        label: 'Undo import',
        danger: true,
        afterHidden: true,
        onClick: () => pfmUndoImport(undo, onUndone),
    }]);
    return model;
}
window.addUndoImportAction = addUndoImportAction;

// Confirm, undo, say what happened, then reload the page underneath.
async function pfmUndoImport(undo, onUndone) {
    const ok = await confirmDialog({
        title: 'Undo this import?',
        message: importUndoConfirmText(undo),
        confirmLabel: 'Undo import',
        danger: true,
    });
    if (!ok) return false;
    let out;
    try {
        out = await window.apiClient.undoImport(undo.batch_id);
    } catch (err) {
        notify(`Could not undo the import: ${errText(err)}.`, 'danger');
        return false;
    }
    notify(importUndoResultText(out), out.kept ? 'warning' : 'success');
    try {
        if (typeof onUndone === 'function') await onUndone(out);
        else if (window.navigationManager) window.navigationManager.showPage(window.navigationManager.currentPage);
    } catch (err) { console.error('reload after undo failed', err); }
    return true;
}
window.pfmUndoImport = pfmUndoImport;

// Plain-text form of the same summary, for the chat thread (which reports an
// import inside the conversation instead of opening a dialog).
function importResultText(result) {
    const m = importResultModel(result);
    const lines = [`${m.title}: ` + m.chips.map(c => `${c.value} ${c.label}`).join(', ') + '.'];
    m.facts.forEach(f => lines.push(`${f.label}: ${f.value}`));
    m.lists.filter(l => l.items.length).forEach(l => {
        lines.push(`${l.title} (${l.items.length}):`);
        l.items.slice(0, 10).forEach(i => lines.push(`- ${i}`));
        if (l.items.length > 10) lines.push(`- … and ${l.items.length - 10} more`);
    });
    if (m.note) lines.push(m.note);
    return lines.join('\n');
}
window.importResultText = importResultText;

// Pure: what the launch URL asks for. `?page=<name>` comes from the manifest
// shortcuts, `?shared=file|none|error` from the service worker after a share.
// The page name is only letters, so it is safe in a selector.
function parseLaunchParams(search) {
    let params;
    try {
        params = new URLSearchParams(search || '');
    } catch (e) {
        return { page: null, shared: null, tab: null };
    }
    const page = params.get('page') || '';
    const shared = params.get('shared') || '';
    const tab = params.get('tab') || '';
    return {
        page: /^[a-z]{2,30}$/.test(page) ? page : null,
        shared: ['file', 'none', 'error'].includes(shared) ? shared : null,
        // A tab pane id (e.g. anPaneRisk): letters, digits, - and _, so it
        // is safe in a selector too.
        tab: PFM_TAB_ID_RE.test(tab) ? tab : null,
    };
}
window.parseLaunchParams = parseLaunchParams;

const PFM_TAB_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;

// Pure: the address of a page, with its tab pane id when there is one:
// `<path>?page=analytics&tab=anPaneRisk`. Same form as the manifest shortcuts.
function pageUrl(page, tab, pathname) {
    const params = new URLSearchParams();
    params.set('page', page);
    if (tab && PFM_TAB_ID_RE.test(tab)) params.set('tab', tab);
    return (pathname || '') + '?' + params.toString();
}
window.pageUrl = pageUrl;

// Pure: how showPage records a page change in the browser history.
// 'push' adds an entry (Back returns to the page before), 'replace' rewrites
// the current one, 'none' leaves it. A push to the page the address already
// names is skipped, so reloading a page (refresh, theme switch) does not
// stack duplicate entries.
function pageHistoryMode(addressPage, page, requested) {
    if (requested === 'none' || requested === 'replace') return requested;
    return addressPage === page ? 'none' : 'push';
}
window.pageHistoryMode = pageHistoryMode;

function _shareNorm(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// Pure: the account a shared file most likely belongs to, from its file name.
// The whole account name in the file name wins over a single word of it; a
// guess is returned only when exactly one account matches, else null.
function guessShareAccount(fileName, portfolios) {
    const name = _shareNorm(fileName);
    const list = portfolios || [];
    if (!name) return null;
    const full = list.filter(p => _shareNorm(p.name).length >= 3 && name.includes(_shareNorm(p.name)));
    if (full.length === 1) return full[0].id;
    if (full.length > 1) return null;
    const word = list.filter(p => String(p.name || '').split(/[^\p{L}\p{N}]+/u)
        .map(_shareNorm).some(w => w.length >= 4 && name.includes(w)));
    return word.length === 1 ? word[0].id : null;
}
window.guessShareAccount = guessShareAccount;

// Pure: an import-file response (bank or broker) as the result-box model, built
// on the models of the normal import flows so all of them read the same.
function shareImportResultModel(account, r) {
    const acc = account || {};
    const res = r || {};
    let model;
    if (acc.account_type === 'bank') {
        model = spendingImportResultModel({
            saved: res.imported || 0,
            duplicates_skipped: res.duplicates || 0,
            uncategorized: res.uncategorized || 0,
            date_from: res.date_from,
            date_to: res.date_to,
            account_name: acc.name,
        });
    } else {
        model = importResultModel({
            saved: res.imported || 0,
            saved_bookings: res.bookings_imported || 0,
            duplicates_skipped: res.duplicates_skipped || 0,
            date_from: res.first_date,
            date_to: res.last_date,
            portfolios: [res.portfolio_name || acc.name].filter(Boolean),
        });
        if (res.new_assets) {
            model.chips.push({ label: res.new_assets === 1 ? 'new asset' : 'new assets', value: res.new_assets, cls: 'pfm-stat-info' });
            model.note = 'New assets get prices on the next price refresh. Check their type and ticker on the Assets page.';
        }
        if (res.bookings_to_review) {
            model.chips.push({ label: 'cash movements to review', value: res.bookings_to_review, cls: 'pfm-stat-warn' });
        }
    }
    const warnings = res.warnings || [];
    if (warnings.length) {
        model.lists.push({ title: 'Warnings', items: warnings, level: 'warning', open: true });
        if (model.level === 'success' || model.level === 'info') model.level = 'warning';
    }
    return model;
}
window.shareImportResultModel = shareImportResultModel;

const _VIEW_TX_ACTION = { label: 'View transactions', onClick: () => window.navigationManager && window.navigationManager.showPage('transactions') };
// Kept for existing callers; type now actually selects the style.
window.showToast = function(msg, type) { notify(msg, type === 'error' ? 'danger' : type); };

// Navigate to the chat page with a pre-loaded context (thread name + opening message).
// Called from Research workbench and Portfolio Health panel.
// The later files load after pfm_core.js in the same global scope so no window. prefix needed.
function openChatWithContext(threadName, openingMessage) {
    window._chatPendingContext = { threadName, openingMessage };
    window.navigationManager.showPage('chat');
}

// ---------------------------------------------------------------------------
// Icon-only buttons and links carry their meaning in `title`, which screen
// readers don't reliably announce. Copy it to aria-label wherever the control
// has no visible text, on load and for everything rendered later.
function labelIconControls(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('button[title]:not([aria-label]), a[title]:not([aria-label])').forEach(el => {
        if (!el.textContent.trim()) el.setAttribute('aria-label', el.getAttribute('title'));
    });
}
window.labelIconControls = labelIconControls;
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
        labelIconControls(document.body);
        let queued = false;
        new MutationObserver(() => {
            // Batch bursts of re-renders into one pass per frame.
            if (queued) return;
            queued = true;
            requestAnimationFrame(() => { queued = false; labelIconControls(document.body); });
        }).observe(document.body, { childList: true, subtree: true });
    });
}

// ===========================================================================
// Forms (round 9): number fields, inline errors, saves, focus, dirty guard
// ===========================================================================
// Money, quantity, price and percent fields are <input type="text"
// inputmode="decimal" data-pfm-num="money|qty|price|pct">, never
// type="number": a number field in an English browser drops the comma, so
// "12,50" was stored as 1250. Every one is read through pfmParseNumber.

// Pure: the decimal and grouping marks of a number locale ('' or undefined =
// the browser's). Falls back to "." and "," when Intl can't tell.
function pfmNumberMarks(locale) {
    const out = { decimal: '.', group: ',' };
    try {
        const parts = new Intl.NumberFormat(locale || undefined).formatToParts(12345.6);
        const dec = parts.find(p => p.type === 'decimal');
        const grp = parts.find(p => p.type === 'group');
        if (dec) out.decimal = dec.value;
        // A space-like group mark (fr-FR, sv-SE) is no mark at all once spaces
        // are stripped.
        out.group = grp ? grp.value : '';
    } catch (e) { /* keep the fallback */ }
    return out;
}
window.pfmNumberMarks = pfmNumberMarks;

// Pure: typed number text -> {value, error}. error is '' (value is a
// number), 'empty', 'invalid' or 'ambiguous' (value null). The rules:
//  - spaces, "€", "$", "£", "EUR" and a trailing "%" are ignored; a leading
//    "-", "−" or "+" is the sign; "’" and "'" are group marks (de-CH);
//  - "." and "," both present: the later one is the decimal mark, and the
//    other must group by three ("1.234,56", "1,234.56");
//  - one mark repeated: thousands ("1.234.567");
//  - one mark once: a decimal ("12,5", "12.50", "0,125", "1234.567"),
//    except exactly three digits after it with 1 to 3 non-zero digits in
//    front ("1.234", "1,234"). Those follow the number-format setting:
//    its decimal mark reads as a decimal, its group mark as thousands. A
//    mark that is neither (a "." in fr-FR) is 'ambiguous', never a guess.
//    opts.threeDigits 'group' reads them as thousands always (whole-euro
//    balances on the Wealth Simulator).
// opts.locale overrides the setting (tests).
function pfmParseNumber(text, opts) {
    const o = opts || {};
    let s = String(text == null ? '' : text).replace(/[\s   ’']/g, '');
    s = s.replace(/^(€|\$|£|eur)/i, '').replace(/(€|\$|£|eur|%)$/i, '');
    if (!s) return { value: null, error: 'empty' };
    let neg = false;
    if (/^[-−+]/.test(s)) { neg = /^[-−]/.test(s); s = s.slice(1); }
    // "€-5" / "-€5": a currency sign after the minus
    s = s.replace(/^(€|\$|£)/, '');
    if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return { value: null, error: 'invalid' };
    const dots = (s.match(/\./g) || []).length;
    const commas = (s.match(/,/g) || []).length;
    const grouped = (intPart, mark) => {
        const m = mark === '.' ? '\\.' : mark;
        return new RegExp(`^\\d{1,3}(${m}\\d{2,3})*${m}\\d{3}$`).test(intPart);
    };
    let norm;
    if (dots && commas) {
        const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
        const grp = dec === '.' ? ',' : '.';
        const at = s.lastIndexOf(dec);
        const intPart = s.slice(0, at);
        const frac = s.slice(at + 1);
        if (s.split(dec).length > 2 || frac.includes(grp) || !grouped(intPart, grp)) {
            return { value: null, error: 'invalid' };
        }
        norm = intPart.split(grp).join('') + '.' + frac;
    } else if (dots + commas > 1) {
        const mark = dots ? '.' : ',';
        if (!grouped(s, mark)) return { value: null, error: 'invalid' };
        norm = s.split(mark).join('');
    } else if (dots + commas === 1) {
        const mark = dots ? '.' : ',';
        const [intPart, frac] = s.split(mark);
        const looksGrouped = frac.length === 3 && /^[1-9]\d{0,2}$/.test(intPart);
        let thousands = false;
        if (looksGrouped) {
            if (o.threeDigits === 'group') thousands = true;
            else {
                const marks = pfmNumberMarks(o.locale !== undefined ? o.locale : (window.PREFS && window.PREFS.numberLocale));
                if (mark === marks.group) thousands = true;
                else if (mark !== marks.decimal) return { value: null, error: 'ambiguous' };
            }
        }
        norm = thousands ? intPart + frac : (intPart || '0') + '.' + (frac || '0');
    } else {
        norm = s;
    }
    const n = Number(norm);
    if (!Number.isFinite(n)) return { value: null, error: 'invalid' };
    return { value: neg && n !== 0 ? -n : n, error: '' };
}
window.pfmParseNumber = pfmParseNumber;

// Pure: a number -> the text a number field shows after it is left, in the
// number-format setting ("1,234.5" / "1.234,5"), with grouping and no symbol.
// opts.money: two decimals when there are any ("12,50", not "12,5").
function pfmFormatNumberText(n, opts) {
    const o = opts || {};
    const v = typeof n === 'number' ? n : Number(n);
    if (!Number.isFinite(v)) return '';
    const frac = Math.abs(v % 1) > 0;
    const min = o.money && frac ? 2 : 0;
    const loc = o.locale !== undefined ? (o.locale || undefined) : Fmt.loc();
    return pfmTrueMinus(v.toLocaleString(loc, { minimumFractionDigits: min, maximumFractionDigits: o.maxDecimals != null ? o.maxDecimals : 10 }));
}
window.pfmFormatNumberText = pfmFormatNumberText;

// Pure: "12.50" in the decimal mark of the setting, for error examples.
function _pfmExample(locale) {
    return `12${pfmNumberMarks(locale).decimal}50`;
}

// Largest magnitude a form accepts; the server has the same bound.
const PFM_MAX_MAGNITUDE = 1e12;
window.PFM_MAX_MAGNITUDE = PFM_MAX_MAGNITUDE;

// Pure: the inline message for a typed number, '' when it is fine.
// rules: {required, min, gt (more than), max, integer, kind ('money'|...),
// locale, threeDigits}. Bounds are shown in the number-format setting.
function pfmNumberIssue(raw, rules) {
    const r = rules || {};
    const p = pfmParseNumber(raw, { locale: r.locale, threeDigits: r.threeDigits });
    const show = v => pfmFormatNumberText(v, { locale: r.locale });
    if (p.error === 'empty') return r.required ? (r.kind === 'money' ? 'Enter an amount.' : 'Enter a number.') : '';
    if (p.error === 'ambiguous') {
        const t = String(raw).trim();
        const mark = t.includes('.') ? '.' : ',';
        const [a, b] = t.replace(/^[-−+]/, '').split(mark);
        const dec = pfmNumberMarks(r.locale !== undefined ? r.locale : (window.PREFS && window.PREFS.numberLocale)).decimal;
        return `"${t}" could be ${a}${b} or ${a}${dec}${b}. Type ${a}${b} for the whole number, or ${a}${dec}${b} for the decimal.`;
    }
    if (p.error) return `"${String(raw).trim()}" is not a number. Use digits and one decimal mark, for example ${_pfmExample(r.locale)}.`;
    const v = p.value;
    if (r.integer && !Number.isInteger(v)) return 'Enter a whole number.';
    if (r.gt != null && !(v > r.gt)) return `Must be more than ${show(r.gt)}.`;
    if (r.min != null && v < r.min) return `Must be ${show(r.min)} or more.`;
    const max = r.max != null ? r.max : PFM_MAX_MAGNITUDE;
    if (v > max) return `Must be at most ${show(max)}.`;
    if (Math.abs(v) > PFM_MAX_MAGNITUDE) return 'This number is too large.';
    return '';
}
window.pfmNumberIssue = pfmNumberIssue;

// Pure: a Date (default now) -> its LOCAL calendar day 'YYYY-MM-DD'.
// toISOString() is UTC: before 01:00 in Madrid it gives yesterday.
function pfmLocalDate(d) {
    const x = d || new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}
window.pfmLocalDate = pfmLocalDate;

// Pure: the date range a booked date may take: 1970-01-01 to a year from
// today (the server checks the same range).
function pfmDateBounds(today) {
    const t = today || new Date();
    const max = new Date(t.getFullYear() + 1, t.getMonth(), t.getDate());
    return { min: '1970-01-01', max: pfmLocalDate(max) };
}
window.pfmDateBounds = pfmDateBounds;

// Pure: the inline message for a date field, '' when it is fine.
function pfmDateIssue(value, opts) {
    const o = opts || {};
    const v = String(value == null ? '' : value).trim();
    if (!v) return o.required ? 'Enter a date.' : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T00:00:00').getTime())) return 'Enter a valid date.';
    const b = pfmDateBounds(o.today);
    if (v < b.min || v > b.max) return `Pick a date between ${Fmt.date(b.min)} and ${Fmt.date(b.max)}.`;
    return '';
}
window.pfmDateIssue = pfmDateIssue;

// Pure: FastAPI's 422 detail list -> {field: message} (the last part of
// each `loc`), with Pydantic's "Value error, " prefix dropped. A string
// detail -> {}.
function pfmFieldErrorsFromDetail(detail) {
    const out = {};
    if (!Array.isArray(detail)) return out;
    detail.forEach(d => {
        if (!d || !Array.isArray(d.loc) || !d.loc.length) return;
        const field = String(d.loc[d.loc.length - 1]);
        const msg = String(d.msg || '').replace(/^Value error, /, '');
        if (msg && !out[field]) out[field] = msg;
    });
    return out;
}
window.pfmFieldErrorsFromDetail = pfmFieldErrorsFromDetail;

// Show `msg` under a field (empty clears it): .is-invalid, aria-invalid and
// a message linked with aria-describedby, placed after the input group.
function pfmSetFieldError(el, msg) {
    if (!el) return;
    const text = String(msg || '');
    const msgId = (el.id || ('pfmf' + Math.random().toString(36).slice(2, 8))) + 'Err';
    let box = document.getElementById(msgId);
    if (text && !box) {
        box = document.createElement('div');
        box.id = msgId;
        box.className = 'pfm-field-error';
        let anchor = el.closest('.input-group') || el;
        // A date's "= 29-11-2026" hint stays its next sibling (updateDateHint).
        if (anchor.nextElementSibling && anchor.nextElementSibling.hasAttribute('data-date-hint')) anchor = anchor.nextElementSibling;
        anchor.insertAdjacentElement('afterend', box);
    }
    if (box) {
        box.textContent = text;
        box.hidden = !text;
    }
    el.classList.toggle('is-invalid', !!text);
    if (text) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
    const described = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(x => x && x !== msgId);
    if (text) described.push(msgId);
    if (described.length) el.setAttribute('aria-describedby', described.join(' '));
    else el.removeAttribute('aria-describedby');
}
window.pfmSetFieldError = pfmSetFieldError;

function pfmClearFieldErrors(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('.is-invalid').forEach(el => pfmSetFieldError(el, ''));
    root.querySelectorAll('.pfm-form-error').forEach(el => { el.hidden = true; el.textContent = ''; });
}
window.pfmClearFieldErrors = pfmClearFieldErrors;

// A save failed: put the server's field messages under their fields
// (map: {server field: input id}) and the rest in the form's error line
// (or a toast when the form has none). Focus goes to the first bad field.
function pfmShowSaveError(form, err, map, what) {
    const fields = (err && err.fields) || {};
    // Not saved: what was typed is still unsaved.
    if (form && form.matches && form.matches('[data-pfm-guard]')) form.dataset.pfmDirty = '1';
    let first = null;
    const rest = [];
    Object.entries(fields).forEach(([f, msg]) => {
        const el = map && map[f] ? document.getElementById(map[f]) : null;
        if (el) { pfmSetFieldError(el, msg); first = first || el; } else rest.push(msg);
    });
    const reason = rest.length ? rest.join(' ') : (first ? '' : errText(err));
    const line = form && form.querySelector('.pfm-form-error');
    if (reason) {
        const text = `Couldn't save ${what || 'this'}: ${reason.replace(/[.\s]+$/, '')}.`;
        if (line) { line.textContent = text; line.hidden = false; } else notify(text, 'danger');
    }
    if (first) first.focus();
    else if (line && !line.hidden) line.focus && line.focus();
}
window.pfmShowSaveError = pfmShowSaveError;

// The rules a number field carries in its attributes.
function _pfmNumRules(el) {
    const ds = el.dataset || {};
    const num = v => (v == null || v === '' ? null : Number(v));
    return {
        kind: ds.pfmNum || '',
        required: el.required,
        min: num(ds.min),
        gt: num(ds.gt),
        max: num(ds.max),
        integer: ds.integer === '1',
        threeDigits: ds.threeDigits || undefined,
    };
}

// The text a number field shows (not its canonical value).
let _pfmNativeValue = null;
function pfmNumText(el) {
    if (!el) return '';
    return _pfmNativeValue ? _pfmNativeValue.get.call(el) : el.value;
}
window.pfmNumText = pfmNumText;

// Give a number field a `value` that code can read with parseFloat: the
// canonical "1234.5" for any typed form ("1.234,5", "1,234.50"), '' when
// empty and 'NaN' when unreadable (never a guess). Setting `value` from
// code shows it in the number-format setting. Idempotent.
function pfmUpgradeNumInput(el) {
    if (!el || el._pfmNum || typeof HTMLInputElement === 'undefined') return;
    _pfmNativeValue = _pfmNativeValue || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    const nat = _pfmNativeValue;
    el._pfmNum = true;
    Object.defineProperty(el, 'value', {
        configurable: true,
        get() {
            const raw = nat.get.call(this);
            const p = pfmParseNumber(raw, { threeDigits: this.dataset.threeDigits || undefined });
            if (p.error === 'empty') return '';
            return p.error ? 'NaN' : String(p.value);
        },
        set(v) {
            const s = v == null ? '' : String(v);
            // Code sets canonical numbers ("1234.5", 0.125): show them formatted.
            if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s.trim()) && document.activeElement !== this) {
                nat.set.call(this, pfmFormatNumberText(Number(s), { money: this.dataset.pfmNum === 'money' }));
            } else {
                nat.set.call(this, s);
            }
        },
    });
    // Show what is already there in the setting's format.
    const now = nat.get.call(el);
    if (now && /^[-+]?(\d+\.?\d*|\.\d+)$/.test(now)) el.value = now;
}
window.pfmUpgradeNumInput = pfmUpgradeNumInput;

function pfmUpgradeNumInputs(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('input[data-pfm-num]').forEach(pfmUpgradeNumInput);
}
window.pfmUpgradeNumInputs = pfmUpgradeNumInputs;

// Check one number or date field and show its message; true when it is fine.
function pfmCheckField(el) {
    if (!el) return true;
    let msg = '';
    // Fields with their own messages (the Wealth Simulator rates).
    if (el.dataset && el.dataset.pfmOwnErrors === '1') return true;
    if (el.matches('input[data-pfm-num]')) msg = pfmNumberIssue(pfmNumText(el), _pfmNumRules(el));
    else if (el.matches('input[data-pfm-date]')) msg = pfmDateIssue(el.value, { required: el.required });
    pfmSetFieldError(el, msg);
    return !msg;
}
window.pfmCheckField = pfmCheckField;

// Check every number and date field in `root`; focus the first bad one.
// true when all are fine.
function pfmCheckFields(root) {
    if (!root || !root.querySelectorAll) return true;
    let first = null;
    root.querySelectorAll('input[data-pfm-num], input[data-pfm-date]').forEach(el => {
        if (el.disabled || el.closest('[hidden]')) return;
        if (!pfmCheckField(el)) first = first || el;
    });
    if (first) first.focus();
    return !first;
}
window.pfmCheckFields = pfmCheckFields;

// Saved: one "Added …"/"Saved …" toast, and the new or edited row (when
// given) gets a short highlight and the focus on its first action.
function pfmSaved(message, row) {
    notify(message, 'success');
    if (!row) return;
    row.classList.remove('pfm-row-saved');
    // Restart the animation when the same row is saved twice.
    void row.offsetWidth;
    row.classList.add('pfm-row-saved');
    setTimeout(() => row.classList.remove('pfm-row-saved'), 2600);
    // The row's own buttons (Edit) before a link in its name cell.
    const action = row.matches('button, a, [tabindex]') ? row
        : (row.querySelector('button:not([disabled])') || row.querySelector('a[href], [tabindex="0"]'));
    if (action) action.focus({ preventScroll: false });
    else { row.setAttribute('tabindex', '-1'); row.focus(); }
}
window.pfmSaved = pfmSaved;

// Hide a modal and resolve once it is gone (Bootstrap then has given focus
// back to its opener, so a later focus on a saved row sticks).
function pfmHideModal(modalEl) {
    return new Promise(resolve => {
        if (!modalEl || typeof bootstrap === 'undefined' || !modalEl.classList.contains('show')) { resolve(); return; }
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        modalEl.addEventListener('hidden.bs.modal', finish, { once: true });
        // A modal that never finishes its transition still lets the save go on.
        setTimeout(finish, 1500);
        bootstrap.Modal.getOrCreateInstance(modalEl).hide();
    });
}
window.pfmHideModal = pfmHideModal;

// ── Dirty forms ───────────────────────────────────────────────────────────
// A form with data-pfm-guard is "dirty" after the user types in it until it
// is saved or reset. Leaving the page, the app page or dismissing its modal
// asks first.
function pfmMarkClean(form) {
    if (form && form.dataset) delete form.dataset.pfmDirty;
}
window.pfmMarkClean = pfmMarkClean;

function _pfmVisible(el) {
    return !!(el && (el.offsetParent || (el.getClientRects && el.getClientRects().length)));
}

// The dirty guarded forms inside `root` that are on screen.
function pfmDirtyForms(root) {
    const r = root || document;
    if (!r.querySelectorAll) return [];
    return Array.from(r.querySelectorAll('form[data-pfm-guard][data-pfm-dirty]')).filter(_pfmVisible);
}
window.pfmDirtyForms = pfmDirtyForms;

function _pfmResetForm(form) {
    if (!form) return;
    form.reset();
    pfmClearFieldErrors(form);
    pfmMarkClean(form);
}

// Ask before a page change drops unsaved typing. Resolves true to go on.
async function pfmConfirmLeave(root) {
    const dirty = pfmDirtyForms(root);
    if (!dirty.length) return true;
    const ok = await confirmDialog({
        title: 'Discard unsaved changes?',
        message: 'You typed in a form and did not save it. Leaving this page discards what you typed.',
        confirmLabel: 'Discard changes',
        danger: true,
    });
    if (ok) dirty.forEach(_pfmResetForm);
    return ok;
}
window.pfmConfirmLeave = pfmConfirmLeave;

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('DOMContentLoaded', () => pfmUpgradeNumInputs(document));
    // Fields rendered later upgrade when first focused (before any typing).
    document.addEventListener('focusin', e => {
        const t = e.target;
        if (t && t.matches && t.matches('input[data-pfm-num]')) pfmUpgradeNumInput(t);
    });
    // Leaving a number field: show what was read, in the setting's format,
    // or the reason it can't be read.
    document.addEventListener('focusout', e => {
        const t = e.target;
        if (!t || !t.matches) return;
        // Going straight to a submit button: the save checks the field. A
        // message shown now would push the button away under the pointer.
        const toSubmit = e.relatedTarget && e.relatedTarget.matches && e.relatedTarget.matches('[type="submit"]');
        if (toSubmit) return;
        if (t.matches('input[data-pfm-num]')) {
            pfmUpgradeNumInput(t);
            const raw = pfmNumText(t);
            if (pfmCheckField(t) && raw.trim() && _pfmNativeValue) {
                const p = pfmParseNumber(raw, { threeDigits: t.dataset.threeDigits || undefined });
                if (!p.error) _pfmNativeValue.set.call(t, pfmFormatNumberText(p.value, { money: t.dataset.pfmNum === 'money' }));
            }
        } else if (t.matches('input[data-pfm-date]') && t.value) {
            pfmCheckField(t);
        }
    });
    document.addEventListener('input', e => {
        const t = e.target;
        if (!t || !t.closest) return;
        // Typing clears that field's message; the form becomes dirty.
        if (t.classList && t.classList.contains('is-invalid')) pfmSetFieldError(t, '');
        const form = t.closest('form[data-pfm-guard]');
        if (form) form.dataset.pfmDirty = '1';
    });
    document.addEventListener('change', e => {
        const form = e.target && e.target.closest && e.target.closest('form[data-pfm-guard]');
        if (form && e.isTrusted) form.dataset.pfmDirty = '1';
    });
    document.addEventListener('reset', e => {
        if (e.target && e.target.matches && e.target.matches('form')) {
            const form = e.target;
            pfmClearFieldErrors(form);
            pfmMarkClean(form);
            // The reset values land after this event: refresh the date hints then.
            setTimeout(() => updateAllDateHints(form), 0);
        }
    }, true);
    // Before any form's own submit handler: a bad number or date stops the
    // save with its message next to the field.
    document.addEventListener('submit', e => {
        const form = e.target;
        if (!form || !form.querySelectorAll) return;
        // Forms that check every field themselves (so all messages show at
        // once, selects included) call pfmCheckFields in their own handler.
        if (form.hasAttribute('data-pfm-self-check')) return;
        if (!pfmCheckFields(form)) {
            e.preventDefault();
            e.stopImmediatePropagation();
            return;
        }
        // Sent: what was typed is no longer unsaved (a failed save shows its
        // error in place, and typing again marks the form dirty again).
        pfmMarkClean(form);
    }, true);
    if (typeof window.addEventListener === 'function') window.addEventListener('beforeunload', e => {
        if (pfmDirtyForms(document).length) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    // ── Modals ────────────────────────────────────────────────────────────
    // Open: focus the first field (not the dialog), remember the opener.
    document.addEventListener('show.bs.modal', e => {
        const m = e.target;
        m._pfmOpener = document.activeElement;
        m._pfmUserDismiss = false;
        pfmUpgradeNumInputs(m);
    });
    document.addEventListener('shown.bs.modal', e => {
        const m = e.target;
        if (m.dataset.pfmNoAutofocus === '1') return;
        // A dialog that already moved focus into itself keeps it.
        if (m.contains(document.activeElement) && document.activeElement !== m) return;
        // The first visible field (a login tab that is not shown is skipped).
        const first = Array.from(m.querySelectorAll('.modal-body input:not([type=hidden]):not([disabled]):not([readonly]), .modal-body select:not([disabled]), .modal-body textarea:not([disabled])'))
            .find(_pfmVisible);
        if (first) first.focus();
    });
    // Dismissed by the user (×, Cancel, Escape, a click outside), not hidden
    // by a save: a dirty form asks first, and an add form starts empty the
    // next time it opens.
    document.addEventListener('click', e => {
        const m = e.target && e.target.closest && e.target.closest('.modal');
        if (!m) return;
        if (e.target === m || e.target.closest('[data-bs-dismiss="modal"]')) m._pfmUserDismiss = true;
    }, true);
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        const m = document.querySelector('.modal.show');
        if (m) m._pfmUserDismiss = true;
    }, true);
    document.addEventListener('hide.bs.modal', e => {
        const m = e.target;
        if (!m._pfmUserDismiss || m._pfmDiscardOk) return;
        const dirty = Array.from(m.querySelectorAll('form[data-pfm-guard][data-pfm-dirty]'));
        if (!dirty.length) return;
        e.preventDefault();
        m._pfmUserDismiss = false;
        _pfmAskDiscardInModal(m, dirty);
    });
    document.addEventListener('hidden.bs.modal', e => {
        const m = e.target;
        if (m._pfmUserDismiss || m._pfmDiscardOk) {
            m.querySelectorAll('form[data-pfm-reset]').forEach(_pfmResetForm);
        }
        const bar = m.querySelector('.pfm-discard-bar');
        if (bar) bar.remove();
        m._pfmUserDismiss = false;
        m._pfmDiscardOk = false;
        // Focus never drops to <body>.
        if (document.activeElement === document.body || !document.activeElement) {
            if (typeof _pfmReturnFocus === 'function') _pfmReturnFocus(m._pfmOpener);
        }
    });
}

// Inside a modal: "Discard what you typed?" with Discard / Keep editing,
// instead of a second dialog on top of the first.
function _pfmAskDiscardInModal(m, forms) {
    const footer = m.querySelector('.modal-footer') || m.querySelector('.modal-content');
    if (!footer) return;
    let bar = m.querySelector('.pfm-discard-bar');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'pfm-discard-bar';
        bar.setAttribute('role', 'alert');
        bar.innerHTML = `<span>Discard what you typed?</span>
            <button type="button" class="btn btn-sm btn-outline-secondary" data-pfm-keep>Keep editing</button>
            <button type="button" class="btn btn-sm btn-danger" data-pfm-discard>Discard</button>`;
        footer.insertAdjacentElement('beforebegin', bar);
        bar.querySelector('[data-pfm-keep]').addEventListener('click', () => {
            bar.remove();
            const f = forms[0] && forms[0].querySelector('input, select, textarea');
            if (f) f.focus();
        });
        bar.querySelector('[data-pfm-discard]').addEventListener('click', () => {
            forms.forEach(_pfmResetForm);
            m._pfmDiscardOk = true;
            const inst = bootstrap.Modal.getInstance(m);
            if (inst) inst.hide();
        });
    }
    bar.querySelector('[data-pfm-keep]').focus();
}

// Focus never drops to <body> after a save re-renders or hides what had
// it (a collapsed add form, a re-rendered list): it moves to the same
// element again (same id), else to the closest part of the page that is
// still there.
const _pfmFocusTrail = { el: null, chain: [], disabled: null };
if (typeof document !== 'undefined' && document.addEventListener && typeof MutationObserver !== 'undefined') {
    document.addEventListener('focusin', e => {
        const t = e.target;
        if (!t || t === document.body) return;
        _pfmFocusTrail.el = t;
        _pfmFocusTrail.disabled = null;
        const chain = [];
        for (let p = t.parentElement; p && p !== document.body; p = p.parentElement) chain.push(p);
        _pfmFocusTrail.chain = chain;
    });
    // A click elsewhere is the user's choice of focus, not a lost one.
    document.addEventListener('pointerdown', () => { _pfmFocusTrail.el = null; _pfmFocusTrail.disabled = null; }, true);
    document.addEventListener('DOMContentLoaded', () => {
        let queued = false;
        const check = () => {
            queued = false;
            const last = _pfmFocusTrail.el;
            if (document.activeElement !== document.body || !last) return;
            // An open modal handles its own focus (hidden.bs.modal above).
            if (document.querySelector('.modal.show')) return;
            if (last.closest && last.closest('.modal')) return;
            if (last.isConnected && _pfmVisible(last)) {
                // A save button disabled while it works loses focus; it gets
                // it back when it is enabled again.
                if (last.disabled) { _pfmFocusTrail.disabled = last; return; }
                if (_pfmFocusTrail.disabled === last) { _pfmFocusTrail.disabled = null; last.focus({ preventScroll: true }); }
                return;
            }
            const again = last.id ? document.getElementById(last.id) : null;
            if (again && again !== last && _pfmVisible(again)) { again.focus({ preventScroll: true }); return; }
            const near = _pfmFocusTrail.chain.find(p => p.isConnected && _pfmVisible(p));
            if (!near) return;
            const target = near.querySelector('button:not([disabled]), a[href], input:not([type=hidden]):not([disabled]), select, textarea, [tabindex="0"]');
            if (target && _pfmVisible(target)) { target.focus({ preventScroll: true }); return; }
            if (!near.hasAttribute('tabindex')) near.setAttribute('tabindex', '-1');
            near.focus({ preventScroll: true });
        };
        new MutationObserver(() => {
            if (queued) return;
            queued = true;
            setTimeout(check, 0);
        }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'style', 'disabled'] });
    });
}
