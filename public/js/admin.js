const API_BASE = '/api/admin';

// SweetAlert Dark Theme Configuration
const swalConfig = {
    background: '#1b1b1b',
    color: '#f5f5f5',
    confirmButtonColor: '#d4a017',
    cancelButtonColor: '#333'
};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const formatNaira = value => value === null || value === undefined
    ? 'Not tracked'
    : `₦${Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const numberValue = value => Number(value || 0).toLocaleString();

let usersPage = 1;
let usersTotalPages = 1;
let userSearchTimer = null;
let contentSearchTimer = null;
let lastHealthCheckAt = 0;

function getOptimizedThumbUrl(rawUrl, width = 160) {
    if (!rawUrl) return '';
    const dc = window.AfriStoryDataController;
    if (dc && typeof dc.getOptimizedImageUrl === 'function') {
        return dc.getOptimizedImageUrl(rawUrl, { width });
    }
    return rawUrl;
}

function guardAdminMedia(container) {
    if (!container) return;
    const dc = window.AfriStoryDataController;
    if (dc && typeof dc.guardMediaElement === 'function') {
        dc.guardMediaElement(container);
    }
}

function invalidatePublicCaches(prefixes = ['series', 'episodes', 'discover', 'trending', 'creator']) {
    const cm = window.AfriStoryCacheManager;
    if (!cm || typeof cm.invalidateByPrefix !== 'function') return;
    prefixes.forEach(prefix => {
        cm.invalidateByPrefix(prefix).catch(() => {});
    });
}

function getAuthHeaders(includeJson = true) {
    const headers = includeJson ? { 'Content-Type': 'application/json' } : {};
    const token =
        localStorage.getItem('token') ||
        localStorage.getItem('authToken') ||
        localStorage.getItem('afristory_token');
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }
    return headers;
}

function formatLedgerAmountCell(entry) {
    const raw = Number(entry?.amount || 0);
    const absVal = Math.abs(raw);
    const unit = String(entry?.unit || 'coins');
    const direction = String(entry?.direction || (raw < 0 ? 'DEBIT' : 'CREDIT')).toUpperCase();

    if (unit === 'ad_unlock' || direction === 'NEUTRAL') {
        return `<td class="num-col" style="color:#d4a017;font-weight:700;">0 Coins · Ad Verified</td>`;
    }

    const isDebit = direction === 'DEBIT' || raw < 0;
    const sign = isDebit ? '-' : '+';
    const color = isDebit ? '#e74c3c' : '#2ecc71';
    const formatted = unit === 'NGN'
        ? `${sign}${formatNaira(absVal)}`
        : `${sign}${numberValue(absVal)} Coins`;

    return `<td class="num-col" style="color:${color};font-weight:700;">${escapeHtml(formatted)}</td>`;
}

// ============================================================================
// CORE API WRAPPER (DEDUPLICATED & LOW-DATA AWARE)
// ============================================================================
async function adminApi(endpoint, method = 'GET', body = null) {
    const upperMethod = String(method || 'GET').toUpperCase();
    const url = `${API_BASE}${endpoint}`;
    const options = {
        method: upperMethod,
        credentials: 'include',
        headers: getAuthHeaders(true)
    };

    if (body) {
        options.body = JSON.stringify(body);
    } else if (upperMethod === 'POST' || upperMethod === 'PUT' || upperMethod === 'PATCH') {
        options.body = '{}';
    }

    try {
        const rm = window.AfriStoryRequestManager;
        const response = (rm && typeof rm.fetch === 'function')
            ? await rm.fetch(url, {
                ...options,
                dedupe: upperMethod === 'GET',
                dedupeKey: upperMethod === 'GET' ? `admin:${url}` : undefined,
                timeoutMs: 20000
            })
            : await fetch(url, options);

        if (response.status === 401 || response.status === 403) {
            window.location.replace('/');
            return null;
        }

        const contentType = response.headers.get('content-type') || '';
        let result;

        if (contentType.includes('application/json')) {
            result = await response.json();
        } else {
            const text = await response.text();
            throw new Error(`Server returned ${response.status}: ${text || 'Empty response'}`);
        }

        if (!response.ok || result.success === false) {
            throw new Error(result.message || result.error || `Request failed with HTTP ${response.status}`);
        }

        return (result.data !== undefined && result.data !== null) ? result.data : { success: true };
    } catch (error) {
        if (error?.name === 'AbortError') return null;
        console.error(`Admin API Error [${upperMethod} ${endpoint}]:`, error);
        if (window.Swal) {
            Swal.fire({ title: 'Error', text: error.message, icon: 'error', ...swalConfig });
        }
        return null;
    }
}

// ============================================================================
// DIRECT CLOUDINARY UPLOAD
// ============================================================================
async function uploadToCloudinary(file, type) {
    const signRes = await fetch(`/api/upload/sign?type=${type}`, {
        credentials: 'include',
        headers: getAuthHeaders(false)
    }).then(r => r.json());
    if (!signRes || !signRes.data || !signRes.data.signature) {
        throw new Error('Failed to secure upload connection');
    }

    const { signature, timestamp, apiKey, cloudName, folder } = signRes.data;
    const url = `https://api.cloudinary.com/v1_1/${cloudName}/${type}/upload`;

    const formData = new FormData();
    formData.append('file', file);
    formData.append('api_key', apiKey);
    formData.append('timestamp', timestamp);
    formData.append('signature', signature);
    formData.append('folder', folder);

    const response = await fetch(url, { method: 'POST', body: formData });
    if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error?.message || 'Cloudinary direct upload failed');
    }

    const data = await response.json();
    return data.secure_url;
}

// ============================================================================
// DATA LOADERS
// ============================================================================
window.loadDashboardStats = async function() {
    const data = await adminApi('/overview');
    if (!data) return;

    const grid = $('#stats-grid');
    const revenueGrid = $('#revenue-grid');
    const pipelineGrid = $('#pipeline-grid');
    const g = data.growth || {};
    const r = data.revenue || {};
    const p = data.promotionalPipeline || {};
    if (grid) {
        grid.innerHTML = [
            ['Registered Users', numberValue(g.totalUsers)],
            ['New Users · 24h / 7d / 30d', `${numberValue(g.newUsers24h)} / ${numberValue(g.newUsers7d)} / ${numberValue(g.newUsers30d)}`],
            ['Active Creators', numberValue(g.activeCreators)],
            ['Verified Creators', numberValue(g.verifiedCreators)],
            ['Admin Accounts', numberValue(g.adminAccounts)],
            ['Suspended Accounts', numberValue(g.suspendedAccounts)],
            ['Series', numberValue(g.totalSeries)],
            ['Episodes · Free / Locked', `${numberValue(g.freeEpisodes)} / ${numberValue(g.coinLockedEpisodes)}`],
            ['Video Views', numberValue(g.totalVideoViews)],
            ['Unlocks · Purchased / Promo / Ad / VIP', `${numberValue(g.purchasedCoinUnlocks)} / ${numberValue(g.promotionalCoinUnlocks)} / ${numberValue(g.directWatchAdUnlocks)} / ${numberValue(g.vipCreditUnlocks)}`],
            ['Follows / Active Subscriptions', `${numberValue(g.totalFollows)} / ${numberValue(g.activeSubscriptions)}`],
            ['Unread Notifications', numberValue(g.activeNotifications)]
        ].map(([label, value]) => `<div class="card"><h3>${label}</h3><p>${escapeHtml(value)}</p></div>`).join('');
    }
    if (revenueGrid) {
        revenueGrid.innerHTML = [
            ['Purchased Coin Gross', formatNaira(r.purchasedCoinGrossNaira)],
            ['Purchased Coin Creator Liability', formatNaira(r.purchasedCoinCreatorLiabilityNaira)],
            ['Purchased Coin Processing Fees', formatNaira(r.purchasedCoinProcessingFeesNaira)],
            ['Purchased Coin Platform Net', formatNaira(r.purchasedCoinPlatformNetNaira)],
            ['Reconciled Promo Ad Gross', formatNaira(r.promoAdReconciledGrossNaira)],
            ['Promo Creator Share · 40%', formatNaira(r.promoAdCreatorShareNaira)],
            ['Promo Platform Share · 60%', formatNaira(r.promoAdPlatformShareNaira)],
            ['Reconciled Direct Ad Gross', formatNaira(r.directAdReconciledGrossNaira)],
            ['Banner Ad Revenue', r.bannerAdsTracked ? formatNaira(r.bannerAdRevenueNaira) : 'Not tracked'],
            ['Total Platform Revenue', formatNaira(r.totalPlatformRevenueNaira)]
        ].map(([label, value]) => `<div class="card"><h3>${label}</h3><p>${escapeHtml(value)}</p></div>`).join('');
    }
    if (pipelineGrid) {
        const directUnlocksTotal = Number(p.directAdUnlocksTotal ?? g.directWatchAdUnlocks ?? 0);
        const unreconciledDirect = Number(p.unreconciledDirectAdUnlocks || 0);
        pipelineGrid.innerHTML = [
            ['Verified Reward Ads', numberValue(p.verifiedRewardAdsCount)],
            ['Ad-Backed Coins · Issued / Spent', `${numberValue(p.adBackedPromoCoinsIssued)} / ${numberValue(p.adBackedPromoCoinsSpent)}`],
            ['Unreconciled Promo Unlock Coins', numberValue(p.unreconciledPromoUnlockCoins)],
            ['Direct Ad Unlocks · Pending / Total', `${numberValue(unreconciledDirect)} / ${numberValue(directUnlocksTotal)}`],
            ['Pending Ad Creator Earnings', formatNaira(p.unreconciledAdCreatorEarningsNaira)],
            ['Unbacked Promo Coins · Issued / Spent', `${numberValue(p.unbackedPromoCoinsIssued)} / ${numberValue(p.unbackedPromoCoinsSpent)}`],
            ['Unbacked Promo Payout Weight', formatNaira(p.unbackedPromoPayoutWeightNaira)],
            ['Creator Available', formatNaira(r.totalCreatorAvailableNaira)],
            ['Pending Withdrawals', formatNaira(r.totalCreatorPendingWithdrawalNaira)],
            ['Creator Paid Out', formatNaira(r.totalCreatorPaidOutNaira)]
        ].map(([label, value]) => `<div class="card"><h3>${label}</h3><p>${escapeHtml(value)}</p></div>`).join('');
    }
    await loadHealth();
};

window.loadFinancialConfig = async function() {
    const data = await adminApi('/financial-config');
    if (!data) return;
    const coinBody = $('#financial-coin-packages');
    const vipBody = $('#financial-vip-packages');
    if (!coinBody || !vipBody) return;

    coinBody.innerHTML = Object.entries(data.coinPackages || {}).map(([key, plan]) => {
        const coins = Number(plan.coins) || 0;
        const naira = Number(plan.naira) || coins * 2;
        return `
            <tr data-coin-package="${key}">
                <td><strong>${key}</strong></td>
                <td class="num-col"><input type="number" min="1" step="1" data-field="coins" value="${coins}"></td>
                <td class="num-col"><input type="number" min="2" step="2" data-field="naira" value="${naira}"></td>
                <td class="center-col"><input type="checkbox" data-field="active" ${plan.active ? 'checked' : ''}></td>
            </tr>
        `;
    }).join('');

    vipBody.innerHTML = Object.entries(data.vipPackages || {}).map(([key, plan]) => `
        <tr data-vip-package="${key}">
            <td><strong>${key}</strong></td>
            <td class="num-col"><input type="number" min="0" step="1" data-field="purchasedCoinPrice" value="${Number(plan.purchasedCoinPrice) || 0}"></td>
            <td class="num-col"><input type="number" min="0" step="1" data-field="vipCreditsGranted" value="${Number(plan.vipCreditsGranted) || 0}"></td>
            <td class="center-col"><input type="checkbox" data-field="active" ${plan.active ? 'checked' : ''}></td>
        </tr>
    `).join('');

    coinBody.querySelectorAll('tr[data-coin-package]').forEach(row => {
        const coinsInput = row.querySelector('[data-field="coins"]');
        const nairaInput = row.querySelector('[data-field="naira"]');
        if (!coinsInput || !nairaInput) return;
        coinsInput.addEventListener('input', () => {
            const c = Math.max(1, Math.floor(Number(coinsInput.value) || 0));
            nairaInput.value = String(c * 2);
        });
    });
};

async function saveFinancialConfig() {
    const btn = $('#save-financial-config');
    const originalText = btn ? btn.textContent : '';
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Saving...';
    }

    try {
        const coinPackages = {};
        const vipPackages = {};

        $$('#financial-coin-packages tr[data-coin-package]').forEach(row => {
            const coinsInput = row.querySelector('[data-field="coins"]');
            const nairaInput = row.querySelector('[data-field="naira"]');
            const activeInput = row.querySelector('[data-field="active"]');
            if (!coinsInput || !nairaInput || !activeInput) throw new Error('Coin package form is incomplete.');
            const coins = Math.max(1, Math.floor(Number(coinsInput.value) || 0));
            const naira = Math.max(2, Math.floor(Number(nairaInput.value) || coins * 2));
            coinPackages[row.dataset.coinPackage] = {
                coins,
                naira,
                promotionalCoins: 0,
                active: activeInput.checked
            };
        });

        $$('#financial-vip-packages tr[data-vip-package]').forEach(row => {
            const priceInput = row.querySelector('[data-field="purchasedCoinPrice"]');
            const creditsInput = row.querySelector('[data-field="vipCreditsGranted"]');
            const activeInput = row.querySelector('[data-field="active"]');
            if (!priceInput || !creditsInput || !activeInput) throw new Error('VIP package form is incomplete.');
            vipPackages[row.dataset.vipPackage] = {
                purchasedCoinPrice: Math.max(0, Math.floor(Number(priceInput.value) || 0)),
                vipCreditsGranted: Math.max(0, Math.floor(Number(creditsInput.value) || 0)),
                active: activeInput.checked
            };
        });

        const result = await adminApi('/financial-config', 'PUT', {
            coinPackages,
            vipPackages,
            promoRewardAmount: 5
        });

        if (result) {
            await loadFinancialConfig();
            if (window.Swal) {
                Swal.fire({
                    title: 'Saved',
                    text: 'Financial configuration updated.',
                    icon: 'success',
                    ...swalConfig
                });
            }
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    }
}

async function reconcileAdRevenue(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    if (!submitBtn) throw new Error('Reconciliation submit button is missing.');
    const originalText = submitBtn ? submitBtn.textContent : '';

    const values = new FormData(form);
    const startRaw = values.get('periodStart');
    const endRaw = values.get('periodEnd');
    const startDate = new Date(startRaw);
    const endDate = new Date(endRaw);

    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || endDate <= startDate) {
        if (window.Swal) {
            Swal.fire({
                title: 'Invalid Period',
                text: 'Please choose a valid start and end date where end is after start.',
                icon: 'warning',
                ...swalConfig
            });
        }
        return;
    }
    const netRevenue = Number(values.get('providerNetRevenueNaira'));
    if (!Number.isFinite(netRevenue) || netRevenue < 0) {
        if (window.Swal) {
            Swal.fire({ title: 'Invalid Revenue', text: 'Enter a non-negative reconciled net revenue amount.', icon: 'warning', ...swalConfig });
        }
        return;
    }

    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Reconciling...';
    }

    try {
        const result = await adminApi('/reconcile-promo-ads', 'POST', {
            periodStart: startDate.toISOString(),
            periodEnd: endDate.toISOString(),
            providerNetRevenueNaira: netRevenue,
            periodLabel: String(values.get('periodLabel') || '').trim(),
            reference: String(values.get('reference') || '').trim() || undefined
        });

        if (result) {
            form.reset();
            await Promise.all([loadDashboardStats(), loadReconciliation()]);
            if (window.Swal) {
                Swal.fire({
                    title: 'Reconciled',
                    text: `Ad revenue batch processed. ${result.promotedCount || 0} creator earnings became available.`,
                    icon: 'success',
                    ...swalConfig
                });
            }
        }
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = originalText;
        }
    }
}

async function loadReconciliationPreview() {
    const form = $('#live-reconciliation-form');
    const preview = $('#reconciliation-preview');
    const creatorsBody = $('#reconciliation-creators-tbody');
    if (!form || !preview) return;
    const values = new FormData(form);
    const start = values.get('periodStart');
    const end = values.get('periodEnd');
    const amount = values.get('providerNetRevenueNaira');
    const params = new URLSearchParams();
    if (start) params.set('periodStart', new Date(start).toISOString());
    if (end) params.set('periodEnd', new Date(end).toISOString());
    if (amount !== '') params.set('providerNetRevenueNaira', amount);
    preview.textContent = 'Loading eligible Robins Ads sessions...';
    const data = await adminApi(`/reconciliation/preview?${params}`);
    if (!data) {
        preview.textContent = 'Preview could not be loaded.';
        return;
    }
    const providerGross = data.providerNetRevenueNaira === null ? 'Enter net revenue to calculate shares.' : formatNaira(data.providerNetRevenueNaira);
    const creatorShare = data.creatorShareNaira === null ? '—' : formatNaira(data.creatorShareNaira);
    const platformShare = data.platformShareNaira === null ? '—' : formatNaira(data.platformShareNaira);
    preview.innerHTML = `
        <strong>${numberValue(data.eligibleCompletionCount)} eligible ad sessions</strong>
        (${numberValue(data.eligiblePromoRewardCount)} promo rewards, ${numberValue(data.eligibleDirectUnlockCount)} direct unlocks).
        <br>Net revenue: ${escapeHtml(providerGross)} · Creator 40%: ${escapeHtml(creatorShare)} · AfriStory 60%: ${escapeHtml(platformShare)}
        <br>${numberValue(data.pendingCreatorEarningsCount)} pending creator earning records will be evaluated at reconciliation.
    `;
    if (creatorsBody) {
        creatorsBody.innerHTML = data.eligibleCreatorBreakdown?.length
            ? data.eligibleCreatorBreakdown.map(creator => `
                <tr>
                    <td>${escapeHtml(creator.creatorName)}</td>
                    <td class="num-col">${numberValue(creator.pendingEarningsCount)}</td>
                    <td class="num-col">${formatNaira(creator.pendingCreatorNaira)}</td>
                    <td class="num-col">${numberValue(creator.eligibleDirectUnlocks)}</td>
                </tr>
            `).join('')
            : '<tr><td colspan="4" class="empty-state">No creator earnings are currently pending reconciliation.</td></tr>';
    }
}

async function loadReconciliationHistory() {
    const tbody = $('#reconciliation-history-tbody');
    if (!tbody) return;
    const data = await adminApi('/reconciliation/history?limit=20');
    if (!data || !Array.isArray(data.batches) || !data.batches.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No reconciliation batches found.</td></tr>';
        return;
    }
    tbody.innerHTML = data.batches.map(batch => `
        <tr>
            <td>${escapeHtml(batch.periodLabel || batch.reference)}</td>
            <td>${new Date(batch.periodStart).toLocaleDateString()} – ${new Date(batch.periodEnd).toLocaleDateString()}</td>
            <td class="num-col">${numberValue(batch.eligibleCompletionCount)}</td>
            <td class="num-col">${formatNaira(batch.providerNetRevenueNaira)}</td>
            <td class="num-col">${formatNaira(batch.creatorShareNaira ?? Number(batch.providerNetRevenueNaira || 0) * 0.4)}</td>
            <td class="num-col">${formatNaira(batch.platformShareNaira ?? Number(batch.providerNetRevenueNaira || 0) * 0.6)}</td>
            <td class="nowrap-col">${new Date(batch.createdAt).toLocaleString()}</td>
        </tr>
    `).join('');
}

window.loadReconciliation = async function() {
    await Promise.all([loadReconciliationPreview(), loadReconciliationHistory()]);
};

window.loadUsers = async function() {
    const tbody = $('#users-tbody');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="8" class="empty-state">Loading users...</td></tr>';

    const params = new URLSearchParams({ page: String(usersPage), limit: '20' });
    const search = $('#user-search')?.value?.trim();
    const role = $('#user-role-filter')?.value;
    if (search) params.set('search', search);
    if (role) params.set('role', role);
    const data = await adminApi(`/users?${params}`);
    if (!data) {
        tbody.innerHTML = '<tr><td colspan="8" class="empty-state">Unable to load users.</td></tr>';
        return;
    }
    if (!Array.isArray(data.users) || !data.users.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="empty-state">No users found.</td></tr>';
        return;
    }

    usersTotalPages = Math.max(1, Number(data.pagination?.pages) || 1);
    const pageLabel = $('#users-page');
    if (pageLabel) pageLabel.textContent = `Page ${usersPage} of ${usersTotalPages} · ${numberValue(data.pagination?.total)} users`;
    const prev = $('#users-prev');
    const next = $('#users-next');
    if (prev) prev.disabled = usersPage <= 1;
    if (next) next.disabled = usersPage >= usersTotalPages;
    tbody.innerHTML = data.users.map(user => `
        <tr>
            <td><strong>${escapeHtml(user.profile?.displayName || user.username || 'Unknown')}</strong><br><small>@${escapeHtml(user.username || '')}</small></td>
            <td>${escapeHtml(user.email || 'No email')}</td>
            <td>
                <select data-action="change-role" data-id="${escapeHtml(user._id)}" aria-label="Change role">
                    <option value="USER" ${String(user.role).toUpperCase() === 'USER' ? 'selected' : ''}>Viewer</option>
                    <option value="CREATOR" ${String(user.role).toUpperCase() === 'CREATOR' ? 'selected' : ''}>Creator</option>
                    <option value="ADMIN" ${String(user.role).toUpperCase() === 'ADMIN' ? 'selected' : ''}>Admin</option>
                </select>
                ${String(user.role).toUpperCase() === 'CREATOR' ? `<button class="btn" style="margin-top:6px;" data-action="verify-user-creator" data-id="${escapeHtml(user._id)}" data-verified="true">Verify badge</button>` : ''}
            </td>
            <td class="num-col">${numberValue(user.wallet?.purchasedCoins)}</td>
            <td class="num-col">${numberValue(user.wallet?.promotionalCoins)}</td>
            <td class="num-col">${formatNaira(user.wallet?.creatorAvailableNaira)}</td>
            <td class="center-col"><span class="badge badge-${user.isActive ? 'active' : 'suspended'}">${user.isActive ? 'Active' : 'Suspended'}</span></td>
            <td class="action-cell">
                ${user.isActive
                    ? `<button class="btn btn-danger" data-action="toggle-user" data-id="${user._id}" data-type="suspend">Suspend</button>`
                    : `<button class="btn btn-success" data-action="toggle-user" data-id="${user._id}" data-type="unsuspend">Unsuspend</button>`
                }
            </td>
        </tr>
    `).join('');
};

window.loadCreators = async function() {
    const tbody = $('#creators-tbody');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Loading creators...</td></tr>';

    const data = await adminApi('/creators?verified=false&limit=20');
    if (!data || !data.creators || !data.creators.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No pending creator applications.</td></tr>';
        return;
    }

    tbody.innerHTML = data.creators.map(c => `
        <tr>
            <td>${escapeHtml(c.userId?.username || 'N/A')}<br><small style="color:#aaa;">${escapeHtml(c.userId?.email || '')}</small></td>
            <td><strong>${escapeHtml(c.brandName || c.penName || 'N/A')}</strong></td>
            <td style="max-width: 240px; color:#aaa;">${escapeHtml(c.bio || 'No bio provided')}</td>
            <td class="center-col"><span class="badge badge-pending">Pending Review</span></td>
            <td class="action-cell">
                <button class="btn btn-success" data-action="approve-creator" data-id="${c._id}">Approve</button>
                <button class="btn btn-danger" data-action="reject-creator" data-id="${c._id}">Reject</button>
            </td>
        </tr>
    `).join('');
};

window.loadSlides = async function() {
    const tbody = $('#image-slides-tbody');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Loading image slides...</td></tr>';

    const data = await adminApi('/banners?type=IMAGE');
    if (!data || !data.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No active image slides.</td></tr>';
        return;
    }
    tbody.innerHTML = data.map(slide => `
        <tr>
            <td><img src="${escapeHtml(getOptimizedThumbUrl(slide.mediaUrl, 160))}" loading="lazy" decoding="async" style="width: 80px; height: 45px; object-fit: cover; border-radius: 4px; border: 1px solid #444;"></td>
            <td><strong style="color:#fff;">${escapeHtml(slide.title)}</strong><br><small style="color:#aaa;">${escapeHtml(slide.description || '')}</small></td>
            <td><a href="${escapeHtml(slide.targetUrl || '#')}" target="_blank" style="color:#d4a017; text-decoration:none;">${escapeHtml(slide.buttonText || 'Link')}</a></td>
            <td class="center-col"><span class="badge badge-active">Live</span></td>
            <td><button class="btn btn-danger" data-action="delete-banner" data-id="${slide._id}" data-type="image">Delete</button></td>
        </tr>
    `).join('');
    guardAdminMedia(tbody);
};

window.loadVideoAnnouncements = async function() {
    const tbody = $('#video-slides-tbody');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Loading video announcements...</td></tr>';

    const data = await adminApi('/banners?type=VIDEO');
    if (!data || !data.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No active video announcements.</td></tr>';
        return;
    }
    tbody.innerHTML = data.map(slide => `
        <tr>
            <td><video src="${escapeHtml(slide.mediaUrl)}" preload="none" playsinline style="width: 80px; height: 45px; object-fit: cover; border-radius: 4px; border: 1px solid #444; background:#0d0d0d;" muted></video></td>
            <td><span class="badge badge-pending">${escapeHtml(slide.badgeText || 'UPDATE')}</span></td>
            <td><strong style="color:#fff;">${escapeHtml(slide.title)}</strong><br><small style="color:#aaa;">${escapeHtml(slide.description || '')}</small></td>
            <td class="center-col"><span class="badge badge-active">Live</span></td>
            <td><button class="btn btn-danger" data-action="delete-banner" data-id="${slide._id}" data-type="video">Delete</button></td>
        </tr>
    `).join('');
    guardAdminMedia(tbody);
};

window.loadReports = async function() {
    const tbody = $('#reports-tbody');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Loading reports...</td></tr>';

    const data = await adminApi('/reports?status=PENDING&limit=20');
    if (!data || !data.reports || !data.reports.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No pending reports.</td></tr>';
        return;
    }
    tbody.innerHTML = data.reports.map(r => `
        <tr>
            <td>${escapeHtml(r.reportedBy?.username || 'Unknown')}</td>
            <td><strong style="color:#fff;">${escapeHtml(r.targetType)}</strong><br><small style="color:#aaa;">ID: ${escapeHtml(r.targetId)}</small></td>
            <td>${escapeHtml(r.reason)}<br><small style="color:#aaa;">${escapeHtml(r.description || '')}</small></td>
            <td class="center-col"><span class="badge badge-pending">Action Required</span></td>
            <td class="action-cell">
                <button class="btn btn-danger" data-action="resolve-report" data-id="${r._id}" data-resolve="remove_content">Takedown</button>
                <button class="btn btn-primary" data-action="resolve-report" data-id="${r._id}" data-resolve="dismiss">Dismiss</button>
            </td>
        </tr>
    `).join('');
};

window.loadPayouts = async function() {
    const tbody = $('#payouts-tbody');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Loading withdrawal requests...</td></tr>';

    const data = await adminApi('/payouts?status=PENDING&limit=20');
    if (!data || !data.payouts || !data.payouts.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No pending payouts.</td></tr>';
        return;
    }
    tbody.innerHTML = data.payouts.map(tx => `
        <tr>
            <td>${escapeHtml(tx.userId?.email || 'N/A')}</td>
            <td class="num-col"><strong style="color:#2ecc71;">${formatNaira(tx.amount)}</strong></td>
            <td>
                ${escapeHtml(tx.metadata?.bankName || 'Wallet')}
                ${tx.metadata?.accountName ? `<br><small style="color:#ddd;">${escapeHtml(tx.metadata.accountName)}</small>` : ''}
                <br><small style="color:#aaa;">${escapeHtml(tx.metadata?.accountNumber || '')}</small>
            </td>
            <td class="center-col"><span class="badge badge-pending">Pending Transfer</span></td>
            <td class="action-cell">
                <button class="btn btn-success" data-action="process-payout" data-id="${escapeHtml(tx._id)}" data-process="approve">Approve &amp; Mark Paid</button>
                <button class="btn btn-danger" data-action="process-payout" data-id="${escapeHtml(tx._id)}" data-process="reject">Reject</button>
            </td>
        </tr>
    `).join('');
};

window.loadPayoutAccounts = async function() {
    const tbody = $('#payout-accounts-tbody');
    if (!tbody) return;
    const accounts = await adminApi('/payout-accounts');
    if (!Array.isArray(accounts) || !accounts.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No creator bank accounts on file.</td></tr>';
        return;
    }
    tbody.innerHTML = accounts.map(item => {
        const account = item.bankAccount || {};
        const status = String(account.payoutStatus || 'PENDING').toUpperCase();
        return `<tr>
            <td>${escapeHtml(item.creatorName || item.user?.username || 'Creator')}</td>
            <td>${escapeHtml(item.user?.email || 'N/A')}</td>
            <td>${escapeHtml(account.bankName || 'Not provided')}</td>
            <td>${escapeHtml(account.accountName || 'Not provided')}</td>
            <td class="nowrap-col">${escapeHtml(account.accountNumber || 'Not provided')}</td>
            <td class="center-col"><span class="badge badge-${status === 'VERIFIED' ? 'active' : status === 'REJECTED' ? 'suspended' : 'pending'}">${escapeHtml(status)}</span></td>
            <td class="action-cell">
                <button class="btn btn-success" data-action="payout-account" data-id="${escapeHtml(item.creatorId)}" data-status="VERIFIED">Verify</button>
                <button class="btn btn-danger" data-action="payout-account" data-id="${escapeHtml(item.creatorId)}" data-status="REJECTED">Reject</button>
            </td></tr>`;
    }).join('');
};

window.loadContent = async function() {
    const seriesBody = $('#series-tbody');
    const episodesBody = $('#episodes-tbody');
    if (!seriesBody || !episodesBody) return;
    const search = $('#content-search')?.value?.trim();
    const params = new URLSearchParams({ limit: '20' });
    if (search) params.set('search', search);
    const data = await adminApi(`/content?${params}`);
    if (!data) return;
    seriesBody.innerHTML = data.series?.length ? data.series.map(series => `
        <tr>
            <td>${escapeHtml(series.title)}</td>
            <td>${escapeHtml(series.creatorId?.brandName || series.creatorId?.penName || 'Unknown')}</td>
            <td class="num-col">${numberValue(series.totalViews)}</td>
            <td class="center-col">${series.isPublished ? 'Published' : 'Unpublished'}</td>
            <td class="center-col">${series.isFeatured ? 'Yes' : 'No'}</td>
            <td class="action-cell">
                <button class="btn" data-action="toggle-series-publish" data-id="${escapeHtml(series._id)}" data-published="${!series.isPublished}">${series.isPublished ? 'Unpublish' : 'Publish'}</button>
                <button class="btn" data-action="toggle-series-featured" data-id="${escapeHtml(series._id)}" data-featured="${!series.isFeatured}">${series.isFeatured ? 'Unfeature' : 'Feature'}</button>
            </td>
        </tr>`).join('') : '<tr><td colspan="6" class="empty-state">No series found.</td></tr>';
    episodesBody.innerHTML = data.episodes?.length ? data.episodes.map(episode => `
        <tr>
            <td>${escapeHtml(episode.title)}</td>
            <td>${escapeHtml(episode.seriesId?.title || 'Unknown')}<br><small>${escapeHtml(episode.seriesId?.creatorId?.brandName || episode.seriesId?.creatorId?.penName || '')}</small></td>
            <td class="num-col">${numberValue(episode.totalViews)}</td>
            <td class="num-col">${numberValue(episode.totalUnlocks)}</td>
            <td class="num-col">${numberValue(episode.coinCost)}</td>
            <td class="center-col">${episode.isPublished ? 'Published' : 'Unpublished'}</td>
            <td class="action-cell">
                <button class="btn" data-action="toggle-episode-publish" data-id="${escapeHtml(episode._id)}" data-published="${!episode.isPublished}">${episode.isPublished ? 'Unpublish' : 'Publish'}</button>
                <button class="btn btn-danger" data-action="delete-episode" data-id="${escapeHtml(episode._id)}">Delete</button>
            </td>
        </tr>`).join('') : '<tr><td colspan="7" class="empty-state">No episodes found.</td></tr>';
};

window.loadLedger = async function() {
    const tbody = $('#ledger-tbody');
    if (!tbody) return;
    const entries = await adminApi('/ledger?limit=20');
    if (!Array.isArray(entries) || !entries.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No ledger transactions found.</td></tr>';
        return;
    }
    tbody.innerHTML = entries.map(entry => {
        const statusUpper = String(entry.status || '').toUpperCase();
        const badgeClass = statusUpper === 'SUCCESS' || statusUpper === 'RECONCILED' || statusUpper === 'AVAILABLE'
            ? 'badge-active'
            : statusUpper === 'REJECTED' || statusUpper === 'FAILED'
                ? 'badge-suspended'
                : 'badge-pending';
        return `
        <tr>
            <td class="nowrap-col">${entry.createdAt ? new Date(entry.createdAt).toLocaleString() : '—'}</td>
            <td class="nowrap-col"><strong>${escapeHtml(entry.type || '')}</strong><br><small style="color:#999;">${escapeHtml(entry.source || '')}</small></td>
            <td>${escapeHtml(entry.description || '')}</td>
            <td>${escapeHtml(entry.user?.username || entry.user?.email || 'Platform')}</td>
            ${formatLedgerAmountCell(entry)}
            <td class="center-col"><span class="badge ${badgeClass}">${escapeHtml(entry.status || '')}</span></td>
        </tr>`;
    }).join('');
};

window.loadHealth = async function(force = false) {
    const now = Date.now();
    if (!force && (now - lastHealthCheckAt) < 5000) return;
    lastHealthCheckAt = now;

    const overviewHealth = $('#health-summary');
    const ledgerHealth = $('#ledger-health');
    const health = await adminApi('/health');
    if (!health) return;
    const text = `MongoDB ${health.database?.status || 'unknown'} · uptime ${Math.floor(Number(health.uptimeSeconds) / 3600)}h ${Math.floor((Number(health.uptimeSeconds) % 3600) / 60)}m · checked ${new Date(health.checkedAt).toLocaleTimeString()}`;
    if (overviewHealth) overviewHealth.textContent = text;
    if (ledgerHealth) ledgerHealth.textContent = text;
};

// ============================================================================
// GLOBAL EVENT DELEGATION (CLICKS & FORMS)
// ============================================================================
document.addEventListener('click', async event => {
    try {
        if (!(event.target instanceof Element)) return;
        // Toggle User Status
        const toggleUserBtn = event.target.closest('[data-action="toggle-user"]');
        if (toggleUserBtn) {
            const userId = toggleUserBtn.dataset.id;
            const action = toggleUserBtn.dataset.type;
            const { isConfirmed } = await Swal.fire({
                title: 'Are you sure?',
                text: `Do you want to ${action} this user?`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: `Yes, ${action}`,
                ...swalConfig
            });
            if (!isConfirmed) return;
            const res = await adminApi(`/users/${userId}/${action}`, 'PUT');
            if (res) loadUsers();
        }

        const verifyUserCreatorBtn = event.target.closest('[data-action="verify-user-creator"]');
        if (verifyUserCreatorBtn) {
            const res = await adminApi(`/users/${verifyUserCreatorBtn.dataset.id}`, 'PATCH', {
                isVerifiedCreator: verifyUserCreatorBtn.dataset.verified === 'true'
            });
            if (res) {
                invalidatePublicCaches(['creator']);
                await loadUsers();
            }
        }

        // Approve Creator
        const approveCreatorBtn = event.target.closest('[data-action="approve-creator"]');
        if (approveCreatorBtn) {
            const id = approveCreatorBtn.dataset.id;
            const { isConfirmed } = await Swal.fire({
                title: 'Approve Creator?',
                text: 'This grants them full publishing rights on AfriStory.',
                icon: 'question',
                showCancelButton: true,
                confirmButtonText: 'Yes, Approve',
                ...swalConfig
            });
            if (!isConfirmed) return;
            const res = await adminApi(`/creators/${id}/verify`, 'PUT');
            if (res) {
                invalidatePublicCaches(['creator']);
                Swal.fire({ title: 'Approved!', text: 'Creator can now upload content.', icon: 'success', ...swalConfig });
                loadCreators();
                loadDashboardStats();
            }
        }

        // Reject Creator
        const rejectCreatorBtn = event.target.closest('[data-action="reject-creator"]');
        if (rejectCreatorBtn) {
            const id = rejectCreatorBtn.dataset.id;
            const result = await Swal.fire({
                title: 'Reject Creator',
                input: 'text',
                inputLabel: 'Reason for rejection (this will be sent to the user):',
                inputPlaceholder: 'e.g. Incomplete profile details',
                showCancelButton: true,
                inputValidator: (value) => { if (!value) return 'You need to write a reason!'; },
                ...swalConfig
            });
            if (!result.isConfirmed || !result.value) return;
            const res = await adminApi(`/creators/${id}/reject`, 'PUT', { reason: result.value });
            if (res) {
                invalidatePublicCaches(['creator']);
                Swal.fire({ title: 'Rejected', text: 'Creator has been removed from the queue.', icon: 'success', ...swalConfig });
                loadCreators();
            }
        }

        // Delete Banner
        const deleteBannerBtn = event.target.closest('[data-action="delete-banner"]');
        if (deleteBannerBtn) {
            const id = deleteBannerBtn.dataset.id;
            const type = deleteBannerBtn.dataset.type;
            const { isConfirmed } = await Swal.fire({
                title: 'Remove Banner?',
                text: 'It will be permanently removed from the homepage.',
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Yes, Delete',
                ...swalConfig
            });
            if (!isConfirmed) return;
            const res = await adminApi(`/banners/${id}`, 'DELETE');
            if (res) {
                invalidatePublicCaches(['discover']);
                Swal.fire({ title: 'Deleted', text: 'Banner removed.', icon: 'success', ...swalConfig });
                type === 'image' ? loadSlides() : loadVideoAnnouncements();
            }
        }

        // Resolve Report
        const resolveReportBtn = event.target.closest('[data-action="resolve-report"]');
        if (resolveReportBtn) {
            const id = resolveReportBtn.dataset.id;
            const action = resolveReportBtn.dataset.resolve;
            const { isConfirmed } = await Swal.fire({
                title: 'Confirm Action',
                text: `Apply action: ${action.replace('_', ' ')}?`,
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Yes',
                ...swalConfig
            });
            if (!isConfirmed) return;
            const status = action === 'dismiss' ? 'DISMISSED' : 'RESOLVED';
            const res = await adminApi(`/reports/${id}/resolve`, 'PUT', { status, actionTaken: action });
            if (res) {
                invalidatePublicCaches(['series', 'episodes', 'discover', 'trending']);
                Swal.fire({ title: 'Resolved', text: 'Report processed successfully.', icon: 'success', ...swalConfig });
                loadReports();
                loadDashboardStats();
            }
        }

        // Process Payout
        const processPayoutBtn = event.target.closest('[data-action="process-payout"]');
        if (processPayoutBtn) {
            const id = processPayoutBtn.dataset.id;
            const action = processPayoutBtn.dataset.process;
            const isApprove = action === 'approve';
            const result = await Swal.fire({
                title: isApprove ? 'Mark as Paid' : 'Decline Payout',
                input: 'text',
                inputLabel: isApprove ? 'Enter bank transaction reference:' : 'Enter reason for rejection:',
                showCancelButton: true,
                inputValidator: (value) => { if (!value) return 'This field is required!'; },
                ...swalConfig
            });
            if (!result.isConfirmed || !result.value) return;
            const res = await adminApi(`/payouts/${id}`, 'PATCH', {
                action: isApprove ? 'APPROVE' : 'REJECT',
                ...(isApprove ? { payoutReference: result.value } : { reason: result.value })
            });
            if (res) {
                Swal.fire({ title: 'Success', text: isApprove ? 'Payout marked paid.' : 'Payout rejected.', icon: 'success', ...swalConfig });
                await Promise.all([loadPayouts(), loadDashboardStats()]);
            }
        }

        const payoutAccountBtn = event.target.closest('[data-action="payout-account"]');
        if (payoutAccountBtn) {
            const status = payoutAccountBtn.dataset.status;
            const result = await Swal.fire({
                title: `${status === 'VERIFIED' ? 'Verify' : 'Reject'} payout account?`,
                input: status === 'REJECTED' ? 'text' : undefined,
                inputLabel: status === 'REJECTED' ? 'Reason (optional)' : undefined,
                showCancelButton: true,
                ...swalConfig
            });
            if (!result.isConfirmed) return;
            const res = await adminApi(`/creators/${payoutAccountBtn.dataset.id}/payout-account`, 'PATCH', {
                status,
                reason: result.value || ''
            });
            if (res) await loadPayoutAccounts();
        }

        const seriesPublishBtn = event.target.closest('[data-action="toggle-series-publish"]');
        const seriesFeaturedBtn = event.target.closest('[data-action="toggle-series-featured"]');
        if (seriesPublishBtn || seriesFeaturedBtn) {
            const button = seriesPublishBtn || seriesFeaturedBtn;
            const field = seriesPublishBtn ? 'isPublished' : 'isFeatured';
            const value = button.dataset[seriesPublishBtn ? 'published' : 'featured'] === 'true';
            const res = await adminApi(`/series/${button.dataset.id}`, 'PATCH', { [field]: value });
            if (res) {
                invalidatePublicCaches(['series', 'discover', 'trending']);
                await loadContent();
            }
        }

        const episodePublishBtn = event.target.closest('[data-action="toggle-episode-publish"]');
        if (episodePublishBtn) {
            const res = await adminApi(`/episodes/${episodePublishBtn.dataset.id}`, 'PATCH', {
                isPublished: episodePublishBtn.dataset.published === 'true'
            });
            if (res) {
                invalidatePublicCaches(['episodes', 'series', 'discover', 'trending']);
                await loadContent();
            }
        }

        const deleteEpisodeBtn = event.target.closest('[data-action="delete-episode"]');
        if (deleteEpisodeBtn) {
            const confirmation = await Swal.fire({
                title: 'Delete episode permanently?',
                text: 'This action cannot be undone.',
                icon: 'warning',
                showCancelButton: true,
                confirmButtonText: 'Delete episode',
                ...swalConfig
            });
            if (!confirmation.isConfirmed) return;
            const res = await adminApi(`/episodes/${deleteEpisodeBtn.dataset.id}`, 'DELETE');
            if (res) {
                invalidatePublicCaches(['episodes', 'series', 'discover', 'trending']);
                await loadContent();
            }
        }
    } catch (e) {
        console.error('Click Handler Error:', e);
    }
});

document.addEventListener('change', async event => {
    if (!(event.target instanceof Element)) return;
    const roleSelect = event.target.closest('[data-action="change-role"]');
    if (roleSelect) {
        const res = await adminApi(`/users/${roleSelect.dataset.id}`, 'PATCH', { role: roleSelect.value });
        if (res) await loadUsers();
    }
});

document.addEventListener('submit', async event => {
    if (!(event.target instanceof HTMLFormElement)) return;
    if (event.target.id === 'live-reconciliation-form') {
        await reconcileAdRevenue(event);
        return;
    }
    // Handle Image Banner Upload
    if (event.target.id === 'image-slide-form') {
        event.preventDefault();
        const form = event.target;
        const btn = form.querySelector('button');
        if (!btn) {
            console.error('Image upload button is missing.');
            return;
        }
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Uploading Image...';

        try {
            const fileInput = form.querySelector('[name="imageFile"]');
            if (!fileInput || !fileInput.files[0]) throw new Error('Please select an image file.');

            const mediaUrl = await uploadToCloudinary(fileInput.files[0], 'image');

            btn.textContent = 'Saving...';
            const res = await adminApi('/banners', 'POST', {
                title: form.title.value,
                description: form.description.value,
                buttonText: form.buttonText.value,
                targetUrl: form.targetUrl.value,
                mediaUrl: mediaUrl,
                mediaType: 'IMAGE',
                category: 'PROMO_IMAGE'
            });

            if (res) {
                invalidatePublicCaches(['discover']);
                Swal.fire({ title: 'Success', text: 'Image banner added to homepage', icon: 'success', ...swalConfig });
                form.reset();
                loadSlides();
            }
        } catch (err) {
            Swal.fire({ title: 'Error', text: err.message, icon: 'error', ...swalConfig });
        } finally {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    }

    // Handle Video Announcement Upload
    if (event.target.id === 'video-slide-form') {
        event.preventDefault();
        const form = event.target;
        const btn = form.querySelector('button');
        if (!btn) {
            console.error('Video upload button is missing.');
            return;
        }
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Uploading Video...';

        try {
            const fileInput = form.querySelector('[name="videoFile"]');
            if (!fileInput || !fileInput.files[0]) throw new Error('Please select a video file.');

            const mediaUrl = await uploadToCloudinary(fileInput.files[0], 'video');

            btn.textContent = 'Saving...';
            const res = await adminApi('/banners', 'POST', {
                title: form.title.value,
                description: form.description.value,
                badgeText: form.badgeText.value,
                mediaUrl: mediaUrl,
                mediaType: 'VIDEO',
                category: 'PROMO_VIDEO'
            });

            if (res) {
                invalidatePublicCaches(['discover']);
                Swal.fire({ title: 'Success', text: 'Video announcement added', icon: 'success', ...swalConfig });
                form.reset();
                loadVideoAnnouncements();
            }
        } catch (err) {
            Swal.fire({ title: 'Error', text: err.message, icon: 'error', ...swalConfig });
        } finally {
            btn.disabled = false;
            btn.textContent = originalText;
        }
    }
});

// ============================================================================
// BOOT
// ============================================================================
document.addEventListener('DOMContentLoaded', async () => {
    window.AfriStoryDataController?.init?.();
    window.AfriStoryDataMonitor?.init?.();

    try {
        const response = await fetch('/api/auth/me', {
            credentials: 'include',
            headers: getAuthHeaders(false)
        });
        if (!response.ok) throw new Error('Not logged in');
        const data = await response.json();
        const user = data.data || data.user || data;
        if (!user || !(user.isAdmin === true || String(user.role || '').toLowerCase() === 'admin')) {
            throw new Error('Not an admin');
        }
    } catch (error) {
        window.location.replace('/');
        return;
    }

    const loader = $('#page-loader');
    if (loader) loader.style.display = 'none';
    await loadDashboardStats();
    $('#refresh-live-data')?.addEventListener('click', async () => {
        await Promise.all([loadDashboardStats(), loadLedger(), loadReconciliation()]);
    });
    $('#save-financial-config')?.addEventListener('click', saveFinancialConfig);
    $('#ad-revenue-reconcile-form')?.addEventListener('submit', reconcileAdRevenue);
    $('#preview-reconciliation')?.addEventListener('click', loadReconciliationPreview);
    $('#user-search')?.addEventListener('input', () => {
        clearTimeout(userSearchTimer);
        userSearchTimer = setTimeout(() => {
            usersPage = 1;
            loadUsers();
        }, 300);
    });
    $('#user-role-filter')?.addEventListener('change', () => {
        usersPage = 1;
        loadUsers();
    });
    $('#users-prev')?.addEventListener('click', () => {
        usersPage = Math.max(1, usersPage - 1);
        loadUsers();
    });
    $('#users-next')?.addEventListener('click', () => {
        usersPage = Math.min(usersTotalPages, usersPage + 1);
        loadUsers();
    });
    $('#content-search')?.addEventListener('input', () => {
        clearTimeout(contentSearchTimer);
        contentSearchTimer = setTimeout(loadContent, 300);
    });
});
