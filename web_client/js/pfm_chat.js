// pfm_chat.js — the Chat and Reports pages.
// Classic script sharing one global scope; load order is defined in index.html.

// Chat page
// ---------------------------------------------------------------------------

// Pure helpers (window-exported for the DOM-free tests)

// Enter (and Ctrl/Cmd+Enter) sends; Shift+Enter inserts a newline. Never
// while an IME is composing (Enter then confirms the candidate). On a touch
// screen (coarse: true) Enter stays a newline, as phone keyboards expect, and
// the send button sends; Ctrl/Cmd+Enter still works from a tablet keyboard.
function chatIsSendKey(e, coarse = false) {
    if (!e || e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return false;
    if (e.ctrlKey || e.metaKey) return true;
    if (coarse) return false;
    return !e.shiftKey && !e.altKey;
}

// The chat panel's height in px: from its top to the bottom of the visible
// viewport, less the page's own bottom padding. Measured, because CSS viewport
// units and a fixed top-bar height do not hold on every phone browser (the
// panel then stops short of the bottom). null = nothing usable to measure, so
// the CSS height stays. Pure.
function chatPanelHeight({ viewportH, panelTop, bottomGap = 0, min = 0 } = {}) {
    const vh = Number(viewportH);
    const top = Number(panelTop);
    if (!(vh > 0) || !Number.isFinite(top)) return null;
    return Math.max(Math.floor(vh - top - (Number(bottomGap) || 0)), Number(min) || 0);
}
window.chatPanelHeight = chatPanelHeight;

// Size the chat panel to the screen it is actually on. Runs when the page
// opens and whenever the viewport changes (rotation, a browser toolbar
// showing or hiding, a window resize).
function fitChatPanel() {
    const page = document.getElementById('chatPage');
    const panel = page && page.querySelector('.chat-panel');
    if (!panel || !panel.getClientRects().length) return;
    const content = page.closest('.app-content');
    // What the page keeps free under the panel: the content padding, which
    // the phone layout cancels with a negative page margin.
    const gap = Math.max(0,
        (content ? parseFloat(getComputedStyle(content).paddingBottom) || 0 : 0)
        + (parseFloat(getComputedStyle(page).marginBottom) || 0));
    const phone = window.matchMedia('(max-width: 575.98px)').matches;
    const h = chatPanelHeight({
        viewportH: window.innerHeight,
        panelTop: panel.getBoundingClientRect().top + window.scrollY,
        bottomGap: gap,
        min: phone ? 300 : 420,
    });
    if (h) panel.style.height = h + 'px';
}
window.fitChatPanel = fitChatPanel;

// After the page's fade-in (it shifts the panel by a few px while it runs).
function fitChatPanelSoon() {
    requestAnimationFrame(fitChatPanel);
    setTimeout(fitChatPanel, 350);
}
window.fitChatPanelSoon = fitChatPanelSoon;

// Plain words for the model tiers; the exact model goes in a tooltip only.
const CHAT_TIER_LABELS = { fast: 'Quick', main: 'Standard', heavy: 'Thorough' };

// Tier word for a tier id, or guessed from a model slug (older messages
// stored only the model). '' when nothing fits.
function chatTierLabel(tier, model) {
    if (tier && CHAT_TIER_LABELS[tier]) return CHAT_TIER_LABELS[tier];
    const m = String(model || '').toLowerCase();
    if (m.includes('haiku')) return CHAT_TIER_LABELS.fast;
    if (m.includes('sonnet')) return CHAT_TIER_LABELS.main;
    if (m.includes('opus')) return CHAT_TIER_LABELS.heavy;
    return '';
}

// "Used 2 tools" chip with the calls the model made (name, arguments, ms).
function chatToolsHtml(tools) {
    if (!Array.isArray(tools) || !tools.length) return '';
    const names = [...new Set(tools.map(t => t.name))].join(', ');
    const items = tools.map(t => {
        const args = t.arguments && Object.keys(t.arguments).length ? JSON.stringify(t.arguments) : '';
        const ms = typeof t.ms === 'number' ? `<span class="text-muted">${t.ms} ms</span>` : '';
        const bad = t.ok === false ? '<span class="text-danger">failed</span>' : '';
        return `<li><i class="bi bi-tools"></i><code>${esc(t.name)}</code>${args ? `<code>${esc(args)}</code>` : ''}${ms}${bad}</li>`;
    }).join('');
    return `<details class="chat-tools"><summary><i class="bi bi-tools"></i>Used ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}: ${esc(names)}</summary><ul class="chat-tools-list">${items}</ul></details>`;
}

// Thread as Markdown: a heading, then one section per turn.
function chatSessionToMarkdown(name, messages) {
    const lines = [`# ${name || 'Chat'}`, ''];
    (messages || []).forEach(m => {
        const who = m.role === 'user' ? 'You' : 'Assistant';
        const when = m.ts ? ` — ${Fmt.date(m.ts)}` : '';
        const model = m.role !== 'user' && m.model ? ` (${m.model})` : '';
        const content = m.role === 'user' ? chatDisplayText(m.content) : String(m.content || '');
        lines.push(`## ${who}${model}${when}`, '', content.trim(), '');
        const sources = chatSourcesMarkdown(m.sources);
        if (sources) lines.push(sources);
        const tools = Array.isArray(m.tools_used) ? m.tools_used : [];
        if (tools.length) {
            lines.push(`_Tools used: ${tools.map(t => t.name).join(', ')}_`, '');
        }
    });
    return lines.join('\n');
}

// Markdown to HTML for an export, with each ```chart block embedded as a PNG
// <img> when one is known, else as a <pre> of its JSON. images is an array
// (charts in document order, which is how a thread is exported) or an object
// keyed by the chart's JSON (how a single report is exported); counter, when
// given, carries the array position across several calls.
function chatMarkdownToExportHtml(text, images, counter) {
    const pos = counter || { i: 0 };
    const render = (spec, json) => {
        const idx = pos.i++;
        const src = Array.isArray(images) ? images[idx] : (images ? images[json] : '');
        if (typeof src === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(src)) {
            return `<figure class="chart"><img src="${src}" alt="${esc(spec.title || 'Chart')}"></figure>`;
        }
        return `<pre><code>${esc(json)}</code></pre>`;
    };
    if (typeof marked !== 'undefined' && marked && marked.parse) {
        return safeMarkdownHtml(marked.parse(chatPrepareCharts(text, render), { breaks: true }), text || '');
    }
    return `<p style="white-space:pre-wrap;margin:0">${esc(text || '')}</p>`;
}

// A self-contained page around some body HTML (chat export, report export).
function chatExportPage(title, bodyHtml) {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title || 'Chat')}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1e293b;line-height:1.5}
h1{font-size:1.4rem;margin-bottom:1.5rem}
.turn{margin:0 0 1rem;display:flex;flex-direction:column}
.turn.user{align-items:flex-end}
.meta{font-size:.72rem;color:#64748b;margin-bottom:.2rem}
.bubble{padding:.6rem .9rem;border-radius:1rem;max-width:85%;border:1px solid #e2e8f0;background:#fff}
.turn.user .bubble{background:#0d6efd;color:#fff;border-color:#0d6efd}
.tools{font-size:.72rem;color:#64748b;margin-top:.2rem}
.chat-sources{font-size:.8rem;margin-top:.4rem}.chat-sources ol{margin:.2rem 0 0;padding-left:1.2rem}.chat-sources-label{font-weight:600}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #e2e8f0;padding:.2rem .4rem}
figure.chart{margin:.6rem 0}figure.chart img{max-width:100%;height:auto}
pre{background:#f1f5f9;padding:.5rem;border-radius:.4rem;overflow-x:auto}code{background:#f1f5f9;padding:0 .25rem;border-radius:.25rem}
@media print{body{margin:0}.bubble{max-width:100%}figure.chart{break-inside:avoid}}
</style></head><body>
<h1>${esc(title || 'Chat')}</h1>
${bodyHtml}
</body></html>`;
}

// Thread as a self-contained web page (also what the print/PDF export shows).
// chartImages: optional PNG data URLs of the thread's charts in order.
function chatSessionToHtml(name, messages, chartImages) {
    const counter = { i: 0 };
    const render = (m) => {
        if (m.role === 'user') return `<p style="white-space:pre-wrap;margin:0">${esc(chatDisplayText(m.content))}</p>`;
        return chatMarkdownToExportHtml(String(m.content || ''), chartImages, counter) + chatSourcesHtml(m.sources);
    };
    const turns = (messages || []).map(m => {
        const user = m.role === 'user';
        const meta = [user ? 'You' : 'Assistant', !user && m.model ? m.model : '', m.ts ? Fmt.date(m.ts) : '']
            .filter(Boolean).map(esc).join(' · ');
        const tools = Array.isArray(m.tools_used) && m.tools_used.length
            ? `<div class="tools">Tools used: ${esc(m.tools_used.map(t => t.name).join(', '))}</div>` : '';
        return `<section class="turn ${user ? 'user' : 'assistant'}"><div class="meta">${meta}</div><div class="bubble">${render(m)}</div>${tools}</section>`;
    }).join('\n');
    return chatExportPage(name, turns);
}

window.chatMarkdownToExportHtml = chatMarkdownToExportHtml;
window.chatExportPage = chatExportPage;

// ── Charts in chat ─────────────────────────────────────────────────────
// The model may answer with a fenced ```chart block holding JSON:
// {type: bar|hbar|line|area|pie|combo|waterfall, labels[], series[{name,data[],
// kind?,axis?}], title?, currency?, stacked?, unit?, x_title?, y_title?,
// right_unit?, totals?}.
// chatChartSpec returns a validated, colour-free spec or null (never throws).
const CHAT_CHART_MAX_LABELS = 60;
const CHAT_CHART_MAX_SERIES = 6;
const CHAT_CHART_TYPES = ['bar', 'hbar', 'line', 'area', 'pie', 'combo', 'waterfall'];
const CHAT_CHART_STACKABLE = ['bar', 'hbar', 'area'];

// A short plain string option ('' when absent or not a string).
function _chatChartText(v, max) {
    return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function chatChartSpec(raw) {
    let o = raw;
    if (typeof raw === 'string') {
        try { o = JSON.parse(raw); } catch (e) { return null; }
    }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    if (!CHAT_CHART_TYPES.includes(o.type)) return null;
    if (!Array.isArray(o.labels) || !o.labels.length || o.labels.length > CHAT_CHART_MAX_LABELS) return null;
    if (!Array.isArray(o.series) || !o.series.length || o.series.length > CHAT_CHART_MAX_SERIES) return null;
    const labels = o.labels.map(l => String(l));
    const series = [];
    for (const s of o.series) {
        if (!s || typeof s !== 'object' || !Array.isArray(s.data) || s.data.length !== labels.length) return null;
        if (!s.data.every(v => typeof v === 'number' && Number.isFinite(v))) return null;
        const item = { name: String(s.name == null ? '' : s.name), data: s.data.slice() };
        if (o.type === 'combo') {
            // An unknown kind or axis falls back to the default (bar, left).
            item.kind = s.kind === 'line' ? 'line' : 'bar';
            item.axis = s.axis === 'right' ? 'right' : 'left';
        }
        series.push(item);
    }
    const currency = typeof o.currency === 'string' && /^[A-Za-z]{3}$/.test(o.currency) ? o.currency.toUpperCase() : 'EUR';
    // A pie and a waterfall show the first series only.
    const single = o.type === 'pie' || o.type === 'waterfall';
    let totals = [];
    if (o.type === 'waterfall' && Array.isArray(o.totals)) {
        totals = [...new Set(o.totals.filter(i => Number.isInteger(i) && i >= 0 && i < labels.length))].sort((a, b) => a - b);
    }
    return {
        type: o.type,
        title: o.title == null ? '' : String(o.title).slice(0, 120),
        labels,
        series: single ? series.slice(0, 1) : series,
        currency,
        stacked: CHAT_CHART_STACKABLE.includes(o.type) && o.stacked === true,
        unit: _chatChartText(o.unit, 24),
        x_title: _chatChartText(o.x_title, 80),
        y_title: _chatChartText(o.y_title, 80),
        right_unit: _chatChartText(o.right_unit, 24),
        totals,
    };
}

// Bars of a waterfall: deltas float from the running sum; a total bar is drawn
// from zero and shows the running sum (its own value only seeds index 0).
function chatWaterfallPoints(spec) {
    const data = spec.series[0].data;
    const totals = new Set(spec.totals || []);
    let running = 0;
    return data.map((v, i) => {
        if (totals.has(i)) {
            if (i === 0) running = v;
            return { start: 0, end: running, value: running, total: true };
        }
        const start = running;
        running += v;
        return { start, end: running, value: v, total: false };
    });
}

// "#rrggbb" or "rgb(r, g, b)" with an alpha; anything else is returned as is.
function chatColourAlpha(c, alpha) {
    const s = String(c || '').trim();
    let m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) {
        const n = parseInt(m[1], 16);
        return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
    }
    m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(s);
    return m ? `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})` : s;
}

// How a value is written: money by default, a plain number plus the unit when
// the spec has one ("%" sticks to the number, other units follow a space).
// right axis values of a combo chart use right_unit and are never money.
function chatChartFormatter(spec, fmtMoney, right) {
    const money = fmtMoney || ((v, c) => Fmt.money(v, c, 2));
    const unit = right ? spec.right_unit : spec.unit;
    if (!unit && !right) return v => money(v, spec.currency);
    const num = v => (Math.round(v * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
    return v => `${num(v)}${unit === '%' ? '%' : (unit ? ' ' + unit : '')}`;
}

// Chart.js config for a spec; colour(i) gives the i-th series/slice colour.
// extras: {fmtTokens: {good, bad, neutral}, onPick(labelIndex, seriesIndex)}.
function chatChartConfig(spec, colour, fmtMoney, extras) {
    const ex = extras || {};
    const tokens = ex.tokens || {};
    const fmtLeft = chatChartFormatter(spec, fmtMoney, false);
    const fmtRight = chatChartFormatter(spec, fmtMoney, true);
    const pie = spec.type === 'pie';
    const hbar = spec.type === 'hbar';
    const waterfall = spec.type === 'waterfall';
    const combo = spec.type === 'combo';
    const area = spec.type === 'area';
    const usesRight = combo && spec.series.some(s => s.axis === 'right');
    const fmtFor = s => (combo && s.axis === 'right') ? fmtRight : fmtLeft;

    let datasets;
    let points = null;
    if (waterfall) {
        points = chatWaterfallPoints(spec);
        const colours = points.map(p => p.total ? (tokens.neutral || colour(2)) : (p.value >= 0 ? (tokens.good || colour(0)) : (tokens.bad || colour(1))));
        datasets = [{ label: spec.series[0].name, data: points.map(p => [p.start, p.end]),
                      backgroundColor: colours, borderColor: colours, borderWidth: 0 }];
    } else {
        datasets = spec.series.map((s, i) => {
            if (pie) {
                return { label: s.name, data: s.data, backgroundColor: spec.labels.map((_, j) => colour(j)),
                         borderColor: 'transparent', borderWidth: 0 };
            }
            const c = colour(i);
            const asLine = spec.type === 'line' || area || (combo && s.kind === 'line');
            const base = asLine
                ? { label: s.name, data: s.data, borderColor: c, borderWidth: 2, pointRadius: 2, tension: 0.2,
                    backgroundColor: area ? chatColourAlpha(c, 0.35) : 'transparent', fill: area }
                : { label: s.name, data: s.data, backgroundColor: c, borderColor: c, borderWidth: 0 };
            if (combo) {
                base.type = asLine ? 'line' : 'bar';
                base.yAxisID = s.axis === 'right' ? 'y1' : 'y';
                // Lines are drawn on top of the bars.
                base.order = asLine ? 0 : 1;
            }
            return base;
        });
    }

    const options = {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
            legend: { display: !waterfall && (pie || spec.series.length > 1), position: 'bottom' },
            title: { display: !!spec.title, text: spec.title },
            tooltip: { callbacks: { label: item => {
                if (waterfall) {
                    const p = points[item.dataIndex];
                    return ` ${p.total ? '' : (p.value > 0 ? '+' : '')}${fmtLeft(p.value)}`;
                }
                const s = spec.series[item.datasetIndex];
                const v = item.raw;
                return ` ${item.dataset.label ? item.dataset.label + ': ' : (pie ? item.label + ': ' : '')}${(s ? fmtFor(s) : fmtLeft)(v)}`;
            } } },
        },
    };
    if (!pie) {
        const valueAxis = (fmt, extra) => Object.assign({ stacked: spec.stacked, ticks: { callback: v => fmt(v) } }, extra || {});
        const titled = (axis, text) => (text ? Object.assign(axis, { title: { display: true, text } }) : axis);
        const category = { stacked: spec.stacked };
        const value = valueAxis(fmtLeft);
        if (hbar) {
            options.indexAxis = 'y';
            options.scales = { x: titled(value, spec.x_title), y: titled(category, spec.y_title) };
        } else {
            options.scales = { x: titled(category, spec.x_title), y: titled(value, spec.y_title) };
            if (usesRight) {
                options.scales.y1 = valueAxis(fmtRight, { position: 'right', grid: { drawOnChartArea: false } });
            }
        }
        if (spec.type === 'line' || area || combo) {
            options.interaction = { mode: 'nearest', intersect: false, axis: 'x' };
        }
    }
    if (ex.onPick) {
        options.onClick = (evt, els) => {
            if (els && els.length) ex.onPick(els[0].index, els[0].datasetIndex);
        };
        options.onHover = (evt, els) => {
            const t = evt && evt.native && evt.native.target;
            if (t && t.style) t.style.cursor = els && els.length ? 'pointer' : 'default';
        };
    }
    return { type: pie ? 'doughnut' : (hbar || waterfall || combo ? 'bar' : (area ? 'line' : spec.type)),
             data: { labels: spec.labels, datasets }, options };
}

// The question a click on a bar, slice or point sends.
function chatChartDrillPrompt(spec, labelIndex, seriesIndex) {
    if (!spec || !Array.isArray(spec.labels) || !(labelIndex >= 0) || labelIndex >= spec.labels.length) return '';
    let text = spec.title
        ? `Break down "${spec.labels[labelIndex]}" from the chart "${spec.title}" in more detail.`
        : `Break down "${spec.labels[labelIndex]}" from the chart above in more detail.`;
    const s = spec.series && spec.series.length > 1 ? spec.series[seriesIndex] : null;
    if (s && s.name) text += ` Focus on the series "${s.name}".`;
    return text;
}

// Replace each valid ```chart fence with a placeholder <div> (JSON kept,
// escaped, in data-chart); an invalid one stays a normal code block. render
// (optional) builds the replacement HTML from (spec, json) instead.
function chatPrepareCharts(text, render) {
    return String(text || '').replace(/(^|\n)```chart[ \t]*\n([\s\S]*?)\n?```[ \t]*(?=\n|$)/g, (m, lead, body) => {
        const spec = chatChartSpec(body);
        if (!spec) return m;
        const json = JSON.stringify(spec);
        if (render) return `${lead}\n${render(spec, json)}\n`;
        return `${lead}\n<div class="chat-chart" data-chart="${esc(json)}"></div>\n`;
    });
}

window.chatChartSpec = chatChartSpec;
window.chatChartConfig = chatChartConfig;
window.chatPrepareCharts = chatPrepareCharts;
window.chatWaterfallPoints = chatWaterfallPoints;
window.chatChartDrillPrompt = chatChartDrillPrompt;
window.chatColourAlpha = chatColourAlpha;

// ── Tables in chat: CSV and click-to-sort ──────────────────────────────
// Rows are arrays of strings (header row first).
function tableToCsv(rows) {
    const cell = v => {
        const s = String(v == null ? '' : v);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return (rows || []).map(r => (r || []).map(cell).join(',')).join('\r\n');
}

// Best-effort number from a table cell: "1,234.50 €", "€1.234,50", "(250)",
// "-12.5%", "3 months". NaN when the cell is not a number.
function chatParseNumber(text) {
    const s = String(text == null ? '' : text).replace(/[  ]/g, ' ').trim();
    const m = /^([-+−(]?)\s*(?:[€$£¥]\s*)?(\d[\d.,\s]*)\s*(?:[€$£¥]|%|[A-Za-z]{1,12}\.?)?\s*(\)?)\s*$/.exec(s);
    if (!m) return NaN;
    const neg = m[1] === '-' || m[1] === '−' || (m[1] === '(' && m[3] === ')');
    let core = m[2].replace(/\s+/g, '').replace(/[.,]+$/, '');
    if (!/\d/.test(core)) return NaN;
    const dots = (core.match(/\./g) || []).length;
    const commas = (core.match(/,/g) || []).length;
    let normal;
    if (dots && commas) {
        const dec = core.lastIndexOf('.') > core.lastIndexOf(',') ? '.' : ',';
        const thou = dec === '.' ? ',' : '.';
        normal = core.split(thou).join('').replace(dec, '.');
    } else if (dots + commas > 1) {
        // The same separator repeated is thousands ("1.234.567").
        normal = core.replace(/[.,]/g, '');
    } else if (dots + commas === 1) {
        const sep = dots ? '.' : ',';
        const [head, tail] = core.split(sep);
        // One separator then exactly three digits reads as thousands, as in
        // the import parsers ("10.000" is 10000), unless the head is 0.
        normal = tail.length === 3 && head !== '0' && head.length <= 3 ? head + tail : head + '.' + tail;
    } else {
        normal = core;
    }
    const n = parseFloat(normal);
    return Number.isFinite(n) ? (neg ? -n : n) : NaN;
}

// Comparator for two cell strings: numbers numerically, text naturally,
// empty cells last; dir is 'asc' or 'desc' (empties stay last either way).
function chatSortCompare(a, b, dir) {
    const sa = String(a == null ? '' : a).trim();
    const sb = String(b == null ? '' : b).trim();
    if (!sa || !sb) return sa === sb ? 0 : (sa ? -1 : 1);
    const na = chatParseNumber(sa);
    const nb = chatParseNumber(sb);
    let cmp;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) cmp = na - nb;
    else cmp = sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
    return dir === 'desc' ? -cmp : cmp;
}

window.tableToCsv = tableToCsv;
window.chatParseNumber = chatParseNumber;
window.chatSortCompare = chatSortCompare;

// ── Sources, follow-ups and report titles ──────────────────────────────
// Only http(s) links are shown; the model's text must never become a
// javascript: URL.
function chatSafeSources(sources) {
    if (!Array.isArray(sources)) return [];
    const out = [];
    sources.forEach(s => {
        if (!s || typeof s.url !== 'string') return;
        const url = s.url.trim();
        const m = /^https?:\/\/(?:[^\s/?#@]*@)?([^\s/?#:]+)\S*$/i.exec(url);
        if (!m) return;
        out.push({ title: String(s.title || '').trim() || m[1], url, host: m[1] });
    });
    return out;
}

function chatSourcesHtml(sources) {
    const list = chatSafeSources(sources);
    if (!list.length) return '';
    const items = list.map(s =>
        `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a> <span class="text-muted">${esc(s.host)}</span></li>`).join('');
    // A long list would bury the answer: collapsed unless it is short.
    return `<details class="chat-sources"${list.length <= 3 ? ' open' : ''}><summary class="chat-sources-label"><i class="bi bi-globe2"></i> Sources (${list.length})</summary><ol>${items}</ol></details>`;
}

function chatSourcesMarkdown(sources) {
    const list = chatSafeSources(sources);
    if (!list.length) return '';
    return ['**Sources**', '', ...list.map(s => `- [${s.title.replace(/[\[\]]/g, '')}](${s.url})`), ''].join('\n');
}

// Up to four short follow-up questions as chips.
function chatFollowupsClean(followups) {
    if (!Array.isArray(followups)) return [];
    return followups.filter(f => typeof f === 'string' && f.trim()).map(f => f.trim().slice(0, 200)).slice(0, 4);
}

function chatFollowupsHtml(followups) {
    const list = chatFollowupsClean(followups);
    if (!list.length) return '';
    return `<div class="chat-followups">${list.map(f => `<button type="button" class="chat-suggestion chat-followup">${esc(f)}</button>`).join('')}</div>`;
}

// A default report title from an answer: its first heading or line.
function chatReportDefaultTitle(markdown) {
    const lines = String(markdown || '').replace(/```[\s\S]*?```/g, '').split('\n').map(l => l.trim()).filter(Boolean);
    const line = lines.find(l => /^#{1,6}\s/.test(l)) || lines.find(l => !l.startsWith('<')) || '';
    const t = line.replace(/^#{1,6}\s+/, '').replace(/[*_`>#|]/g, '').trim();
    return (t || 'Chat report').slice(0, 80);
}

window.chatSafeSources = chatSafeSources;
window.chatSourcesHtml = chatSourcesHtml;
window.chatSourcesMarkdown = chatSourcesMarkdown;
window.chatFollowupsClean = chatFollowupsClean;
window.chatFollowupsHtml = chatFollowupsHtml;
window.chatReportDefaultTitle = chatReportDefaultTitle;

// A file name for an exported thread: the name, slugified, plus the date.
// ── Chat: an answer whose connection dropped ─────────────────────────────────
// A chat turn is one request that stays silent until the answer is ready,
// which can take minutes; a phone (or a proxy) may drop it first. The server
// still finishes and saves the turn, so the page waits for the saved answer.
const CHAT_RECOVER_EVERY_MS = 5000;
const CHAT_RECOVER_MAX_MS = 5 * 60 * 1000;

// True when the request was lost on the way (dropped connection, timeout,
// a proxy that stopped waiting), not answered with an error. Pure.
function chatIsConnectionLoss(err) {
    if (!err) return false;
    const status = Number(err.status) || 0;
    if (status) return status === 504 || status === 408;
    const t = errText(err);
    return t === 'no connection to the server' || t === 'the server took too long to answer';
}
window.chatIsConnectionLoss = chatIsConnectionLoss;

// The assistant turn the server saved for the question sent when the thread
// held `before` messages; null while it is still working. Pure.
function chatSavedAnswer(reply, before) {
    const list = Array.isArray(reply) ? reply : ((reply && reply.messages) || []);
    const mine = list.slice(Math.max(0, Number(before) || 0));
    const last = mine[mine.length - 1];
    return mine.length >= 2 && last && last.role === 'assistant' ? last : null;
}
window.chatSavedAnswer = chatSavedAnswer;

// Ask for the thread's messages until the answer is there. Resolves with the
// saved assistant message, or null when the time is up or the thread is no
// longer wanted. A failed check (still offline) is just another miss.
async function chatAwaitSavedAnswer(fetchMessages, before, opts) {
    const o = opts || {};
    const everyMs = o.everyMs || CHAT_RECOVER_EVERY_MS;
    const maxMs = o.maxMs || CHAT_RECOVER_MAX_MS;
    const sleep = o.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const stillWanted = o.stillWanted || (() => true);
    for (let waited = 0; waited <= maxMs; waited += everyMs) {
        if (!stillWanted()) return null;
        try {
            const found = chatSavedAnswer(await fetchMessages(), before);
            if (found) return found;
        } catch (e) { /* still no connection: try again */ }
        if (waited + everyMs <= maxMs) await sleep(everyMs);
    }
    return null;
}
window.chatAwaitSavedAnswer = chatAwaitSavedAnswer;

function chatExportFilename(name, ext) {
    const slug = String(name || 'chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'chat';
    return `${slug}-${new Date().toISOString().slice(0, 10)}.${ext}`;
}

window.chatIsSendKey = chatIsSendKey;
window.chatTierLabel = chatTierLabel;
window.chatToolsHtml = chatToolsHtml;
window.chatSessionToMarkdown = chatSessionToMarkdown;
window.chatSessionToHtml = chatSessionToHtml;
window.chatExportFilename = chatExportFilename;

// ── Charts and tables on the page (shared by the chat and the reports) ──
function chatChartColour(i) { return cssVar(`--viz-${(i % 8) + 1}`); }
function chatChartTokens() {
    return { good: cssVar('--viz-good'), bad: cssVar('--viz-bad'), neutral: cssVar('--viz-neutral') };
}

function chatDownloadHref(filename, href) {
    const a = document.createElement('a');
    a.href = href; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
}

function chatDownloadText(filename, text, mime) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    chatDownloadHref(filename, url);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// A canvas as a PNG data URL on a white page (the canvas itself is transparent).
function chatCanvasPng(canvas) {
    try {
        const out = document.createElement('canvas');
        out.width = canvas.width; out.height = canvas.height;
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, out.width, out.height);
        ctx.drawImage(canvas, 0, 0);
        return out.toDataURL('image/png');
    } catch (e) { return ''; }
}

// One PNG per chart block in root, in document order ('' when a block is not
// drawn), the shape chatSessionToHtml takes.
function chatCollectChartImages(root) {
    return Array.from(root.querySelectorAll('.chat-chart')).map(el => {
        const canvas = el.querySelector('canvas');
        return canvas ? chatCanvasPng(canvas) : '';
    });
}

let _chatExpanded = null;
// Show a chart's spec large in the shared modal.
function chatExpandChart(spec, onPick) {
    const modalEl = document.getElementById('pfmChartModal');
    if (!modalEl || typeof bootstrap === 'undefined' || !bootstrap.Modal || typeof Chart === 'undefined') {
        notify('The large view is not available.', 'warning');
        return;
    }
    const titleEl = modalEl.querySelector('.modal-title');
    if (titleEl) titleEl.textContent = spec.title || 'Chart';
    const holder = modalEl.querySelector('.pfm-chart-modal-canvas');
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    const draw = () => {
        if (_chatExpanded) { try { _chatExpanded.destroy(); } catch (e) { /* gone */ } }
        holder.innerHTML = '<canvas></canvas>';
        const pick = onPick ? (li, si) => { modal.hide(); onPick(li, si); } : null;
        _chatExpanded = new Chart(holder.firstChild, chatChartConfig(spec, chatChartColour, null, { tokens: chatChartTokens(), onPick: pick }));
    };
    modalEl.addEventListener('shown.bs.modal', draw, { once: true });
    modalEl.addEventListener('hidden.bs.modal', () => {
        if (_chatExpanded) { try { _chatExpanded.destroy(); } catch (e) { /* gone */ } }
        _chatExpanded = null;
        holder.innerHTML = '';
    }, { once: true });
    modal.show();
}

// Draw the chart placeholders inside root (already in the DOM). opts:
// {onPick(spec, labelIndex, seriesIndex), register(chart)}. Each chart gets a
// small toolbar: PNG download and a large view.
function chatHydrateCharts(root, opts) {
    const o = opts || {};
    root.querySelectorAll('.chat-chart[data-chart]').forEach(el => {
        const raw = el.getAttribute('data-chart') || '';
        try {
            const spec = chatChartSpec(raw);
            if (!spec || typeof Chart === 'undefined') throw new Error('no chart');
            el.removeAttribute('data-chart');
            el.innerHTML = `<div class="chat-chart-bar">
                <button type="button" class="chat-chart-btn" data-chart-act="png" title="Download PNG" aria-label="Download chart as PNG"><i class="bi bi-image"></i></button>
                <button type="button" class="chat-chart-btn" data-chart-act="expand" title="Expand" aria-label="Expand chart"><i class="bi bi-arrows-fullscreen"></i></button>
            </div><div class="chat-chart-canvas"><canvas></canvas></div>`;
            const canvas = el.querySelector('canvas');
            const pick = o.onPick ? (li, si) => o.onPick(spec, li, si) : null;
            const chart = new Chart(canvas, chatChartConfig(spec, chatChartColour, null, { tokens: chatChartTokens(), onPick: pick }));
            if (o.register) o.register(chart);
            el.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-chart-act]');
                if (!btn) return;
                if (btn.dataset.chartAct === 'png') {
                    const png = chatCanvasPng(canvas);
                    if (png) chatDownloadHref(chatExportFilename(spec.title || 'chart', 'png'), png);
                    else notify('Could not export the chart.', 'warning');
                } else {
                    chatExpandChart(spec, pick ? (li, si) => o.onPick(spec, li, si) : null);
                }
            });
        } catch (e) {
            // Chart.js missing or a bad spec: show the data instead.
            el.innerHTML = `<pre class="mb-0"><code>${esc(raw)}</code></pre>`;
        }
    });
}

// Give every table in root a CSV button and click-to-sort headers.
function chatEnhanceTables(root) {
    root.querySelectorAll('table').forEach(table => {
        if (table.dataset.enhanced || !table.tHead || !table.tBodies.length) return;
        table.dataset.enhanced = '1';
        const wrap = document.createElement('div');
        wrap.className = 'chat-table-wrap';
        table.parentNode.insertBefore(wrap, table);
        const bar = document.createElement('div');
        bar.className = 'chat-table-bar';
        bar.innerHTML = '<button type="button" class="chat-chart-btn" title="Download as CSV" aria-label="Download table as CSV"><i class="bi bi-filetype-csv"></i> CSV</button>';
        const scroll = document.createElement('div');
        scroll.className = 'chat-table-scroll';
        scroll.appendChild(table);
        wrap.appendChild(bar);
        wrap.appendChild(scroll);
        bar.querySelector('button').addEventListener('click', () => {
            const rows = Array.from(table.rows).map(r => Array.from(r.cells).map(c => c.textContent.trim()));
            // A BOM so Excel reads the UTF-8 (euro signs) correctly.
            chatDownloadText(chatExportFilename('table', 'csv'), '﻿' + tableToCsv(rows), 'text/csv;charset=utf-8');
        });
        const sortBy = (th) => {
            const col = th.cellIndex;
            const dir = th.getAttribute('aria-sort') === 'ascending' ? 'desc' : 'asc';
            table.querySelectorAll('th').forEach(h => h.removeAttribute('aria-sort'));
            th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
            const body = table.tBodies[0];
            const rows = Array.from(body.rows).map((row, i) => ({ row, i, text: row.cells[col] ? row.cells[col].textContent : '' }));
            rows.sort((a, b) => chatSortCompare(a.text, b.text, dir) || a.i - b.i);
            rows.forEach(r => body.appendChild(r.row));
        };
        // Figures stay on one line (the CSS keeps .chat-num from wrapping).
        Array.from(table.tBodies).forEach(body => Array.from(body.rows).forEach(row => {
            Array.from(row.cells).forEach(cell => {
                if (!Number.isNaN(chatParseNumber(cell.textContent.trim()))) cell.classList.add('chat-num');
            });
        }));
        table.tHead.querySelectorAll('th').forEach(th => {
            th.classList.add('chat-sortable');
            th.tabIndex = 0;
            th.setAttribute('role', 'button');
            th.title = 'Sort';
            th.addEventListener('click', () => sortBy(th));
            th.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sortBy(th); }
            });
        });
    });
}

// Markdown (with chart blocks) as page HTML; the same for chat and reports.
function chatRenderMarkdown(text) {
    return window.marked ? safeMarkdownHtml(marked.parse(chatPrepareCharts(text), { breaks: true }), text) : esc(text);
}

window.chatHydrateCharts = chatHydrateCharts;
window.chatEnhanceTables = chatEnhanceTables;
window.chatRenderMarkdown = chatRenderMarkdown;
window.chatCollectChartImages = chatCollectChartImages;
window.chatDownloadText = chatDownloadText;

// Starter questions of the empty chat, in three small groups.
const CHAT_STARTERS = [
    { label: 'Portfolio', items: ['What is my total gain/loss?', 'How diversified am I?', 'Where should my next euro go?'] },
    { label: 'Spending', items: ['Where did my money go last month?', 'Which subscriptions could I cancel?', 'What changed in my spending vs. last year?'] },
    { label: 'What if', items: ['What if I lose my job?', 'What if my income drops 30%?', 'What if I buy a house?', 'What if stocks fall 40%: how long to recover?'] },
];
function chatStartersHtml() {
    return `<div class="chat-starter-groups">${CHAT_STARTERS.map(g => `
        <div class="chat-starter-group"><span class="chat-starter-label">${esc(g.label)}</span>
            <div class="chat-suggestions">${g.items.map(q => `<button type="button" class="chat-suggestion">${esc(q)}</button>`).join('')}</div>
        </div>`).join('')}</div>`;
}
window.chatStartersHtml = chatStartersHtml;

const CHAT_TIER_KEY = 'pfmChatTier';
const CHAT_WEB_KEY = 'pfmChatWebSearch';

function setupChatPage() {
    const messagesEl = document.getElementById('chatMessages');
    const inputEl    = document.getElementById('chatInput');
    const sendBtn    = document.getElementById('chatSendBtn');
    const extractBtn = document.getElementById('chatExtractBtn');
    const newBtn     = document.getElementById('chatNewBtn');
    const newBtnMob  = document.getElementById('chatNewBtnMobile');
    const sessionsList = document.getElementById('chatSessionsList');
    const threadNameEl = document.getElementById('chatActiveThreadName');
    const modelSelect  = document.getElementById('chatModelSelect');
    const exportBtn    = document.getElementById('chatExportBtn');
    const exportMenu   = document.getElementById('chatExportMenu');
    const webSearchWrap = document.getElementById('chatWebSearchWrap');
    const webSearchEl  = document.getElementById('chatWebSearch');
    if (!messagesEl || !inputEl) return;

    // Keep the panel filling the screen as the viewport changes.
    window.addEventListener('resize', fitChatPanel);
    window.addEventListener('orientationchange', fitChatPanelSoon);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', fitChatPanel);

    let sessionId = null;
    let sessions = [];
    // The turns shown in the active thread, in order — the export source.
    let currentMessages = [];
    let typingEl = null;

    const EMPTY_HTML = `
        <div class="chat-empty" id="chatEmpty">
            <i class="bi bi-robot"></i>
            <strong>What can I help you with?</strong>
            ${chatStartersHtml()}
            <span class="text-muted small">Or paste a broker statement and click <strong>Extract</strong>.</span>
        </div>`;

    function scrollBottom() { messagesEl.scrollTop = messagesEl.scrollHeight; }

    function removeEmpty() {
        const empty = document.getElementById('chatEmpty');
        if (empty) empty.remove();
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function renderMarkdown(text) {
        return window.marked ? chatRenderMarkdown(text) : escapeHtml(text);
    }

    // Charts drawn in this thread; destroyed whenever the messages are cleared.
    let chatCharts = [];
    function destroyCharts() {
        chatCharts.forEach(c => { try { c.destroy(); } catch (e) { /* already gone */ } });
        chatCharts = [];
    }

    // A click on a bar, slice or point asks for that item in more detail.
    function pickChart(spec, labelIndex, seriesIndex) {
        if (sendBtn.disabled) { notify('Wait for the current answer first.', 'info'); return; }
        const q = chatChartDrillPrompt(spec, labelIndex, seriesIndex);
        if (!q) return;
        inputEl.value = q;
        autoGrow();
        doSend();
    }

    // Draw the chart placeholders and enhance the tables of a message in the DOM.
    function hydrateCharts(root) {
        chatHydrateCharts(root, { onPick: pickChart, register: c => chatCharts.push(c) });
        chatEnhanceTables(root);
    }

    // Suggestion chips fill the composer and send.
    messagesEl.addEventListener('click', (e) => {
        const chip = e.target.closest('.chat-suggestion');
        if (chip) { inputEl.value = chip.textContent; autoGrow(); doSend(); }
        const save = e.target.closest('.chat-save-report');
        if (save) saveAnswerAsReport(save);
        const copy = e.target.closest('.chat-copy');
        if (copy) {
            const text = copy.dataset.text || '';
            (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
                .then(() => notify('Answer copied', 'success'), () => notify('Could not copy', 'warning'));
        }
    });

    // meta: {model, tier, tools_used, sources, followups, error}
    function appendMessage(role, text, ts = null, meta = {}) {
        removeEmpty();
        // Only the latest answer offers follow-ups.
        messagesEl.querySelectorAll('.chat-followups').forEach(el => el.remove());
        const isUser = role === 'user';
        const isError = !!meta.error;
        const bubbleClass = isUser ? 'chat-bubble-user' : (isError ? 'chat-bubble-error' : 'chat-bubble-assistant');
        const body = isUser ? escapeHtml(chatDisplayText(text)) : (isError ? escapeHtml(text) : renderMarkdown(text));
        const metaBits = [];
        if (ts) metaBits.push(`<span>${esc(Fmt.date(ts))}</span>`);
        if (!isUser && meta.model) {
            const tierWord = chatTierLabel(meta.tier, meta.model) || 'Assistant';
            metaBits.push(`<span title="${esc(tierWord)} answer, written by ${esc(meta.model)}"><i class="bi bi-cpu me-1"></i>${esc(tierWord)}</span>`);
        }
        if (!isUser && !isError && text) {
            metaBits.push(`<button type="button" class="chat-copy" title="Copy answer" aria-label="Copy answer" data-text="${escapeForAttr(text)}"><i class="bi bi-clipboard"></i></button>`);
            metaBits.push(`<button type="button" class="chat-copy chat-save-report" title="Save as report" aria-label="Save as report"><i class="bi bi-bookmark-plus"></i></button>`);
        }
        const extras = isUser || isError ? '' : chatToolsHtml(meta.tools_used) + chatSourcesHtml(meta.sources) + chatFollowupsHtml(meta.followups);
        const div = document.createElement('div');
        div.className = `chat-row ${isUser ? 'chat-user' : 'chat-assistant'}`;
        div.innerHTML = `
            <div class="chat-avatar"><i class="bi ${isUser ? 'bi-person-fill' : 'bi-robot'}"></i></div>
            <div class="chat-body">
                <div class="chat-bubble ${bubbleClass}">${body}</div>
                ${metaBits.length ? `<div class="chat-meta">${metaBits.join('')}</div>` : ''}
                ${extras}
            </div>`;
        messagesEl.appendChild(div);
        if (!isUser && !isError) hydrateCharts(div);
        if (!isError) {
            currentMessages.push({ role, content: text, ts, model: meta.model || null, tier: meta.tier || null, tools_used: meta.tools_used || [], sources: meta.sources || [] });
            if (exportBtn) exportBtn.disabled = false;
        }
        scrollBottom();
    }

    function showTyping() {
        hideTyping();
        removeEmpty();
        typingEl = document.createElement('div');
        typingEl.className = 'chat-row chat-assistant';
        typingEl.innerHTML = `
            <div class="chat-avatar"><i class="bi bi-robot"></i></div>
            <div class="chat-body"><div class="chat-bubble chat-bubble-assistant"><span class="chat-typing" aria-label="Thinking"><span></span><span></span><span></span></span></div></div>`;
        messagesEl.appendChild(typingEl);
        scrollBottom();
    }

    function hideTyping() {
        if (typingEl) { typingEl.remove(); typingEl = null; }
    }

    function setBusy(busy) {
        sendBtn.disabled = busy;
        extractBtn.disabled = busy;
        sendBtn.innerHTML = busy ? '<span class="spinner-border spinner-border-sm"></span>' : '<i class="bi bi-send-fill"></i>';
    }

    function autoGrow() {
        inputEl.style.height = 'auto';
        inputEl.style.height = Math.min(inputEl.scrollHeight, 192) + 'px';
    }

    function appendTransactionCard(transactions) {
        if (!transactions || transactions.length === 0) return;
        removeEmpty();

        const rows = transactions.map((tx, i) => `
            <tr>
                <td><input class="form-check-input chat-tx-select" type="checkbox" checked data-idx="${i}"></td>
                <td>${withDateMark(`<input type="date" class="form-control form-control-sm chat-tx-date" data-idx="${i}" value="${escapeForAttr(txDateInputValue(tx.date))}">`, tx)}</td>
                <td>
                    <input type="text" class="form-control form-control-sm chat-tx-symbol mb-1" data-idx="${i}" value="${escapeForAttr(tx.symbol || '')}" placeholder="Symbol">
                    <input type="text" class="form-control form-control-sm chat-tx-name" data-idx="${i}" value="${escapeForAttr(tx.asset_name || '')}" placeholder="Name">
                </td>
                <td>
                    <select class="form-select form-select-sm chat-tx-type" data-idx="${i}">
                        ${['buy','sell','dividend','interest'].map(t => `<option value="${t}" ${(tx.tx_type||'') === t ? 'selected' : ''}>${txTypeLabel(t)}</option>`).join('')}
                    </select>
                </td>
                <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="qty" data-min="0" class="form-control form-control-sm chat-tx-qty" data-idx="${i}" value="${tx.quantity || 0}"></td>
                <td>
                    <input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="price" data-min="0" class="form-control form-control-sm chat-tx-price mb-1" data-idx="${i}" value="${tx.price || 0}">
                    <input type="text" class="form-control form-control-sm chat-tx-currency" data-idx="${i}" value="${escapeForAttr(tx.currency || 'EUR')}" maxlength="3" style="width:5ch">
                </td>
                <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" data-min="0" class="form-control form-control-sm chat-tx-fees" data-idx="${i}" value="${parseFloat(tx.fees)||0}"></td>
            </tr>`).join('');

        const card = document.createElement('div');
        card.className = 'align-self-start w-100';
        card.innerHTML = `
            <div class="card">
                <div class="card-header py-1 small d-flex flex-wrap align-items-center gap-2">
                    ${pfmTag(`${transactions.length} found`, 'good', '', 'bi-magic')}<span>Select the transactions to import</span>
                </div>
                <div class="card-body p-2">
                    <div class="table-responsive">
                        <table class="table table-sm mb-2">
                            <thead><tr><th></th><th>Date</th><th>Asset</th><th>Type</th><th>Qty</th><th>Price / Cur</th><th>Fees</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>
                    ${txDateFootnoteHtml(transactions)}
                    <button type="button" class="btn btn-primary btn-sm chat-import-btn">
                        <i class="bi bi-check-lg me-1"></i>Import selected
                    </button>
                </div>
            </div>`;

        card.querySelector('.chat-import-btn').addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            const checkedIdxs = Array.from(card.querySelectorAll('.chat-tx-select:checked'))
                .map(cb => parseInt(cb.dataset.idx));
            if (checkedIdxs.length === 0) { notify('Nothing selected.'); return; }
            const f = (cls, i) => card.querySelector(`.${cls}[data-idx="${i}"]`);
            const normalized = checkedIdxs.map(i => ({
                symbol: f('chat-tx-symbol', i).value,
                name: f('chat-tx-name', i).value || f('chat-tx-symbol', i).value,
                asset_type: 'stock',
                tx_type: f('chat-tx-type', i).value,
                date: mergeTxDateTime(f('chat-tx-date', i).value, transactions[i] && transactions[i].date),
                quantity: parseFloat(f('chat-tx-qty', i).value) || 0,
                price: parseFloat(f('chat-tx-price', i).value) || 0,
                currency: (f('chat-tx-currency', i).value || 'EUR').toUpperCase(),
                fees: parseFloat(f('chat-tx-fees', i).value) || 0,
                notes: transactions[i] ? (transactions[i].raw_text || '') : ''
            }));
            const missingDate = normalized.filter(t => !t.date || !t.date.trim());
            if (missingDate.length > 0) {
                notify(`Please fill in a date for: ${missingDate.map(t => t.symbol || '(row)').join(', ')}`);
                return;
            }
            btn.disabled = true;
            btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Saving…';
            try {
                const result = await window.apiClient.saveImportedTransactions(normalized);
                btn.remove();
                appendMessage('assistant', importResultText(result));
            } catch (err) {
                btn.disabled = false;
                btn.innerHTML = '<i class="bi bi-check-lg me-1"></i>Import selected';
                appendMessage('assistant', 'Save failed: ' + errText(err) + '.');
            }
        });

        messagesEl.appendChild(card);
        scrollBottom();
    }

    function renderSessionsList() {
        if (!sessions.length) {
            sessionsList.innerHTML = '<div class="list-group-item text-muted small py-2">No threads yet.</div>';
            return;
        }
        sessionsList.innerHTML = sessions.map(s => `
            <button type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2 py-2 px-3 ${chatThreadRowClass(s.id === sessionId)}"
                    data-session-id="${esc(s.id)}"${s.id === sessionId ? ' aria-current="true"' : ''} style="font-size:var(--pfm-fs-small);">
                <span class="flex-grow-1 text-truncate" style="min-width:0;">
                    <span class="d-block text-truncate pfm-thread-name">${esc(s.name)}</span>
                    <span class="d-block pfm-thread-date">${Fmt.date(s.last_message_at) || ''}</span>
                </span>
                <span class="badge rounded-pill pfm-chip">${s.message_count || 0}</span>
                <i class="bi bi-pencil chat-rename-session flex-shrink-0" title="Rename thread" style="cursor:pointer;opacity:0.6;font-size:var(--pfm-fs-caption);"></i>
                <i class="bi bi-x chat-delete-session flex-shrink-0" title="Delete thread" style="cursor:pointer;opacity:0.6;"></i>
            </button>`).join('');

        sessionsList.querySelectorAll('[data-session-id]').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                // Rename
                if (e.target.classList.contains('chat-rename-session')) {
                    e.stopPropagation();
                    const id = btn.dataset.sessionId;
                    const currentName = sessions.find(x => x.id === id)?.name || '';
                    const nameWrap = btn.querySelector('.flex-grow-1');
                    const input = document.createElement('input');
                    input.type = 'text';
                    input.className = 'form-control form-control-sm';
                    input.value = currentName;
                    input.style.fontSize = '0.85rem';
                    nameWrap.replaceWith(input);
                    input.focus();
                    input.select();
                    input.addEventListener('click', e => e.stopPropagation());

                    let committed = false;
                    const commit = async () => {
                        if (committed) return;
                        committed = true;
                        const newName = input.value.trim();
                        if (newName && newName !== currentName) {
                            try {
                                await window.apiClient.renameChatSession(id, newName);
                                const s = sessions.find(x => x.id === id);
                                if (s) s.name = newName;
                                if (sessionId === id && threadNameEl) threadNameEl.textContent = newName;
                            } catch (_) { /* revert silently */ }
                        }
                        renderSessionsList();
                    };
                    input.addEventListener('blur', commit);
                    input.addEventListener('keydown', ke => {
                        if (ke.key === 'Enter') { ke.preventDefault(); input.blur(); }
                        if (ke.key === 'Escape') {
                            committed = true;
                            renderSessionsList();
                        }
                    });
                    return;
                }
                // Delete
                if (e.target.classList.contains('chat-delete-session')) {
                    e.stopPropagation();
                    const id = btn.dataset.sessionId;
                    if (!(await confirmDialog({ title: 'Delete chat thread', message: 'Delete this thread and all its messages? This cannot be undone.', danger: true }))) return;
                    await window.apiClient.deleteChatSession(id);
                    sessions = sessions.filter(s => s.id !== id);
                    if (id === sessionId) {
                        if (sessions.length) {
                            await activateSession(sessions[0].id);
                        } else {
                            await createAndActivateSession('New Chat 1');
                        }
                    } else {
                        renderSessionsList();
                    }
                    return;
                }
                hideThreadsPanel();
                await activateSession(btn.dataset.sessionId);
            });
        });
    }

    // On phones the thread list is an offcanvas drawer: close it after a pick.
    function hideThreadsPanel() {
        const panel = document.getElementById('chatThreadsPanel');
        if (panel && panel.classList.contains('show')) {
            window.bootstrap?.Offcanvas?.getInstance(panel)?.hide();
        }
    }

    async function activateSession(id) {
        sessionId = id;
        currentMessages = [];
        if (exportBtn) exportBtn.disabled = true;
        const s = sessions.find(x => x.id === id);
        if (threadNameEl) threadNameEl.textContent = s ? s.name : '';
        destroyCharts();
        messagesEl.innerHTML = EMPTY_HTML;
        renderSessionsList();
        try {
            const { messages } = await window.apiClient.getChatSessionMessages(id);
            if (messages && messages.length) {
                destroyCharts();
                messagesEl.innerHTML = '';
                messages.forEach(m => appendMessage(m.role, m.content, m.ts || null,
                    { model: m.model, tier: m.tier, tools_used: m.tools_used, sources: m.sources, followups: m.followups }));
            }
        } catch (e) {
            if (sessionId === id) messagesEl.innerHTML = `<div class="p-3">${cardErrorHtml("this thread's messages", e, () => activateSession(id))}</div>`;
        }
    }

    async function createAndActivateSession(name) {
        const s = await window.apiClient.createChatSession(name);
        sessions.unshift({ id: s.id, name: s.name, message_count: 0, last_message_at: new Date().toISOString() });
        await activateSession(s.id);
    }

    // The thread's name after a turn: the auto-title on a first exchange.
    function applySessionName(name) {
        const s = sessions.find(x => x.id === sessionId);
        if (!name || !s || s.name === name) return;
        s.name = name;
        if (threadNameEl) threadNameEl.textContent = name;
        renderSessionsList();
    }

    function selectedTier() {
        return modelSelect && modelSelect.style.display !== 'none' && modelSelect.value ? modelSelect.value : null;
    }

    // The web search switch: shown only when the server offers it.
    // The switch says "On" or "Off" in words, not by its knob position alone.
    function showWebSearchState() {
        const st = document.getElementById('chatWebSearchState');
        if (st && webSearchEl) st.textContent = webSearchStateLabel(webSearchEl.checked);
    }

    function webSearchOn() {
        return !!(webSearchWrap && webSearchEl && webSearchWrap.style.display !== 'none' && webSearchEl.checked);
    }

    // One turn: show the question, the typing dots, then the answer with its
    // model and tools (or the error in its own bubble).
    async function sendMessage(text) {
        // What the thread held before this turn, to find its saved answer.
        const before = currentMessages.length;
        const sentIn = sessionId;
        appendMessage('user', text, new Date().toISOString());
        setBusy(true);
        showTyping();
        const turnDone = () => {
            const s = sessions.find(x => x.id === sentIn);
            if (s) {
                s.message_count = (s.message_count || 0) + 2;
                s.last_message_at = new Date().toISOString();
            }
        };
        try {
            const data = await window.apiClient.sendChat(text, sessionId, selectedTier(), webSearchOn());
            hideTyping();
            appendMessage('assistant', data.answer || '(no response)', new Date().toISOString(),
                { model: data.model, tier: data.tier, tools_used: data.tools_used, sources: data.sources, followups: data.followups });
            turnDone();
            applySessionName(data.session_name);
            renderSessionsList();
        } catch (err) {
            // The connection dropped while the server was still working (a
            // long answer on a phone): the turn is saved when it finishes,
            // so keep the typing dots and wait for it.
            let saved = null;
            if (sentIn && chatIsConnectionLoss(err)) {
                saved = await chatAwaitSavedAnswer(
                    () => window.apiClient.getChatSessionMessages(sentIn), before,
                    { stillWanted: () => sessionId === sentIn });
            }
            // The user opened another thread meanwhile: that thread loads the
            // saved turn itself when it is opened again.
            if (sessionId !== sentIn) return;
            hideTyping();
            if (saved) {
                appendMessage('assistant', saved.content || '(no response)', saved.ts || new Date().toISOString(),
                    { model: saved.model, tier: saved.tier, tools_used: saved.tools_used, sources: saved.sources, followups: saved.followups });
                turnDone();
                renderSessionsList();
            } else {
                appendMessage('assistant', errSentence(err), new Date().toISOString(), { error: true });
            }
        } finally {
            setBusy(false);
            inputEl.focus();
        }
    }

    async function doSend() {
        const text = inputEl.value.trim();
        if (!text || sendBtn.disabled) return;
        inputEl.value = '';
        autoGrow();
        await sendMessage(text);
    }

    async function doExtract() {
        const text = inputEl.value.trim();
        if (!text) { notify('Paste a broker statement first.'); return; }
        inputEl.value = '';
        autoGrow();
        appendMessage('user', '[Broker statement — extracting transactions…]', new Date().toISOString());
        setBusy(true);
        showTyping();
        try {
            const data = await window.apiClient.extractTransactions(text);
            hideTyping();
            if (!data.transactions || data.transactions.length === 0) {
                appendMessage('assistant', 'No transactions could be extracted from that text.', new Date().toISOString());
            } else {
                appendTransactionCard(data.transactions);
            }
        } catch (err) {
            hideTyping();
            appendMessage('assistant', 'Could not extract transactions: ' + errText(err) + '.', new Date().toISOString(), { error: true });
        } finally {
            setBusy(false);
        }
    }

    async function doNewChat() {
        const n = sessions.filter(s => s.name.startsWith('New Chat')).length + 1;
        await createAndActivateSession(`New Chat ${n}`);
        inputEl.focus();
    }

    const downloadText = chatDownloadText;

    function doExport(format) {
        if (!currentMessages.length) { notify('Nothing to export yet.'); return; }
        const s = sessions.find(x => x.id === sessionId);
        const name = s ? s.name : 'Chat';
        if (format === 'md') {
            downloadText(chatExportFilename(name, 'md'), chatSessionToMarkdown(name, currentMessages), 'text/markdown;charset=utf-8');
        } else if (format === 'html') {
            downloadText(chatExportFilename(name, 'html'), chatSessionToHtml(name, currentMessages, chatCollectChartImages(messagesEl)), 'text/html;charset=utf-8');
        } else if (format === 'report') {
            writeReport(s, name);
        } else if (format === 'print') {
            const w = window.open('', '_blank');
            if (!w) { notify('Allow pop-ups to print this thread.', 'warning'); return; }
            w.document.open();
            w.document.write(chatSessionToHtml(name, currentMessages, chatCollectChartImages(messagesEl)));
            w.document.close();
            w.focus();
            setTimeout(() => w.print(), 300);
        }
    }

    // Save one answer (its Markdown, charts included) as a report.
    async function saveAnswerAsReport(btn) {
        const copy = btn.closest('.chat-meta') && btn.closest('.chat-meta').querySelector('.chat-copy');
        const md = copy ? (copy.dataset.text || '') : '';
        if (!md.trim()) return;
        const title = await noteDialog({
            title: 'Save as report',
            message: 'Title of the report',
            value: chatReportDefaultTitle(md),
            confirmLabel: 'Save',
        });
        if (title === null) return;
        try {
            await window.apiClient.createReport({
                title: (title || chatReportDefaultTitle(md)).replace(/\s+/g, ' '),
                content_md: md,
                source_session_id: sessionId,
            });
            notify('Saved to Reports.', 'success');
        } catch (err) {
            notify('Could not save the report: ' + errText(err), 'danger');
        }
    }

    // Ask the server to write a structured report from the whole thread (the
    // model call can take a minute), then open it on the Reports page.
    let writingReport = false;
    async function writeReport(session, name) {
        if (writingReport || !sessionId) return;
        writingReport = true;
        const label = exportBtn ? exportBtn.innerHTML : '';
        if (exportBtn) {
            exportBtn.disabled = true;
            exportBtn.innerHTML = '<span class="spinner-border spinner-border-sm"></span><span class="d-none d-sm-inline ms-1">Writing…</span>';
        }
        notify('Writing the report from this thread. This can take up to a minute.', 'info');
        try {
            const report = await window.apiClient.writeReportFromSession(sessionId, (name && !/^New Chat/.test(name)) ? { title: name } : {});
            notify('Report saved.', 'success');
            if (report && report.id != null && window.navigationManager) {
                window._reportsOpenId = report.id;
                window.navigationManager.showPage('reports');
            }
        } catch (err) {
            notify('Could not write the report: ' + errText(err), 'danger');
        } finally {
            writingReport = false;
            if (exportBtn) {
                exportBtn.innerHTML = label;
                exportBtn.disabled = !currentMessages.length;
            }
        }
    }

    // Model picker: tiers from the server, the choice kept per browser.
    async function loadModels() {
        if (!modelSelect) return;
        try {
            const data = await window.apiClient.getChatModels();
            if (webSearchWrap) {
                webSearchWrap.style.display = data.web_search_available === true ? '' : 'none';
                let on = false;
                try { on = localStorage.getItem(CHAT_WEB_KEY) === '1'; } catch (e) { /* no storage */ }
                if (webSearchEl) webSearchEl.checked = on;
                showWebSearchState();
            }
            const tiers = data.tiers || [];
            if (!tiers.length) return;
            let saved = null;
            try { saved = localStorage.getItem(CHAT_TIER_KEY); } catch (e) { /* no storage */ }
            const current = tiers.some(t => t.tier === saved) ? saved : data.default_tier;
            modelSelect.innerHTML = tiers.map(t =>
                `<option value="${esc(t.tier)}" title="${esc(t.model)}" ${t.tier === current ? 'selected' : ''}>${esc(chatTierLabel(t.tier, t.model) || t.tier)}</option>`).join('');
            modelSelect.title = 'Answer depth for the next answer\n' + tiers.map(t => `${chatTierLabel(t.tier, t.model) || t.tier}: ${t.description} (${t.model})`).join('\n');
            modelSelect.style.display = '';
        } catch (e) {
            // No provider configured, or an old server: send without a tier.
            modelSelect.style.display = 'none';
        }
    }

    sendBtn.addEventListener('click', doSend);
    extractBtn.addEventListener('click', doExtract);
    inputEl.addEventListener('keydown', e => {
        const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        if (chatIsSendKey(e, coarse)) { e.preventDefault(); doSend(); }
    });
    inputEl.addEventListener('input', autoGrow);
    if (newBtn) newBtn.addEventListener('click', () => { hideThreadsPanel(); doNewChat(); });
    if (newBtnMob) newBtnMob.addEventListener('click', doNewChat);
    if (webSearchEl) webSearchEl.addEventListener('change', () => {
        showWebSearchState();
        try { localStorage.setItem(CHAT_WEB_KEY, webSearchEl.checked ? '1' : '0'); } catch (e) { /* no storage */ }
    });
    if (modelSelect) modelSelect.addEventListener('change', () => {
        try { localStorage.setItem(CHAT_TIER_KEY, modelSelect.value); } catch (e) { /* no storage */ }
    });
    if (exportMenu) exportMenu.addEventListener('click', (e) => {
        const item = e.target.closest('[data-export]');
        if (!item) return;
        e.preventDefault();
        doExport(item.dataset.export);
    });

    // A thread opened from another page (Research, Portfolio Health) starts
    // with that page's message as the first turn.
    async function openPendingContext(pending) {
        await createAndActivateSession(pending.threadName);
        await sendMessage(pending.openingMessage);
    }

    // Initialise: load sessions and models, handle pending context. When the
    // thread list does not load, the panel says so with Try again; it never
    // starts a new thread on top of threads it could not see.
    async function initChat() {
        loadModels();
        try {
            sessions = await window.apiClient.listChatSessions();
        } catch (e) {
            sessions = [];
            sessionsList.innerHTML = '<div class="list-group-item text-muted small py-2">Threads did not load.</div>';
            messagesEl.innerHTML = `<div class="p-3">${cardErrorHtml('your chat threads', e, initChat)}</div>`;
            return;
        }

        const pending = window._chatPendingContext;
        window._chatPendingContext = null;

        // Runs at page load, before an API key may exist: a failure here
        // shows in the chat panel instead of an uncaught rejection.
        try {
            if (pending) {
                await openPendingContext(pending);
            } else if (sessions.length) {
                await activateSession(sessions[0].id);
            } else {
                await createAndActivateSession('New Chat 1');
            }
        } catch (e) {
            sessionsList.innerHTML = `<div class="list-group-item small py-2">${cardErrorHtml('a chat thread', e, initChat)}</div>`;
        }
    }
    initChat();

    window.chatPageHandlePendingContext = async function() {
        const pending = window._chatPendingContext;
        if (!pending) return;
        window._chatPendingContext = null;
        await openPendingContext(pending);
    };
}

// ── Reports page: answers and write-ups saved from the chat ───────────────
const _reportsState = { items: [], currentId: null, charts: [] };

function _reportsDestroyCharts() {
    _reportsState.charts.forEach(c => { try { c.destroy(); } catch (e) { /* gone */ } });
    _reportsState.charts = [];
}

function _reportsShowEmpty(text) {
    const empty = document.getElementById('reportEmpty');
    const viewer = document.getElementById('reportViewer');
    const label = document.getElementById('reportEmptyText');
    if (viewer) viewer.style.display = 'none';
    if (empty) empty.style.display = '';
    if (label) label.textContent = text || 'No reports yet.';
}

function _renderReportsList() {
    const list = document.getElementById('reportsList');
    if (!list) return;
    if (!_reportsState.items.length) {
        list.innerHTML = '<div class="list-group-item text-muted small py-2">No reports yet.</div>';
        return;
    }
    list.innerHTML = _reportsState.items.map(r => `
        <button type="button" class="list-group-item list-group-item-action py-2 ${r.id === _reportsState.currentId ? 'active' : ''}" data-report-id="${esc(r.id)}">
            <span class="d-block text-truncate">${esc(r.title || 'Untitled')}</span>
            <span class="d-block small opacity-75">${esc(Fmt.date(r.updated_at || r.created_at) || '')}</span>
        </button>`).join('');
}

function _reportsShow(report) {
    _reportsDestroyCharts();
    _reportsState.currentId = report.id;
    _reportsState.current = report;
    const empty = document.getElementById('reportEmpty');
    const viewer = document.getElementById('reportViewer');
    if (empty) empty.style.display = 'none';
    if (viewer) viewer.style.display = '';
    document.getElementById('reportTitle').textContent = report.title || 'Untitled';
    document.getElementById('reportMeta').textContent = `Saved ${Fmt.date(report.created_at) || ''}`;
    const body = document.getElementById('reportBody');
    body.innerHTML = chatRenderMarkdown(report.content_md || '');
    chatHydrateCharts(body, { register: c => _reportsState.charts.push(c) });
    chatEnhanceTables(body);
    _renderReportsList();
}

async function _reportsOpen(id) {
    try {
        _reportsShow(await window.apiClient.getReport(id));
    } catch (err) {
        notify('Could not open the report: ' + errText(err), 'danger');
    }
}

async function loadReportsPage() {
    const list = document.getElementById('reportsList');
    if (!list) return;
    try {
        const data = await window.apiClient.listReports();
        _reportsState.items = Array.isArray(data && data.items) ? data.items : [];
        _reportsState.error = '';
    } catch (err) {
        // An older server has no /reports (404): the same empty state.
        _reportsState.items = [];
        _reportsState.error = err && err.status === 404 ? '' : (err && err.message) || 'Could not load reports.';
    }
    // A report just written from the chat opens first; else keep the current
    // one when it is still listed; else the newest.
    const fromChat = window._reportsOpenId;
    window._reportsOpenId = null;
    const listed = id => _reportsState.items.some(r => String(r.id) === String(id));
    let openId = null;
    if (fromChat != null) openId = fromChat;
    else if (_reportsState.currentId != null && listed(_reportsState.currentId)) openId = _reportsState.currentId;
    else if (_reportsState.items.length) openId = _reportsState.items[0].id;
    _reportsState.currentId = openId;
    _renderReportsList();
    if (openId != null) {
        await _reportsOpen(openId);
    } else {
        _reportsDestroyCharts();
        _reportsState.current = null;
        _reportsShowEmpty(_reportsState.error ? `Could not load reports: ${_reportsState.error}` : 'No reports yet.');
    }
}
window.loadReportsPage = loadReportsPage;

function setupReportsPage() {
    const page = document.getElementById('reportsPage');
    if (!page) return;
    const byId = id => document.getElementById(id);
    byId('refreshReports').addEventListener('click', loadReportsPage);
    byId('reportsList').addEventListener('click', (e) => {
        const item = e.target.closest('[data-report-id]');
        if (item) _reportsOpen(item.dataset.reportId);
    });
    const current = () => _reportsState.current;
    byId('reportRename').addEventListener('click', async () => {
        const r = current();
        if (!r) return;
        const title = await noteDialog({ title: 'Rename report', message: 'Title of the report', value: r.title || '', confirmLabel: 'Rename' });
        if (!title) return;
        try {
            await window.apiClient.updateReport(r.id, { title: title.replace(/\s+/g, ' ') });
            await loadReportsPage();
        } catch (err) {
            notify('Could not rename the report: ' + errText(err), 'danger');
        }
    });
    byId('reportDelete').addEventListener('click', async () => {
        const r = current();
        if (!r) return;
        if (!(await confirmDialog({ title: 'Delete report', message: `Delete "${r.title || 'Untitled'}"? This cannot be undone.`, confirmLabel: 'Delete', danger: true }))) return;
        try {
            await window.apiClient.deleteReport(r.id);
            _reportsState.currentId = null;
            _reportsState.current = null;
            await loadReportsPage();
        } catch (err) {
            notify('Could not delete the report: ' + errText(err), 'danger');
        }
    });
    byId('reportMd').addEventListener('click', () => {
        const r = current();
        if (r) chatDownloadText(chatExportFilename(r.title, 'md'), String(r.content_md || ''), 'text/markdown;charset=utf-8');
    });
    const pageHtml = () => {
        const r = current();
        return r ? chatExportPage(r.title, chatMarkdownToExportHtml(String(r.content_md || ''), chatCollectChartImages(byId('reportBody')))) : '';
    };
    byId('reportHtml').addEventListener('click', () => {
        const r = current();
        if (r) chatDownloadText(chatExportFilename(r.title, 'html'), pageHtml(), 'text/html;charset=utf-8');
    });
    byId('reportPrint').addEventListener('click', () => {
        if (!current()) return;
        const w = window.open('', '_blank');
        if (!w) { notify('Allow pop-ups to print this report.', 'warning'); return; }
        w.document.open();
        w.document.write(pageHtml());
        w.document.close();
        w.focus();
        setTimeout(() => w.print(), 300);
    });
}

// ---------------------------------------------------------------------------
