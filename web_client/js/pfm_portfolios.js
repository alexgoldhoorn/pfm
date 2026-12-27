// pfm_portfolios.js — transaction edit/delete, portfolios, import/export, Sheets sync.
// Classic script sharing one global scope; load order is defined in index.html.

// Transaction edit / delete
// ---------------------------------------------------------------------------

function setupEditTransactionModal() {
    const form = document.getElementById('editTransactionForm');
    if (!form) return;
    const $ = id => document.getElementById(id);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = parseInt($('editTxId').value);
        const portfolioRaw = $('editTxPortfolio').value;
        const currency = $('editTxCurrency').value.trim().toUpperCase();
        const type = $('editTxType').value;
        const issues = transactionFormIssues({
            type, date: $('editTxDate').value,
            quantity: pfmNumText($('editTxQty')), price: pfmNumText($('editTxPrice')),
            fees: pfmNumText($('editTxFees')), tax: pfmNumText($('editTxTax')),
        }, { edit: true });
        if (currency && !/^[A-Z]{3}$/.test(currency)) issues.currency = 'Enter a three-letter currency code, for example EUR.';
        if (!_pfmShowIssues(issues, {
            date: 'editTxDate', type: 'editTxType', quantity: 'editTxQty', price: 'editTxPrice',
            fees: 'editTxFees', tax: 'editTxTax', currency: 'editTxCurrency',
        }, form)) return;
        const data = {
            transaction_date: $('editTxDate').value,
            transaction_type: type,
            quantity: parseFloat($('editTxQty').value),
            price: type === 'split' ? 0 : parseFloat($('editTxPrice').value),
            fees: parseFloat($('editTxFees').value) || 0,
            tax: parseFloat($('editTxTax').value) || 0,
            description: $('editTxNotes').value || null,
        };
        if (currency) data.currency = currency;
        if (portfolioRaw) data.portfolio_id = parseInt(portfolioRaw);
        try {
            await window.apiClient.updateTransaction(id, data);
            pfmMarkClean(form);
            await pfmHideModal($('editTransactionModal'));
            await _txSavedRow(`tr[data-tx-id="${id}"]`, 'Saved the transaction.');
        } catch (err) {
            pfmShowSaveError(form, err, TX_EDIT_FIELD_INPUTS, 'the transaction');
        }
    });
}

window.openEditTransaction = async function(id) {
    const tx = await window.apiClient.getTransaction(id);
    document.getElementById('editTxId').value       = tx.id;
    document.getElementById('editTxDate').value     = (tx.transaction_date || '').split('T')[0];
    document.getElementById('editTxType').value     = tx.transaction_type || 'buy';
    document.getElementById('editTxQty').value      = tx.quantity;
    document.getElementById('editTxPrice').value    = tx.price;
    document.getElementById('editTxFees').value     = tx.fees || 0;
    document.getElementById('editTxTax').value      = tx.tax || 0;
    document.getElementById('editTxCurrency').value = tx.currency || '';
    document.getElementById('editTxNotes').value    = tx.description || '';

    // Populate portfolio dropdown (investment transactions only belong to
    // brokerage accounts — bank accounts never populate `transactions`)
    const sel = document.getElementById('editTxPortfolio');
    sel.innerHTML = '<option value="">— none —</option>';
    const portfolios = await window.apiClient.getPortfolios();
    portfolios.filter(p => p.account_type !== 'bank').forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        if (p.id === tx.portfolio_id) opt.selected = true;
        sel.appendChild(opt);
    });

    const form = document.getElementById('editTransactionForm');
    pfmClearFieldErrors(form);
    pfmMarkClean(form);
    bootstrap.Modal.getOrCreateInstance(document.getElementById('editTransactionModal')).show();
};

// Single-row deletes: the row goes at once with an Undo toast, the DELETE
// follows when the toast runs out (deferredDeleteRow, pfm_core.js).
// The label names the row (type, asset, date, amount), so two pending
// deletes of the same asset get different Undo buttons.
window.confirmDeleteTransaction = function(id, symbol, btn) {
    const pm = window.pageManager;
    const r = ((pm && pm._txAllRows) || []).find(x => !x.isBooking && String(x.id) === String(id));
    const thing = r
        ? `${txTypeLabel(r.transaction_type).toLowerCase()} ${r.symbol || symbol || ''}`.trim()
        : (symbol ? `${symbol} transaction` : 'transaction');
    deferredDeleteRow(btn, {
        label: r ? undoLabel(thing, [Fmt.date(r.transaction_date), fmtPrice(r.total_amount, r.currency)]) : thing,
        kind: 'transaction',
        key: id,
        commit: () => window.apiClient.deleteTransaction(id),
        onCommitted: () => window.pageManager.loadTransactionsPage(),
        // Undo after a filter change: re-render from the rows already loaded.
        rerender: () => window.pageManager._renderFilteredTx(),
    });
};

window.confirmDeleteBooking = function(id, btn) {
    const pm = window.pageManager;
    const r = ((pm && pm._txAllRows) || []).find(x => x.isBooking && String(x.id) === String(id));
    deferredDeleteRow(btn, {
        label: r
            ? undoLabel(`cash ${String(r.transaction_type).toLowerCase() === 'deposit' ? 'deposit' : 'withdrawal'}`, [Fmt.date(r.transaction_date), fmtPrice(Math.abs(parseFloat(r.total_amount || 0)), r.currency)])
            : 'cash booking',
        kind: 'booking',
        key: id,
        commit: () => window.apiClient.deleteBooking(id),
        onCommitted: () => window.pageManager.loadTransactionsPage(),
        rerender: () => window.pageManager._renderFilteredTx(),
    });
};

// ---------------------------------------------------------------------------
// Portfolios page
// ---------------------------------------------------------------------------

const KNOWN_BROKERS_HINTS = {
    'myinvestor':            { website: 'https://myinvestor.es',                  description: 'Spanish online bank and low-cost broker.' },
    'indexa capital':        { website: 'https://indexacapital.com',              description: 'Spanish automated index-fund manager (robo-advisor).' },
    'degiro':                { website: 'https://www.degiro.com',                 description: 'European low-cost online broker.' },
    'trade republic':        { website: 'https://traderepublic.com',              description: 'European mobile-first broker and savings app.' },
    'coinbase':              { website: 'https://www.coinbase.com',               description: 'Cryptocurrency exchange and brokerage.' },
    'binance':               { website: 'https://www.binance.com',                description: 'Cryptocurrency exchange.' },
    'mintos':                { website: 'https://www.mintos.com',                 description: 'Peer-to-peer lending marketplace.' },
    'bondora':               { website: 'https://www.bondora.com',                description: 'Peer-to-peer lending platform.' },
    'interactive brokers':   { website: 'https://www.interactivebrokers.com',     description: 'Global online broker with broad market access.' },
    'ibkr':                  { website: 'https://www.interactivebrokers.com',     description: 'Global online broker with broad market access.' },
    'etoro':                 { website: 'https://www.etoro.com',                  description: 'Multi-asset social-investing broker.' },
    'revolut':               { website: 'https://www.revolut.com',                description: 'Fintech app with investing and trading features.' },
    'xtb':                   { website: 'https://www.xtb.com',                    description: 'European online broker (stocks, ETFs, CFDs).' },
};

// Reflects the selected/edited account type (brokerage vs bank) onto the
// Add/Edit Broker modal's title and "Broker website" field — bank accounts
// have no "known broker" auto-fill concept, so the website field is hidden
// and the copy switches from "Broker" to the more generic "Account".
function _updatePortfolioModalForType(accountType) {
    const isBank   = accountType === 'bank';
    const isEdit   = !!document.getElementById('portfolioEditId').value;
    const titleEl  = document.getElementById('portfolioModalTitle');
    const siteGroup = document.getElementById('portfolioWebsiteGroup');
    if (titleEl) {
        titleEl.textContent = isBank
            ? (isEdit ? 'Edit account' : 'Add account')
            : (isEdit ? 'Edit broker' : 'Add broker');
    }
    if (siteGroup) siteGroup.style.display = isBank ? 'none' : '';
    // A bank account has no holdings, so nothing to leave out of returns.
    const exclGroup = document.getElementById('portfolioExcludePerfGroup');
    if (exclGroup) exclGroup.style.display = isBank ? 'none' : '';
    // Bank accounts have no website concept — clear any typed value so a
    // stale website never rides along in the payload once the field is
    // hidden (not just visually hidden with leftover data).
    if (isBank) {
        const websiteEl = document.getElementById('portfolioWebsite');
        if (websiteEl) websiteEl.value = '';
    }
}

function setupPortfoliosPage() {
    const addBtn = document.getElementById('addPortfolioBtn');
    const form   = document.getElementById('portfolioForm');
    const modal  = document.getElementById('portfolioModal');
    if (!addBtn || !form || !modal) return;

    // Always use getOrCreateInstance so all code shares the same Bootstrap
    // modal object — creating a second instance via `new bootstrap.Modal()`
    // overwrites Bootstrap's registry, causing the dismiss buttons to call
    // hide() on the wrong (non-shown) instance and do nothing.
    const bsModal = bootstrap.Modal.getOrCreateInstance(modal);

    const nameInput = document.getElementById('portfolioName');
    nameInput && nameInput.addEventListener('input', () => {
        const hint = KNOWN_BROKERS_HINTS[nameInput.value.trim().toLowerCase()];
        if (!hint) return;
        const desc = document.getElementById('portfolioDescription');
        const site = document.getElementById('portfolioWebsite');
        if (desc && !desc.value) desc.value = hint.description;
        if (site && !site.value) site.value = hint.website;
    });

    const typeSelEl = document.getElementById('portfolioAccountType');
    typeSelEl && typeSelEl.addEventListener('change', () => {
        _updatePortfolioModalForType(typeSelEl.value);
    });

    addBtn.addEventListener('click', () => {
        document.getElementById('portfolioEditId').value = '';
        document.getElementById('portfolioName').value = '';
        document.getElementById('portfolioCurrency').value = 'EUR';
        document.getElementById('portfolioDescription').value = '';
        document.getElementById('portfolioWebsite').value = '';
        const managedEl = document.getElementById('portfolioManaged');
        if (managedEl) managedEl.checked = false;
        const exclPerfEl = document.getElementById('portfolioExcludePerf');
        if (exclPerfEl) exclPerfEl.checked = false;
        const countryEl = document.getElementById('portfolioCustodyCountry');
        if (countryEl) { countryEl.value = ''; countryEl.placeholder = 'e.g. ES'; }
        const typeSel = document.getElementById('portfolioAccountType');
        if (typeSel) { typeSel.value = 'brokerage'; typeSel.disabled = false; }
        const typeHint = document.getElementById('portfolioAccountTypeHint');
        if (typeHint) typeHint.textContent = '';
        _updatePortfolioModalForType('brokerage');
        bsModal.show();
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id   = document.getElementById('portfolioEditId').value;
        const data = {
            name: document.getElementById('portfolioName').value.trim(),
            base_currency: document.getElementById('portfolioCurrency').value.trim() || 'EUR',
            description: document.getElementById('portfolioDescription').value.trim() || null,
            website: document.getElementById('portfolioWebsite').value.trim() || null,
            is_managed: !!(document.getElementById('portfolioManaged') && document.getElementById('portfolioManaged').checked),
            exclude_from_performance: !!(document.getElementById('portfolioExcludePerf') && document.getElementById('portfolioExcludePerf').checked),
            // An empty field clears the country (the API takes an explicit null).
            custody_country: ((document.getElementById('portfolioCustodyCountry') || {}).value || '').trim().toUpperCase() || null,
        };
        if (!id) {
            const typeSel = document.getElementById('portfolioAccountType');
            data.account_type = typeSel ? typeSel.value : 'brokerage';
            // Defense in depth: bank accounts never carry a website, even if
            // the clear-on-toggle in _updatePortfolioModalForType was somehow
            // bypassed and the input still has a stale value.
            if (data.account_type === 'bank') data.website = null;
        }
        try {
            if (id) {
                await window.apiClient.updatePortfolio(parseInt(id), data);
            } else {
                await window.apiClient.createPortfolio(data);
            }
            bsModal.hide();
            window.pageManager.loadPortfoliosPage();
            // Invalidate portfolio dropdown cache on transactions page
            const filter = document.getElementById('txPortfolioFilter');
            if (filter) { filter.innerHTML = '<option value="">All Portfolios</option>'; }
        } catch (err) {
            notify('Error saving portfolio: ' + err.message);
        }
    });
}

window.setAssetPrice = async function(id, symbol, currency) {
    const val = await noteDialog({
        title: 'Set manual price',
        message: `Set a manual price for ${symbol}${currency ? ' (' + currency + ')' : ''}. The daily price update will stop overwriting it.`,
        confirmLabel: 'Set price',
        placeholder: 'e.g. 12.50',
    });
    if (val === null || val === '') return;
    // Accept a decimal comma ("12,50") as well as a dot.
    const price = parseFloat(val.replace(',', '.'));
    if (!(price > 0)) { notify('Please enter a positive number.'); return; }
    try {
        await window.apiClient.setAssetPrice(id, price);
        window.pageManager.loadAssetsPage();
    } catch (e) {
        notify('Error setting price: ' + errText(e));
    }
};

window.editPortfolio = function(id, name, currency, description, website, accountType, isManaged, excludePerf, custodyCountry, suggestedCountry) {
    document.getElementById('portfolioEditId').value           = id;
    document.getElementById('portfolioName').value             = name;
    document.getElementById('portfolioCurrency').value         = currency;
    document.getElementById('portfolioDescription').value      = description === 'null' ? '' : (description || '');
    document.getElementById('portfolioWebsite').value          = website === 'null' ? '' : (website || '');
    const managedEl = document.getElementById('portfolioManaged');
    if (managedEl) managedEl.checked = !!Number(isManaged);
    const exclPerfEl = document.getElementById('portfolioExcludePerf');
    if (exclPerfEl) exclPerfEl.checked = !!Number(excludePerf);
    const countryEl = document.getElementById('portfolioCustodyCountry');
    if (countryEl) {
        countryEl.value = custodyCountry || '';
        // A known broker's usual country is only a hint: the user confirms it.
        countryEl.placeholder = suggestedCountry ? `probably ${suggestedCountry}` : 'e.g. ES';
    }
    const resolvedType = (accountType === 'null' || !accountType) ? 'brokerage' : accountType;
    const typeSel = document.getElementById('portfolioAccountType');
    if (typeSel) { typeSel.value = resolvedType; typeSel.disabled = true; }
    const typeHint = document.getElementById('portfolioAccountTypeHint');
    if (typeHint) typeHint.textContent = "Account type can't be changed after creation.";
    _updatePortfolioModalForType(resolvedType);
    bootstrap.Modal.getOrCreateInstance(document.getElementById('portfolioModal')).show();
};

window.deletePortfolio = async function(id, name) {
    if (!(await confirmDialog({ title: 'Delete portfolio', message: `Delete portfolio "${name}"?\n\nIts transactions are kept but no longer linked to any portfolio.`, danger: true }))) return;
    try {
        await window.apiClient.deletePortfolio(id);
        window.pageManager.loadPortfoliosPage();
        const filter = document.getElementById('txPortfolioFilter');
        if (filter) { filter.innerHTML = '<option value="">All Portfolios</option>'; }
    } catch (err) {
        notify('Error deleting portfolio: ' + errText(err));
    }
};

window.clearPortfolioTransactions = async function(id, name) {
    const modal = document.getElementById('clearTransactionsModal');
    const bsModal = bootstrap.Modal.getOrCreateInstance(modal);
    const nameEl = document.getElementById('clearPortfolioName');
    const checkbox = document.getElementById('clearConfirmCheck');
    const bookingsCheck = document.getElementById('clearIncludeBookings');
    const confirmBtn = document.getElementById('clearTransactionsConfirmBtn');
    const backupBtn = document.getElementById('clearModalBackupBtn');

    // Reset state
    nameEl.textContent = name;
    checkbox.checked = false;
    if (bookingsCheck) bookingsCheck.checked = true;
    confirmBtn.disabled = true;

    checkbox.onchange = () => { confirmBtn.disabled = !checkbox.checked; };

    backupBtn.onclick = async () => {
        try {
            await window.apiClient.downloadBlob(
                window.apiClient.baseURL + '/api/v1/export/backup',
                'pfm-backup.db'
            );
        } catch (err) { notify('Backup error: ' + errText(err)); }
    };

    confirmBtn.onclick = async () => {
        confirmBtn.disabled = true;
        const includeBookings = bookingsCheck ? bookingsCheck.checked : false;
        try {
            const url = window.apiClient.baseURL + `/api/v1/portfolios/${id}/transactions` +
                (includeBookings ? '?include_bookings=true' : '');
            const resp = await fetch(url, { method: 'DELETE', headers: { 'X-API-Key': window.apiClient.apiKey } });
            const data = await resp.json();
            if (!resp.ok) throw pfmHttpError(resp, data.detail || resp.statusText);
            bsModal.hide();
            checkbox.checked = false;
            const bkMsg = data.deleted_bookings ? ` + ${data.deleted_bookings} ${pluralWord(data.deleted_bookings, 'booking')}` : '';
            window.showToast(`Deleted ${data.deleted} transaction${data.deleted !== 1 ? 's' : ''}${bkMsg} from ${name}.`, 'success');
            window.pageManager.loadPortfoliosPage();
        } catch (err) {
            notify('Error clearing transactions: ' + errText(err));
            confirmBtn.disabled = false;
        }
    };

    bsModal.show();
};

// ---------------------------------------------------------------------------
// Import / Export page (inline, no modals)
// ---------------------------------------------------------------------------

function setupImportExportPage() {
    // --- File import section ---
    const fileBroker      = document.getElementById('ioFileBroker');
    const ioFilePortfolio = document.getElementById('ioFilePortfolio');
    const fileInput       = document.getElementById('ioFileInput');
    const fileInputWrap   = document.getElementById('ioFileInputWrap');
    const filePasteWrap   = document.getElementById('ioFilePasteWrap');
    const filePasteArea   = document.getElementById('ioFilePasteArea');
    const fileHint        = document.getElementById('ioFileHint');
    const fileStep1       = document.getElementById('ioFileStep1');
    const fileStep2       = document.getElementById('ioFileStep2');
    const fileParseBtn    = document.getElementById('ioFileParseBtn');
    const fileSaveBtn     = document.getElementById('ioFileSaveBtn');
    const fileBackBtn     = document.getElementById('ioFileBackBtn');
    const filePreview     = document.getElementById('ioFilePreview');
    if (!fileBroker) return;

    let parsedFile = [];
    let parsedFileBookings = [];
    let parsedFileDeposits = [];
    let _filePortfolios = [];

    // Populate portfolio dropdown and keep a local copy for broker auto-matching.
    // Imported broker CSVs carry investment transactions — exclude bank
    // accounts so they can never become an import target (transactions never
    // belong to a bank-type portfolio).
    (async () => {
        if (ioFilePortfolio && ioFilePortfolio.options.length <= 1) {
            try {
                _filePortfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                _filePortfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    ioFilePortfolio.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        }
    })();

    // Map broker dropdown value → canonical portfolio name fragment for auto-selection.
    const BROKER_TO_PORTFOLIO = {
        indexacapital:    'indexa',
        myinvestor:       'myinvestor',
        myinvestor_paste: 'myinvestor',
        mintos:           'mintos',
        coinbase:         'coinbase',
    };

    fileBroker.addEventListener('change', () => {
        const isPaste = fileBroker.value === 'myinvestor_paste';
        if (fileInputWrap) fileInputWrap.style.display = isPaste ? 'none' : '';
        if (filePasteWrap) filePasteWrap.style.display = isPaste ? '' : 'none';
        const h = BROKER_HINTS[fileBroker.value];
        // BROKER_HINTS is a static literal — safe for innerHTML. Never interpolate user/server data here.
        if (h) { fileHint.innerHTML = h; fileHint.style.display = ''; }
        else fileHint.style.display = 'none';
        // Auto-select portfolio matching the chosen broker (user can override).
        if (ioFilePortfolio && _filePortfolios.length) {
            const fragment = BROKER_TO_PORTFOLIO[fileBroker.value];
            if (fragment) {
                const match = _filePortfolios.find(p => p.name.toLowerCase().includes(fragment));
                ioFilePortfolio.value = match ? match.id : '';
            } else {
                ioFilePortfolio.value = '';
            }
        }
    });

    function fileShowStep1() {
        fileStep1.style.display = ''; fileStep2.style.display = 'none';
        fileParseBtn.style.display = ''; fileSaveBtn.style.display = 'none';
        fileBackBtn.style.display = 'none';
        parsedFile = [];
        parsedFileBookings = [];
        parsedFileDeposits = [];
        if (filePasteArea) filePasteArea.value = '';
    }

    fileBackBtn.addEventListener('click', fileShowStep1);

    fileParseBtn.addEventListener('click', async () => {
        const broker   = fileBroker.value;
        const isPaste  = broker === 'myinvestor_paste';
        const file     = isPaste ? null : fileInput.files[0];
        const pasteText = isPaste && filePasteArea ? filePasteArea.value.trim() : '';
        if (!broker)              { notify('Please select a broker.'); return; }
        if (!isPaste && !file)    { notify('Please select a file.'); return; }
        if (isPaste && !pasteText){ notify('Please paste statement text first.'); return; }
        const uploadFile = isPaste
            ? new File([pasteText], 'myinvestor_paste.txt', { type: 'text/plain' })
            : file;
        fileParseBtn.disabled = true;
        fileParseBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Parsing…';
        try {
            const data = await window.apiClient.uploadBrokerFile(broker, uploadFile);
            parsedFile = data.transactions || [];
            parsedFileBookings = data.bookings || [];
            parsedFileDeposits = data.deposits || [];
            fileStep1.style.display = 'none'; fileStep2.style.display = '';
            fileParseBtn.style.display = 'none'; fileBackBtn.style.display = '';
            fileSaveBtn.style.display = (parsedFile.length > 0 || parsedFileBookings.length > 0 || parsedFileDeposits.length > 0) ? '' : 'none';
            let html = _buildPreviewTable(parsedFile, parsedFileBookings, parsedFileDeposits);
            if (data.skipped_count > 0) html += `<p class="text-muted small mt-2">${data.skipped_count} ${pluralWord(data.skipped_count, 'row')} skipped.</p>`;
            filePreview.innerHTML = html;
            _wireImportSymbolSearch(filePreview);
        } catch (err) {
            notify('Error parsing file: ' + errText(err));
        } finally {
            fileParseBtn.disabled = false;
            fileParseBtn.innerHTML = '<i class="bi bi-search me-1"></i>Parse file';
        }
    });

    fileSaveBtn.addEventListener('click', async () => {
        const selected = Array.from(document.querySelectorAll('#ioFilePreview .file-tx-select:checked'))
            .map(cb => {
                const tx = Object.assign({}, parsedFile[parseInt(cb.dataset.idx)]);
                const inp = cb.closest('tr')?.querySelector('.symbol-edit');
                if (inp && inp.value.trim()) tx.symbol = inp.value.trim().toUpperCase();
                return tx;
            });
        const selectedDeps = Array.from(document.querySelectorAll('#ioFilePreview .file-dep-select:checked'))
            .map(cb => parsedFileDeposits[parseInt(cb.dataset.idx)]);
        const selectedBookings = _selectedBookings(document, '#ioFilePreview .file-bk-select', parsedFileBookings);
        if (selected.length === 0 && selectedBookings.length === 0 && selectedDeps.length === 0) {
            notify(importNothingSelectedText(parsedFile, parsedFileBookings, parsedFileDeposits), 'info');
            return;
        }
        const missingDate = selected.filter(t => !t.date || !String(t.date).trim());
        if (missingDate.length > 0) {
            notify(`Please fill in a date for: ${missingDate.map(t => t.symbol || '(row)').join(', ')}`);
            return;
        }
        fileSaveBtn.disabled = true;
        fileSaveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Saving…';
        try {
            const filePortfolioId = ioFilePortfolio && ioFilePortfolio.value ? parseInt(ioFilePortfolio.value) : null;
            const claimed = importClaimedIds(parsedFile, _checkedIdxs(document, '#ioFilePreview .file-tx-select'),
                parsedFileBookings, _checkedIdxs(document, '#ioFilePreview .file-bk-select'));
            const result = await window.apiClient.saveImportedTransactions(selected, selectedBookings, filePortfolioId, _dupAction(), selectedDeps, claimed);
            showImportResult(result, { actions: [_VIEW_TX_ACTION] });
            fileShowStep1();
        } catch (err) {
            notify('Error saving: ' + errText(err));
        } finally {
            fileSaveBtn.disabled = false;
            fileSaveBtn.innerHTML = '<i class="bi bi-check-lg me-1"></i>Save selected';
        }
    });

    // --- Text / LLM import section ---
    const textarea       = document.getElementById('ioTextarea');
    const textStep1      = document.getElementById('ioTextStep1');
    const textStep2      = document.getElementById('ioTextStep2');
    const extractBtn     = document.getElementById('ioTextExtractBtn');
    const textSaveBtn    = document.getElementById('ioTextSaveBtn');
    const ioTextPortfolio = document.getElementById('ioTextPortfolio');
    const textBackBtn    = document.getElementById('ioTextBackBtn');
    const textPreview    = document.getElementById('ioTextPreview');
    if (!textarea) return;

    // Populate portfolio dropdown asynchronously — AI-extracted rows are
    // investment transactions, so exclude bank accounts as import targets.
    (async () => {
        if (ioTextPortfolio && ioTextPortfolio.options.length <= 1) {
            try {
                const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                portfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    ioTextPortfolio.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        }
    })();

    let extractedText = [];
    let extractedTextBookings = [];

    function textShowStep1() {
        textStep1.style.display = ''; textStep2.style.display = 'none';
        extractBtn.style.display = ''; textSaveBtn.style.display = 'none';
        textBackBtn.style.display = 'none';
        extractedText = [];
        extractedTextBookings = [];
    }

    textBackBtn.addEventListener('click', textShowStep1);

    extractBtn.addEventListener('click', async () => {
        const text = textarea.value.trim();
        if (!text) { notify('Please paste some broker statement text first.'); return; }
        extractBtn.disabled = true;
        extractBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Extracting…';
        try {
            // Async: extract trades+dividends and cash movements via a background
            // job and poll, so a big statement can't trip the gateway timeout.
            const result = await window.apiClient.extractTransactionsAndBookings(text, (secs) => {
                extractBtn.innerHTML = `<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Extracting… ${secs}s`;
            });
            extractedText = result.transactions || [];
            extractedTextBookings = result.bookings || [];

            // Flag rows that already exist in the DB (best-effort), same as the
            // file-upload preview.
            try {
                const ioPid = ioTextPortfolio && ioTextPortfolio.value ? parseInt(ioTextPortfolio.value) : null;
                const previewTx = extractedText.map(tx => ({
                    symbol: tx.symbol, name: tx.asset_name || tx.symbol, asset_type: 'stock',
                    tx_type: tx.tx_type, date: tx.date, quantity: tx.quantity, price: tx.price,
                    currency: tx.currency || 'EUR', fees: parseFloat(tx.fees) || 0.0
                }));
                const chk = await window.apiClient.checkDuplicates(previewTx, extractedTextBookings, ioPid);
                (chk.transactions || []).forEach((t, i) => { if (extractedText[i]) Object.assign(extractedText[i], { is_duplicate: t.is_duplicate, duplicate_of: t.duplicate_of }); });
                (chk.bookings || []).forEach((b, i) => { if (extractedTextBookings[i]) Object.assign(extractedTextBookings[i], { is_duplicate: b.is_duplicate, duplicate_reason: b.duplicate_reason, duplicate_of: b.duplicate_of }); });
            } catch (e) { /* flagging is optional */ }

            textStep1.style.display = 'none'; textStep2.style.display = '';
            extractBtn.style.display = 'none'; textBackBtn.style.display = '';
            textSaveBtn.style.display = (extractedText.length > 0 || extractedTextBookings.length > 0) ? '' : 'none';
            // A failed cash-movement pass keeps the trades and says so here.
            const extractWarnHtml = (result.warnings || []).map(w =>
                `<div class="alert alert-warning py-1 mb-2 small"><i class="bi bi-exclamation-triangle me-1" aria-hidden="true"></i>${esc(w)}</div>`).join('');
            const dupControl = _dupControl(extractedText, extractedTextBookings);
            const dupBadge = '<span class="badge pfm-chip pfm-tag pfm-chip-warn ms-1">Duplicate</span>';
            // Cash movements extracted from free text/emails often have no
            // explicit date in the source (e.g. a broker notification that
            // states "Nueva aportación: 800,00 €" with the date only in the
            // email metadata) — render a Date input per row so it can be
            // filled in manually, same as the transactions table below.
            const bookingRows = extractedTextBookings.map((b, i) => `
                <tr class="${b.is_duplicate ? 'table-warning' : ''}">
                    <td><input class="form-check-input io-bk-select" type="checkbox" ${b.is_duplicate ? '' : 'checked'} data-idx="${i}"></td>
                    <td>${escapeForAttr(b.action)}</td>
                    <td><input type="date" class="form-control form-control-sm" id="iobk_date_${i}" value="${escapeForAttr(b.date || '')}">
                        ${_bookingDupBadge(b)}</td>
                    <td>${b.amount.toFixed(2)} ${escapeForAttr(b.currency)}</td>
                    <td>${escapeForAttr(b.broker || '')}</td>
                </tr>`).join('');
            const bookingsSummary = extractedTextBookings.length > 0
                ? `<div class="alert alert-info py-1 mb-2 small"><i class="bi bi-bank me-1"></i><strong>${extractedTextBookings.length} cash ${pluralWord(extractedTextBookings.length, 'movement')}</strong> detected — saved with the transactions.</div>
                   <div class="table-responsive mb-2"><table class="table table-sm table-hover">
                   <thead><tr><th></th><th>Type</th><th>Date</th><th>Amount</th><th>Broker</th></tr></thead>
                   <tbody>${bookingRows}</tbody></table></div>`
                : '';
            const rows = extractedText.map((tx, i) => `
                <tr class="${tx.is_duplicate ? 'table-warning' : ''}">
                    <td><input class="form-check-input io-tx-select" type="checkbox" ${tx.is_duplicate ? '' : 'checked'} data-idx="${i}" data-dup="${tx.is_duplicate ? '1' : '0'}"></td>
                    <td>${withDateMark(`<input type="date" class="form-control form-control-sm" id="iotx_date_${i}" value="${escapeForAttr(txDateInputValue(tx.date))}">`, tx)}
                        ${tx.is_duplicate ? dupBadge : ''}</td>
                    <td>
                        <input type="text" class="form-control form-control-sm mb-1" id="iotx_symbol_${i}" value="${escapeForAttr(tx.symbol || '')}" placeholder="Symbol">
                        <input type="text" class="form-control form-control-sm" id="iotx_name_${i}" value="${escapeForAttr(tx.asset_name || '')}" placeholder="Name">
                    </td>
                    <td>
                        <select class="form-select form-select-sm" id="iotx_type_${i}">
                            ${['buy','sell','dividend','interest'].map(t => `<option value="${t}" ${(tx.tx_type||'') === t ? 'selected' : ''}>${txTypeLabel(t)}</option>`).join('')}
                        </select>
                    </td>
                    <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="qty" data-min="0" class="form-control form-control-sm" id="iotx_qty_${i}" value="${tx.quantity || 0}"></td>
                    <td>
                        <input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="price" data-min="0" class="form-control form-control-sm mb-1" id="iotx_price_${i}" value="${tx.price || 0}">
                        <input type="text" class="form-control form-control-sm" id="iotx_currency_${i}" value="${escapeForAttr(tx.currency || 'EUR')}" maxlength="3" style="width:5ch">
                    </td>
                    <td><input type="text" inputmode="decimal" autocomplete="off" data-pfm-num="money" data-min="0" class="form-control form-control-sm" id="iotx_fees_${i}" value="${parseFloat(tx.fees)||0}"></td>
                </tr>`).join('');
            textPreview.innerHTML = extractWarnHtml + (extractedText.length === 0
                ? (bookingsSummary + dupControl || '<div class="alert alert-warning">No transactions or cash movements could be extracted.</div>')
                : bookingsSummary + dupControl
                   + `<p class="text-muted small mb-2">Found <strong>${extractedText.length}</strong> ${pluralWord(extractedText.length, 'transaction')}. Uncheck any to skip.</p>
                   <div class="table-responsive"><table class="table table-sm table-hover">
                   <thead><tr><th></th><th>Date</th><th>Asset</th><th>Type</th><th>Qty</th><th>Price / Cur</th><th>Fees</th></tr></thead>
                   <tbody>${rows}</tbody></table></div>${txDateFootnoteHtml(extractedText)}`);
        } catch (err) {
            notify('Error extracting: ' + errText(err));
        } finally {
            extractBtn.disabled = false;
            extractBtn.innerHTML = '<i class="bi bi-magic me-1"></i>Extract';
        }
    });

    textSaveBtn.addEventListener('click', async () => {
        const checkedIdxs = Array.from(document.querySelectorAll('#ioTextPreview .io-tx-select:checked'))
            .map(cb => parseInt(cb.dataset.idx));
        const checkedBookingIdxs = new Set(Array.from(document.querySelectorAll('#ioTextPreview .io-bk-select:checked'))
            .map(cb => parseInt(cb.dataset.idx)));
        if (checkedIdxs.length === 0 && checkedBookingIdxs.size === 0) {
            notify('Nothing selected to save.'); return;
        }
        const normalized = checkedIdxs.map(i => ({
            symbol: document.getElementById(`iotx_symbol_${i}`).value,
            name: document.getElementById(`iotx_name_${i}`).value || document.getElementById(`iotx_symbol_${i}`).value,
            asset_type: 'stock',
            tx_type: document.getElementById(`iotx_type_${i}`).value,
            date: mergeTxDateTime(document.getElementById(`iotx_date_${i}`).value, extractedText[i] && extractedText[i].date),
            quantity: parseFloat(document.getElementById(`iotx_qty_${i}`).value) || 0,
            price: parseFloat(document.getElementById(`iotx_price_${i}`).value) || 0,
            currency: (document.getElementById(`iotx_currency_${i}`).value || 'EUR').toUpperCase(),
            fees: parseFloat(document.getElementById(`iotx_fees_${i}`).value) || 0,
            notes: extractedText[i] ? (extractedText[i].raw_text || '') : ''
        }));
        const missingDate = normalized.filter(t => !t.date || !t.date.trim());
        if (missingDate.length > 0) {
            notify(`Please fill in a date for: ${missingDate.map(t => t.symbol || '(row)').join(', ')}`);
            return;
        }
        // Cash movements can arrive with no date (see extraction step) —
        // pull back whatever the user filled in and refuse to save any that
        // are still blank, same guard as the transactions above.
        // A ticked duplicate is sent with force (see _selectedBookings).
        const bookingsToSave = extractedTextBookings
            .map((b, i) => Object.assign({}, b, {
                date: (document.getElementById(`iobk_date_${i}`)?.value || '').trim(),
                force: !!b.is_duplicate
            }))
            .filter((b, i) => checkedBookingIdxs.has(i));
        const missingBookingDate = bookingsToSave.filter(b => !b.date);
        if (missingBookingDate.length > 0) {
            notify(`Please fill in a date for ${pluralWord(missingBookingDate.length, 'this cash movement', 'these cash movements')}: ${missingBookingDate.map(b => `${b.action} ${b.amount.toFixed(2)} ${b.currency}`).join(', ')}`);
            return;
        }
        textSaveBtn.disabled = true;
        textSaveBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Saving…';
        try {
            const ioPortfolioId = ioTextPortfolio && ioTextPortfolio.value ? parseInt(ioTextPortfolio.value) : null;
            const claimed = importClaimedIds(extractedText, checkedIdxs, extractedTextBookings, [...checkedBookingIdxs]);
            const result = await window.apiClient.saveImportedTransactions(normalized, bookingsToSave, ioPortfolioId, _dupAction(), [], claimed);
            showImportResult(result, { actions: [_VIEW_TX_ACTION] });
            textShowStep1();
            textarea.value = '';
            if (_ioDataTabLoaded) loadBookings(); else _ioDataTabLoaded = false;
        } catch (err) {
            notify('Error saving: ' + errText(err));
        } finally {
            textSaveBtn.disabled = false;
            textSaveBtn.innerHTML = '<i class="bi bi-check-lg me-1"></i>Save selected';
        }
    });

    // --- Bank Statement import (reuses Spending page logic with different element ids) ---
    const ioSpAccountSelect = document.getElementById('ioSpImportAccountSelect');
    if (ioSpAccountSelect && ioSpAccountSelect.options.length <= 1) {
        (async () => {
            try {
                const portfolios = await window.apiClient.getPortfolios();
                portfolios.filter(p => p.account_type === 'bank').forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    ioSpAccountSelect.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        })();
    }
    _wireSpendingImportModal({
        parseBtn: 'ioSpParseBtn', suggestBtn: 'ioSpSuggestBtn', saveBtn: 'ioSpSaveBtn',
        preview: 'ioSpImportPreview', status: 'ioSpImportStatus', templateLink: 'ioSpDownloadTemplate',
        accountSelect: 'ioSpImportAccountSelect', accountName: 'ioSpImportAccountName',
        fileInput: 'ioSpImportFile', dupSelectId: 'ioSpDuplicateAction',
        onSaved: async () => { if (window.loadSpendingPage) await _refreshSpendingDataIfLoaded(); },
    });

    // --- Export section ---
    const ioCsvBtn = document.getElementById('ioExportCsvBtn');
    const ioPdtBtn = document.getElementById('ioExportPdtBtn');
    const ioCsvPortfolios = document.getElementById('ioExportCsvPortfolios');
    if (ioCsvPortfolios && ioCsvPortfolios.options.length === 0) {
        (async () => {
            try {
                // Investment-transaction CSV export — bank accounts have no
                // transactions, so selecting one would silently export nothing.
                const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                portfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    ioCsvPortfolios.appendChild(opt);
                });
            } catch (e) { /* silent */ }
        })();
    }
    if (ioCsvBtn) ioCsvBtn.addEventListener('click', async () => {
        try {
            const selectedIds = ioCsvPortfolios
                ? Array.from(ioCsvPortfolios.selectedOptions).map(o => o.value)
                : [];
            const qs = selectedIds.map(id => `portfolio_id=${encodeURIComponent(id)}`).join('&');
            const url = window.apiClient.baseURL + '/api/v1/export/csv' + (qs ? '?' + qs : '');
            await window.apiClient.downloadBlob(url, 'transactions.csv');
        } catch (err) { notify('Export error: ' + errText(err)); }
    });
    if (ioPdtBtn) ioPdtBtn.addEventListener('click', async () => {
        try {
            await window.apiClient.downloadBlob(window.apiClient.baseURL + '/api/v1/export/pdt', 'portfolio_pdt.xlsx');
        } catch (err) { notify('Export error: ' + errText(err)); }
    });
    const ioBackupBtn = document.getElementById('ioExportBackupBtn');
    if (ioBackupBtn) ioBackupBtn.addEventListener('click', async () => {
        try {
            await window.apiClient.downloadBlob(window.apiClient.baseURL + '/api/v1/export/backup', 'pfm-backup.db');
        } catch (err) { notify('Backup error: ' + errText(err)); }
    });
    const ioRestoreBtn = document.getElementById('ioRestoreBackupBtn');
    if (ioRestoreBtn) {
        const restoreModal = document.getElementById('restoreBackupModal');
        const bsRestoreModal = bootstrap.Modal.getOrCreateInstance(restoreModal);
        const restoreFileInput = document.getElementById('restoreFileInput');
        const restoreConfirmBtn = document.getElementById('restoreConfirmBtn');
        const restoreStatusMsg = document.getElementById('restoreStatusMsg');

        ioRestoreBtn.addEventListener('click', () => {
            restoreFileInput.value = '';
            restoreConfirmBtn.disabled = true;
            restoreStatusMsg.textContent = '';
            bsRestoreModal.show();
        });

        restoreFileInput.addEventListener('change', () => {
            restoreConfirmBtn.disabled = !restoreFileInput.files.length;
            restoreStatusMsg.textContent = '';
        });

        restoreConfirmBtn.addEventListener('click', async () => {
            const file = restoreFileInput.files[0];
            if (!file) return;
            restoreConfirmBtn.disabled = true;
            restoreStatusMsg.textContent = 'Restoring…';
            try {
                const formData = new FormData();
                formData.append('file', file);
                const resp = await fetch(
                    window.apiClient.baseURL + '/api/v1/system/restore',
                    { method: 'POST', headers: { 'X-API-Key': window.apiClient.apiKey }, body: formData }
                );
                const data = await resp.json();
                if (!resp.ok) throw pfmHttpError(resp, data.detail || resp.statusText);
                bsRestoreModal.hide();
                const backupNote = data.pre_restore_backup
                    ? ` Pre-restore snapshot saved to ${data.pre_restore_backup}.`
                    : '';
                window.alert(`Database restored successfully.${backupNote}\n\nThe page will reload.`);
                window.location.reload();
            } catch (err) {
                restoreStatusMsg.textContent = 'Error: ' + err.message;
                restoreConfirmBtn.disabled = false;
            }
        });
    }

    // --- Platform Export section ---
    (async () => {
        const platformExportBtn = document.getElementById('platformExportBtn');
        const platformExportSelect = document.getElementById('platformExportSelect');
        const platformExportPortfolio = document.getElementById('platformExportPortfolio');
        const platformExportWarning = document.getElementById('platformExportWarning');
        if (!platformExportBtn) return;

        try {
            // Yahoo Finance / Simply Wall St exports are transactions/positions
            // only — bank accounts hold neither, so exclude them here too.
            const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
            portfolios.forEach(p => {
                const opt = document.createElement('option');
                opt.value = p.id;
                opt.textContent = p.name;
                platformExportPortfolio.appendChild(opt);
            });
        } catch (_) {}

        platformExportBtn.addEventListener('click', async () => {
            const platform = platformExportSelect ? platformExportSelect.value : 'yahoo-finance';
            const modeEl = document.querySelector('input[name="platformExportMode"]:checked');
            const mode = modeEl ? modeEl.value : 'transactions';
            const portfolioId = platformExportPortfolio && platformExportPortfolio.value
                ? platformExportPortfolio.value : '';
            const filenames = {
                'yahoo-finance': 'yahoo_finance_portfolio.csv',
                'simply-wall-st': 'simply_wall_st_portfolio.csv',
            };
            const filename = filenames[platform] || 'portfolio.csv';
            let url = `${window.apiClient.baseURL}/api/v1/export/${platform}?mode=${mode}`;
            if (portfolioId) url += `&portfolio_id=${portfolioId}`;

            platformExportBtn.disabled = true;
            if (platformExportWarning) platformExportWarning.classList.add('d-none');

            try {
                const resp = await fetch(url, { headers: { 'X-API-Key': window.apiClient.apiKey } });
                if (!resp.ok) throw pfmHttpError(resp, 'Export failed: ' + resp.status);
                const skippedCount = parseInt(resp.headers.get('X-Skipped-Count') || '0');
                const skippedSymbols = resp.headers.get('X-Skipped-Symbols') || '';
                const blob = await resp.blob();
                const objectUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = objectUrl;
                link.download = filename;
                link.click();
                URL.revokeObjectURL(objectUrl);
                if (skippedCount > 0 && platformExportWarning) {
                    platformExportWarning.textContent =
                        `${skippedCount} ${pluralWord(skippedCount, 'asset')} skipped (no ticker assigned): ${skippedSymbols}`;
                    platformExportWarning.classList.remove('d-none');
                }
            } catch (err) {
                notify('Platform export error: ' + errText(err));
            } finally {
                platformExportBtn.disabled = false;
            }
        });
    })();

    // --- Bookings section ---
    async function loadBookings() {
        const container = document.getElementById('ioBookingsTable');
        if (!container) return;
        try {
            const bookings = await window.apiClient.getBookings();
            if (bookings.length === 0) {
                container.innerHTML = '<p class="text-muted small p-3 mb-0">No bookings found.</p>';
                return;
            }
            const rows = bookings.map(b => `
                <tr data-booking-id="${b.id}">
                    <td class="pfm-date">${Fmt.date(b.date)}</td>
                    <td>${pfmTag(sentenceCase(b.action))}</td>
                    <td class="text-end">${Fmt.money(b.amount, b.currency, 2)}</td>
                    <td>${esc(b.currency)}</td>
                    <td class="text-muted small">${esc(b.portfolio_name || '')}</td>
                </tr>`).join('');
            container.innerHTML = `<table class="table table-sm table-hover mb-0">
                <thead><tr><th>Date</th><th>Action</th><th class="text-end">Amount</th><th>Currency</th><th>Portfolio</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>`;
        } catch (err) {
            container.innerHTML = `<div class="p-3">${cardErrorHtml('cash bookings', err, null)}</div>`;
        }
    }

    const refreshBookingsBtn = document.getElementById('ioRefreshBookingsBtn');
    if (refreshBookingsBtn) refreshBookingsBtn.addEventListener('click', loadBookings);

    // Manual "Add booking" form (deposit / withdrawal)
    const addBookingForm = document.getElementById('addBookingForm');
    const addBookingPortfolio = document.getElementById('addBookingPortfolio');
    if (addBookingPortfolio && addBookingPortfolio.options.length <= 1) {
        (async () => {
            try {
                // Bookings are brokerage cash-flow entries (deposits/withdrawals
                // into an investment account, consumed by IRR and transfer
                // matching as "brokerage Deposit"); bank-account cash movements
                // are tracked separately via Spending's bank-statement import.
                const portfolios = (await window.apiClient.getPortfolios()).filter(p => p.account_type !== 'bank');
                portfolios.forEach(p => {
                    const opt = document.createElement('option');
                    opt.value = p.id; opt.textContent = p.name;
                    addBookingPortfolio.appendChild(opt);
                });
                selectDefaultBroker(addBookingPortfolio);
            } catch (e) { /* silent */ }
        })();
    }
    const addBookingDate = document.getElementById('addBookingDate');
    if (addBookingDate && !addBookingDate.value) {
        addBookingDate.value = pfmLocalDate();
        const b = pfmDateBounds();
        addBookingDate.min = b.min;
        addBookingDate.max = b.max;
    }
    if (addBookingForm) {
        addBookingForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = addBookingForm.querySelector('button[type="submit"]');
            const currency = (document.getElementById('addBookingCurrency').value || '').trim().toUpperCase();
            const issues = {};
            if (!addBookingPortfolio || !addBookingPortfolio.value) issues.portfolio = 'Pick the broker.';
            if (!/^[A-Z]{3}$/.test(currency)) issues.currency = 'Enter a three-letter currency code, for example EUR.';
            if (!_pfmShowIssues(issues, { currency: 'addBookingCurrency', portfolio: 'addBookingPortfolio' }, addBookingForm)) return;
            const payload = {
                date: document.getElementById('addBookingDate').value,
                action: document.getElementById('addBookingAction').value,
                amount: parseFloat(document.getElementById('addBookingAmount').value),
                currency,
                portfolio_id: parseInt(addBookingPortfolio.value),
            };
            btn.disabled = true;
            const orig = btn.innerHTML;
            btn.innerHTML = '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span><span class="visually-hidden">Adding</span>';
            try {
                const res = await window.apiClient.createBooking(payload);
                document.getElementById('addBookingAmount').value = '';
                pfmMarkClean(addBookingForm);
                _ioDataTabLoaded = true;
                await loadBookings();
                const row = res && res.id != null ? document.querySelector(`#ioBookingsTable tr[data-booking-id="${res.id}"]`) : null;
                btn.disabled = false;
                btn.innerHTML = orig;
                notify(`Added ${payload.action === 'Deposit' ? 'deposit' : 'withdrawal'} of ${Fmt.money(payload.amount, currency)}.`, 'success');
                // The row flashes; focus stays in the form for the next one.
                if (row) { row.classList.add('pfm-row-saved'); setTimeout(() => row.classList.remove('pfm-row-saved'), 2600); }
                document.getElementById('addBookingAmount').focus();
            } catch (err) {
                pfmShowSaveError(addBookingForm, err, { amount: 'addBookingAmount', date: 'addBookingDate', currency: 'addBookingCurrency', portfolio_id: 'addBookingPortfolio' }, 'the booking');
            } finally {
                btn.disabled = false;
                btn.innerHTML = orig;
            }
        });
    }

    let _ioDataTabLoaded = false;

    function _triggerDataTabLoad() {
        if (!_ioDataTabLoaded) { _ioDataTabLoaded = true; loadBookings(); }
    }

    // Pre-select the account/broker an Action Items "stale import" alert
    // pointed at, and surface the exact date to resume uploading from —
    // set by the nav click handler in createNavigationManager() before this
    // page loads. One-shot: cleared as soon as it's applied.
    function _applyPendingImportFocus() {
        const pending = window._pendingImportFocus;
        const banner = document.getElementById('ioPendingImportBanner');
        if (!pending) {
            if (banner) banner.style.display = 'none';
            return;
        }
        window._pendingImportFocus = null;
        if (banner) {
            banner.textContent = pending.sinceDate
                ? `Upload transactions for ${pending.portfolioName} from ${pending.sinceDate} onward.`
                : `Upload transactions for ${pending.portfolioName}.`;
            banner.style.display = '';
        }
        if (pending.accountType === 'bank') {
            const sel = document.getElementById('ioSpImportAccountSelect');
            if (sel && Array.from(sel.options).some(o => o.value === String(pending.portfolioId))) {
                sel.value = String(pending.portfolioId);
            }
        } else if (ioFilePortfolio) {
            const guess = Object.keys(BROKER_TO_PORTFOLIO).find(
                k => pending.portfolioName.toLowerCase().includes(BROKER_TO_PORTFOLIO[k])
            );
            if (guess && fileBroker) {
                fileBroker.value = guess;
                fileBroker.dispatchEvent(new Event('change'));
            }
            if (Array.from(ioFilePortfolio.options).some(o => o.value === String(pending.portfolioId))) {
                ioFilePortfolio.value = String(pending.portfolioId);
            }
        }
    }

    function setupImportExportTabs() {
        const dataBtn = document.getElementById('ioTabBtnData');
        if (dataBtn && !dataBtn._ioWired) {
            dataBtn._ioWired = true;
            dataBtn.addEventListener('shown.bs.tab', _triggerDataTabLoad);
            dataBtn.addEventListener('click', () => setTimeout(_triggerDataTabLoad, 50));
        }
        _ioDataTabLoaded = false;
        const importBtn = document.getElementById('ioTabBtnImport');
        if (importBtn && window.bootstrap) {
            const pane = document.getElementById('ioTabImport');
            if (!pane || !pane.classList.contains('active')) {
                new window.bootstrap.Tab(importBtn).show();
            }
        }
        // Wire Sync tab to load config on first show
        const syncBtn = document.getElementById('ioTabBtnSync');
        if (syncBtn && !syncBtn._syncWired) {
            syncBtn._syncWired = true;
            syncBtn.addEventListener('shown.bs.tab', () => {
                if (window._syncPageLoaded) return;
                window._syncPageLoaded = true;
                setupGoogleSheetsPage();
            });
        }
        _applyPendingImportFocus();
    }

    setupImportExportTabs();
    window.loadImportExportPage = () => setupImportExportTabs();
}

// The Import/Export page's Bank Statement card can save spending rows before
// the Spending page has ever been visited (window._spendingAllRows unset) —
// only refresh Spending's own cached data if it's actually been loaded once,
// to avoid touching DOM elements that don't exist yet.
async function _refreshSpendingDataIfLoaded() {
    if (typeof window._spendingAllRows !== 'undefined') {
        await _refreshSpendingData();
    }
}

// ---------------------------------------------------------------------------
// Google Sheets sync page
// ---------------------------------------------------------------------------
// "3 transactions, 1 dividend" from {transactions, dividends, bookings}; "" when all 0.
function pdtApiCountsText(c) {
    const one = { transactions: 'transaction', dividends: 'dividend', bookings: 'booking' };
    return Object.keys(one)
        .filter(k => c && c[k] > 0)
        .map(k => `${Fmt.num(c[k], 0)} ${c[k] === 1 ? one[k] : k}`)
        .join(', ');
}

// Server-written lines as an escaped list; "" for none.
function pdtApiListHtml(lines) {
    const items = (lines || []).filter(Boolean);
    if (!items.length) return '';
    return `<ul class="small mb-0 mt-2 ps-3">${items.map(l => `<li>${esc(l)}</li>`).join('')}</ul>`;
}

// What the PDT comparison found besides the rows to create.
function pdtApiNotesHtml(r) {
    const lines = [];
    (r.problems || []).forEach(p => lines.push(`Not pushed: ${p}`));
    (r.changed || []).forEach(c => lines.push(c));
    const extra = pdtApiCountsText(r.only_in_pdt);
    if (extra) lines.push(`Only in PDT, left alone: ${extra}.`);
    (r.notes || []).forEach(n => lines.push(n));
    return pdtApiListHtml(lines);
}

function setupGoogleSheetsPage() {
    const syncSheetInput  = document.getElementById('syncSheetId');
    const syncConfigInfo  = document.getElementById('syncConfigInfo');
    const syncStatus      = document.getElementById('syncStatus');
    const syncSaveIdBtn   = document.getElementById('syncSaveIdBtn');
    const syncSaveStatus  = document.getElementById('syncSaveStatus');
    const syncPullBtn     = document.getElementById('syncPullBtn');
    const syncPushBtn     = document.getElementById('syncPushBtn');
    const syncBackupBtn   = document.getElementById('syncBackupBtn');
    const syncDownloadBtn = document.getElementById('syncDownloadBtn');
    const pullModal       = document.getElementById('syncPullModal');
    const pushModal       = document.getElementById('syncPushModal');
    const pullConfirmBtn  = document.getElementById('syncPullConfirmBtn');
    const pushConfirmBtn  = document.getElementById('syncPushConfirmBtn');
    const pushBackupCheck = document.getElementById('syncPushBackupCheck');
    const pushModalStatus = document.getElementById('syncPushModalStatus');

    async function loadSyncConfig() {
        if (!syncConfigInfo) return;
        try {
            const cfg = await window.apiClient.getSyncConfig();
            const saStatus = cfg.service_account_configured
                ? `${pfmTag('Configured', 'good')} <code class="small">${cfg.service_account_email || ''}</code>`
                : `${pfmTag('Not configured', 'bad')} — set <code>GOOGLE_SERVICE_ACCOUNT_FILE</code>`;
            syncConfigInfo.innerHTML = `
                <div class="d-flex flex-column gap-1">
                    <div><span class="text-muted small me-2">Service account:</span>${saStatus}</div>
                    ${cfg.service_account_configured && cfg.service_account_email ?
                        `<div class="alert alert-info py-1 mb-0 small"><i class="bi bi-info-circle me-1"></i>Share your Google Sheet with <strong>${cfg.service_account_email}</strong> (Editor access).</div>` : ''}
                </div>`;
            const pdtApiInfo = document.getElementById('pdtApiInfo');
            if (pdtApiInfo) {
                pdtApiInfo.innerHTML = '<span class="text-muted small me-2">API token:</span>' + (cfg.api_token_configured
                    ? pfmTag('Configured', 'good')
                    : `${pfmTag('Not configured', 'bad')} — set <code>PDT_API_TOKEN</code> (PDT › Integrations › API)`);
            }
            const pdtBtn = document.getElementById('pdtApiPushBtn');
            if (pdtBtn) pdtBtn.disabled = !cfg.api_token_configured;
            if (cfg.default_spreadsheet_id && syncSheetInput && !syncSheetInput.value)
                syncSheetInput.value = cfg.default_spreadsheet_id;
        } catch (e) {
            if (syncConfigInfo) syncConfigInfo.innerHTML = `<span class="text-danger small">${esc(e.message)}</span>`;
        }
    }

    function setSyncStatus(msg, type = 'info') {
        if (!syncStatus) return;
        syncStatus.innerHTML = `<div class="alert alert-${type} py-2 small mb-0">${msg}</div>`;
    }

    function getSheetId() {
        return syncSheetInput && syncSheetInput.value.trim() ? syncSheetInput.value.trim() : null;
    }

    // Save spreadsheet ID explicitly
    if (syncSaveIdBtn) syncSaveIdBtn.addEventListener('click', async () => {
        const id = getSheetId();
        if (!id) { if (syncSaveStatus) syncSaveStatus.textContent = 'Enter a spreadsheet ID first.'; return; }
        try {
            syncSaveIdBtn.disabled = true;
            await window.apiClient.saveSyncConfig(id);
            if (syncSaveStatus) { syncSaveStatus.textContent = 'Saved.'; setTimeout(() => { syncSaveStatus.textContent = ''; }, 2000); }
        } catch (e) {
            if (syncSaveStatus) syncSaveStatus.textContent = `Error: ${e.message}`;
        } finally {
            syncSaveIdBtn.disabled = false;
        }
    });

    // Pull — show confirmation modal
    if (syncPullBtn) syncPullBtn.addEventListener('click', () => {
        if (pullModal && window.bootstrap) new window.bootstrap.Modal(pullModal).show();
    });

    // Pull confirmed
    if (pullConfirmBtn) pullConfirmBtn.addEventListener('click', async () => {
        const bsModal = window.bootstrap && window.bootstrap.Modal.getInstance(pullModal);
        if (bsModal) bsModal.hide();
        const sheetId = getSheetId();
        syncPullBtn.disabled = true;
        syncPullBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Pulling…';
        setSyncStatus('Pulling data from Google Sheet…');
        try {
            if (sheetId) await window.apiClient.saveSyncConfig(sheetId).catch(() => {});
            const r = await window.apiClient.syncPull(sheetId);
            setSyncStatus(
                `Pulled from <code>${esc(r.spreadsheet_id)}</code>: `
                + `${r.imported_transactions} transactions, ${r.imported_dividends} dividends, `
                + `${r.imported_bookings} bookings.`
                + (r.errors.length ? `<br>${r.errors.length} ${pluralWord(r.errors.length, 'error')}: ${esc(r.errors[0])}` : ''),
                r.errors.length ? 'warning' : 'success'
            );
        } catch (err) {
            setSyncStatus(`Pull failed: ${esc(err.message)}`, 'danger');
        } finally {
            syncPullBtn.disabled = false;
            syncPullBtn.innerHTML = '<i class="bi bi-cloud-arrow-down me-2"></i>Pull from Sheet';
        }
    });

    // Push — show confirmation modal
    if (syncPushBtn) syncPushBtn.addEventListener('click', () => {
        if (pushModalStatus) pushModalStatus.innerHTML = '';
        if (pushModal && window.bootstrap) new window.bootstrap.Modal(pushModal).show();
    });

    // Push confirmed
    if (pushConfirmBtn) pushConfirmBtn.addEventListener('click', async () => {
        const sheetId = getSheetId();
        const doBackup = pushBackupCheck && pushBackupCheck.checked;
        pushConfirmBtn.disabled = true;
        pushConfirmBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Working…';
        if (pushModalStatus) pushModalStatus.innerHTML = '';

        try {
            if (sheetId) await window.apiClient.saveSyncConfig(sheetId).catch(() => {});

            if (doBackup) {
                if (pushModalStatus) pushModalStatus.innerHTML = '<div class="alert alert-info py-1 small mb-2"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Duplicating data tabs as backup…</div>';
                const bk = await window.apiClient.syncBackup(sheetId);
                if (pushModalStatus) pushModalStatus.innerHTML = `<div class="alert alert-success py-1 small mb-2"><i class="bi bi-check-circle me-1"></i>Backup tabs updated: <a href="${bk.backup_url}" target="_blank">open sheet</a></div>`;
            }

            if (pushModalStatus) pushModalStatus.innerHTML += '<div class="alert alert-info py-1 small mb-0"><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Pushing data…</div>';
            const r = await window.apiClient.syncPush(sheetId);

            const bsModal = window.bootstrap && window.bootstrap.Modal.getInstance(pushModal);
            if (bsModal) bsModal.hide();
            setSyncStatus(
                `Pushed to <a href="${esc(r.spreadsheet_url)}" target="_blank" rel="noopener">${esc(r.spreadsheet_id)}</a>: `
                + `${r.transactions_written} transactions, ${r.dividends_written} dividends, `
                + `${r.bookings_written} bookings.`
                + (r.warnings || []).map(w => `<br><i class="bi bi-exclamation-triangle me-1"></i>${esc(w)}`).join(''),
                (r.warnings || []).length ? 'warning' : 'success'
            );
        } catch (err) {
            if (pushModalStatus) pushModalStatus.innerHTML += `<div class="alert alert-danger py-1 small mb-0">${esc(err.message)}</div>`;
        } finally {
            pushConfirmBtn.disabled = false;
            pushConfirmBtn.innerHTML = '<i class="bi bi-cloud-arrow-up me-2"></i>Push';
        }
    });

    // Standalone backup button — overwrites fixed Backup tabs in same sheet
    if (syncBackupBtn) syncBackupBtn.addEventListener('click', async () => {
        const sheetId = getSheetId();
        syncBackupBtn.disabled = true;
        syncBackupBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Backing up…';
        setSyncStatus('Duplicating data tabs as backup tabs…');
        try {
            const bk = await window.apiClient.syncBackup(sheetId);
            setSyncStatus(`Backup tabs updated: <a href="${bk.backup_url}" target="_blank">open sheet</a>`, 'success');
        } catch (err) {
            setSyncStatus(`Backup failed: ${esc(err.message)}`, 'danger');
        } finally {
            syncBackupBtn.disabled = false;
            syncBackupBtn.innerHTML = '<i class="bi bi-copy me-2"></i>Backup tabs';
        }
    });

    // Download as Excel
    if (syncDownloadBtn) syncDownloadBtn.addEventListener('click', async () => {
        const sheetId = getSheetId();
        syncDownloadBtn.disabled = true;
        syncDownloadBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Downloading…';
        setSyncStatus('Exporting sheet as Excel…');
        try {
            await window.apiClient.syncDownload(sheetId, 'xlsx');
            setSyncStatus('Excel file downloaded.', 'success');
        } catch (err) {
            setSyncStatus(`Download failed: ${esc(err.message)}`, 'danger');
        } finally {
            syncDownloadBtn.disabled = false;
            syncDownloadBtn.innerHTML = '<i class="bi bi-file-earmark-arrow-down me-2"></i>Download as Excel';
        }
    });

    // Direct PDT API push: preview first, then create only what PDT lacks
    const pdtApiBtn    = document.getElementById('pdtApiPushBtn');
    const pdtApiStatus = document.getElementById('pdtApiStatus');
    const PDT_API_BTN_HTML = '<i class="bi bi-cloud-arrow-up me-2"></i>Push to PDT';

    function setPdtApiStatus(html, type = 'info') {
        if (pdtApiStatus) pdtApiStatus.innerHTML = `<div class="alert alert-${type} py-2 small mb-0">${html}</div>`;
    }

    function setPdtApiBusy(label) {
        if (!pdtApiBtn) return;
        pdtApiBtn.disabled = !!label;
        pdtApiBtn.innerHTML = label
            ? `<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>${esc(label)}`
            : PDT_API_BTN_HTML;
    }

    async function runPdtApiPush(force) {
        setPdtApiBusy('Sending to PDT…');
        const r = await window.apiClient.pdtApiSync(true, force);
        const made = pdtApiCountsText(r.created);
        setPdtApiStatus(
            `Created in PDT: ${esc(made || 'nothing')}.` + pdtApiNotesHtml(r),
            (r.problems || []).length ? 'warning' : 'success'
        );
    }

    if (pdtApiBtn) pdtApiBtn.addEventListener('click', async () => {
        setPdtApiBusy('Checking PDT…');
        if (pdtApiStatus) pdtApiStatus.innerHTML = '';
        try {
            const plan = await window.apiClient.pdtApiSync(false);
            const todo = pdtApiCountsText(plan.to_create);
            if (!todo) {
                setPdtApiStatus(
                    `PDT is up to date (${esc(pdtApiCountsText(plan.in_sync) || 'no rows')}).` + pdtApiNotesHtml(plan),
                    (plan.problems || []).length ? 'warning' : 'success'
                );
                return;
            }
            const ok = await confirmDialog({
                title: 'Push to PDT',
                message: `Create in PDT: ${todo}.\nAlready there: ${pdtApiCountsText(plan.in_sync) || 'nothing'}.`,
                detailHtml: pdtApiNotesHtml(plan),
                confirmLabel: 'Push',
            });
            if (!ok) { setPdtApiStatus('Nothing was sent.'); return; }
            try {
                await runPdtApiPush(false);
            } catch (err) {
                if (!err.forceAvailable) throw err;
                // PDT only warns (a broker/exchange it finds unusual): ask, then force
                const again = await confirmDialog({
                    title: 'PDT has warnings',
                    message: 'PDT accepts these rows only when told to ignore its warnings. Push anyway?',
                    detailHtml: pdtApiListHtml(err.lines),
                    confirmLabel: 'Push anyway',
                });
                if (!again) { setPdtApiStatus('Nothing was sent.'); return; }
                await runPdtApiPush(true);
            }
        } catch (err) {
            setPdtApiStatus(`${esc(errText(err))}${pdtApiListHtml(err.lines)}`, 'danger');
        } finally {
            setPdtApiBusy('');
        }
    });

    loadSyncConfig();
}

// ---------------------------------------------------------------------------
