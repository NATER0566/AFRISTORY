/* ============================================================================ */
/* ULTRA LOW-DATA CORE BRIDGE HELPERS */
/* ============================================================================ */
function getDataController() {
    return window.AfriStoryDataController || window.AfristoryDataController || null;
}

function getRequestManager() {
    return window.AfriStoryRequestManager || window.AfristoryRequestManager || null;
}

function getCacheManager() {
    return window.AfriStoryCacheManager || window.AfristoryCacheManager || null;
}

function getOptimizedAssetUrl(rawUrl, options = {}) {
    if (!rawUrl) return '';
    const dc = getDataController();
    if (dc && typeof dc.getOptimizedImageUrl === 'function') {
        return dc.getOptimizedImageUrl(rawUrl, options);
    }
    return typeof image === 'function' ? image(rawUrl) : rawUrl;
}

function applyLowDataMediaGuard(container) {
    if (!container) return;
    const dc = getDataController();
    if (dc && typeof dc.guardMediaElement === 'function') {
        dc.guardMediaElement(container);
    }
}

function invalidateContentCaches(prefixes = ['series', 'episodes', 'discover', 'trending', 'creator']) {
    const cm = getCacheManager();
    if (!cm) return;
    prefixes.forEach((prefix) => {
        if (typeof cm.invalidateByPrefix === 'function') {
            cm.invalidateByPrefix(prefix).catch(() => {});
        }
    });
}

function syncServiceWorkerDataMode() {
    try {
        const dc = getDataController();
        const mode = dc?.getProfile?.() || dc?.getCurrentProfile?.() || dc?.getMode?.() || dc?.profile || 'ultra';
        if (navigator.serviceWorker?.controller) {
            navigator.serviceWorker.controller.postMessage({
                type: 'SET_DATA_MODE',
                mode
            });
        }
    } catch (e) {}
}

/* ============================================================================ */
/* PAYOUT SETUP STATUS & VERIFICATION BADGE SYNC */
/* ============================================================================ */
function hasVerifiedPayoutDetails(source = null) {
    const candidates = [
        source,
        source?.payout,
        source?.payoutDetails,
        source?.bankDetails,
        source?.bankAccount,
        state.user?.payoutDetails,
        state.user?.bankDetails,
        state.wallet?.payoutDetails
    ].filter(Boolean);

    return candidates.some(item => {
        if (item.payoutVerified === true || item.isPayoutVerified === true || item.verified === true) return true;
        const status = String(item.payoutStatus || item.status || '').toUpperCase();
        if (status) return ['VERIFIED', 'ACTIVE', 'APPROVED', 'READY'].includes(status);
        const accountNum = String(item.accountNumber || item.bankAccountNumber || '').trim();
        const bankCode = String(item.bankCode || item.bankName || '').trim();
        return accountNum.length >= 6 && bankCode.length >= 2;
    });
}

function syncPayoutStatusBadge(source = null) {
    const isVerified = hasVerifiedPayoutDetails(source);
    $$('#payout-setup-status-badge, [data-payout-status-badge]').forEach(badge => {
        badge.classList.toggle('is-verified', isVerified);
        badge.textContent = isVerified ? 'Verified' : 'Action Required';
    });
    return isVerified;
}

/* ============================================================================ */
/* CREATOR APPROVAL FLOW & LIVE STUDIO SYNC */
/* ============================================================================ */
async function handleCreatorSubmit(event) {
    event.preventDefault();
    const form = event.target;
    const brandName = form.brandName.value.trim();
    const bio = form.bio.value.trim();
    const terms = form.terms.checked;
    const submitBtn = form.querySelector('button[type="submit"]');

    if (!terms) return toast('You must agree to the Creator Guidelines', 'error');
    if (!brandName) return toast('Creator Name is required', 'error');
    if (!bio) return toast('Content description is required', 'error');

    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting Application...';
    }

    try {
        await api('/creators/become-creator', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ brandName, bio })
        });

        toast('Application submitted for review!', 'success');
        await loadCreator();
    } catch (error) {
        toast(error.message, 'error');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Submit Creator Application';
        }
    }
}

function getCreatorWelcomeStorageKey(creator) {
    const id = creator?._id || state.user?._id || 'me';
    return `afrostory_creator_welcome_seen_${id}`;
}

window.dismissCreatorWelcomeCard = function dismissCreatorWelcomeCard(storageKey) {
    try {
        if (storageKey) localStorage.setItem(storageKey, 'true');
    } catch (e) {}
    document.getElementById('creator-welcome-screen')?.remove();
};

let payoutCheckInFlight = null;

async function loadCreator(preferredSeriesId = null) {
    try {
        const dashboard = $('#creator-dashboard');
        const onboarding = $('#creator-onboarding');
        const pending = $('#creator-pending');

        if (!dashboard || !onboarding || !pending) return;

        const creator = await api('/creators/me/profile');
        const welcomeStorageKey = getCreatorWelcomeStorageKey(creator);

        if (creator && creator.applicationStatus === 'REJECTED') {
            try { localStorage.removeItem(welcomeStorageKey); } catch (e) {}
            document.getElementById('creator-welcome-screen')?.remove();
            dashboard.classList.add('hidden');
            pending.classList.add('hidden');
            onboarding.classList.remove('hidden');

            injectCreatorForm(creator.brandName, creator.rejectionReason);
            return;
        }

        if (creator && creator.applicationStatus === 'PENDING') {
            try { localStorage.removeItem(welcomeStorageKey); } catch (e) {}
            document.getElementById('creator-welcome-screen')?.remove();
            document.getElementById('creator-dashboard')?.classList.add('hidden');
            onboarding.classList.add('hidden');
            pending.classList.remove('hidden');
            return;
        }

        if (creator && (creator.applicationStatus === 'APPROVED' || creator.isVerified === true)) {
            onboarding.classList.add('hidden');
            pending.classList.add('hidden');
            dashboard.classList.remove('hidden');
            state.profile = null;

            if (!syncPayoutStatusBadge(creator) && !payoutCheckInFlight) {
                payoutCheckInFlight = api('/creators/me/payout')
                    .then(payoutRes => {
                        if (payoutRes) syncPayoutStatusBadge(payoutRes.payout || payoutRes);
                    })
                    .catch(() => {})
                    .finally(() => {
                        payoutCheckInFlight = null;
                    });
            }

            let hasSeenWelcome = false;
            try {
                hasSeenWelcome = localStorage.getItem(welcomeStorageKey) === 'true';
            } catch (e) {}

            if (!hasSeenWelcome) {
                let welcomeScreen = $('#creator-welcome-screen');
                if (!welcomeScreen) {
                    const approverMessage =
                        creator.approvalMessage ||
                        creator.reviewNote ||
                        creator.adminNote ||
                        creator.statusMessage ||
                        'Your creator account has been successfully approved! You now have full access to upload your stories, connect with fans, and monetize your content on AfroStory.';

                    welcomeScreen = document.createElement('div');
                    welcomeScreen.id = 'creator-welcome-screen';
                    welcomeScreen.style.cssText = 'position: relative; width: 100%; height: auto; min-height: 0; background: linear-gradient(135deg, rgba(212, 160, 23, 0.14), #161616); padding: 22px 20px; text-align: center; border-radius: 12px; border: 1px solid rgba(212, 160, 23, 0.45); margin-bottom: 20px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);';
                    welcomeScreen.innerHTML = `
                        <div style="font-size: 34px; line-height: 1; margin-bottom: 10px;">🎉</div>
                        <h2 style="color: #ffd24c; font-size: 22px; font-weight: 800; font-family: 'Space Grotesk', sans-serif; margin: 0 0 8px;">Congratulations!</h2>
                        <p style="color: #e5e5e5; font-size: 14px; max-width: 520px; line-height: 1.55; margin: 0 auto 16px;">${esc(approverMessage)}</p>
                        <button type="button" class="button button-primary" style="padding: 11px 22px; font-size: 14px;" onclick="window.dismissCreatorWelcomeCard('${esc(welcomeStorageKey)}')">Start Uploading Content</button>
                    `;
                    dashboard.prepend(welcomeScreen);
                }
            } else {
                document.getElementById('creator-welcome-screen')?.remove();
            }

            const series = await api(`/creators/${creator._id}/series?limit=20`) || {};
            const seriesList = series.series || [];
            state.creatorSeries = seriesList;

            const statsContainer = $('#creator-stats');
            if (statsContainer) {
                statsContainer.innerHTML = [
                    ['TOTAL VIEWS', creator.totalViews, '', `${Number(creator.uniqueViewers || 0).toLocaleString()} unique · ${Number(creator.returningViewers || 0).toLocaleString()} returning`],
                    ['TOTAL EARNINGS', creator.totalEarnings, '', ''],
                    ['FOLLOWERS', creator.totalFollowers, 'data-action="view-followers" style="cursor:pointer; text-decoration: underline; text-decoration-color: #d4a017;" title="Click to view and follow back"', ''],
                    ['SERIES', seriesList.length, '', 'Published series']
                ].map(([label, value, attributes, detail]) => {
                    const formattedValue = label === 'TOTAL EARNINGS'
                        ? `₦${Number(value || 0).toFixed(2)}`
                        : Number(value || 0).toLocaleString();
                    return `<div class="stat-card" ${attributes}><span class="eyebrow">${label}</span><strong>${formattedValue}</strong>${detail ? `<small class="creator-stat-detail">${detail}</small>` : ''}</div>`;
                }).join('');
            }

            const seriesGrid = $('#my-series-grid');
            if (seriesGrid) {
                seriesGrid.innerHTML = seriesList.map(item => card(item, { showCreatorControls: true })).join('') || '<p>Create your first series.</p>';
                initializeSeriesCoverImages(seriesGrid);
                applyLowDataMediaGuard(seriesGrid);
            }

            syncUploadSeriesDropdown(seriesList, preferredSeriesId);
            renderSeriesArchiveDrawer(seriesList);

            emitAppEvent('afristory:creator-updated', { creator, seriesCount: seriesList.length });
        }
    } catch (error) {
        const dashboard = $('#creator-dashboard');
        const onboarding = $('#creator-onboarding');
        const pending = $('#creator-pending');

        if (dashboard) dashboard.classList.add('hidden');
        if (pending) pending.classList.add('hidden');
        if (onboarding) {
            onboarding.classList.remove('hidden');
            injectCreatorForm();
        }
    }
}

function injectCreatorForm(existingBrandName = '', rejectionReason = '') {
    const onboarding = $('#creator-onboarding');
    if (!onboarding) return;

    let alertHtml = '';
    if (rejectionReason) {
        alertHtml = `
            <div style="background: rgba(231, 76, 60, 0.1); border: 1px solid #e74c3c; color: #e74c3c; padding: 15px; border-radius: 8px; margin-bottom: 24px; text-align: left;">
                <strong style="display:block; margin-bottom:5px; font-size:15px;">Application Update Required</strong>
                <span style="font-size:14px; line-height:1.4;">${esc(rejectionReason)}</span>
            </div>
        `;
    }

    const prefillName = existingBrandName || state.user?.profile?.displayName || state.user?.username || '';

    onboarding.innerHTML = `
        <p class="eyebrow">SHARE YOUR VOICE</p>
        <h2 style="margin-bottom:10px;">Become a creator</h2>
        <p style="color: #999; margin-bottom: 24px;">Join AfroStory to share your original African stories with the world.</p>

        ${alertHtml}

        <form id="become-creator-form" class="stack-form" style="text-align: left;">
            <div class="form-group" style="margin-bottom:16px;">
                <label style="display:block; color:#ccc; margin-bottom:6px; font-size:13px; font-weight:600;">Creator Name</label>
                <input name="brandName" required maxlength="100" placeholder="The name displayed on your stories..." value="${esc(prefillName)}" style="width:100%; padding:12px; background:#111; border:1px solid #444; color:#fff; border-radius:6px;">
            </div>

            <div class="form-group" style="margin-bottom:20px;">
                <label style="display:block; color:#ccc; margin-bottom:6px; font-size:13px; font-weight:600;">Brief Description of Your Content</label>
                <textarea name="bio" required maxlength="500" rows="3" placeholder="e.g. I create short serialized Tiv stories based on village life, culture, and traditional experiences." style="width:100%; padding:12px; background:#111; border:1px solid #444; color:#fff; border-radius:6px; font-family:inherit;"></textarea>
            </div>

            <label style="display:flex; gap:12px; align-items:flex-start; cursor:pointer; margin-bottom:24px;">
                <input type="checkbox" name="terms" required style="margin-top:4px; width:18px; height:18px; accent-color:#d4a017;">
                <span style="color:#999; font-size:13px; line-height:1.5;">I agree to AfroStory's Creator Guidelines. I confirm that I will only upload original content or content I have the legal right to use.</span>
            </label>

            <button class="button button-primary" type="submit" style="width: 100%; padding:14px; font-size:15px;">Submit Creator Application</button>
        </form>
    `;

    $('#become-creator-form')?.addEventListener('submit', handleCreatorSubmit);
}

/* ============================================================================ */
/* DIRECT CLOUD UPLOAD WITH CIRCULAR PROGRESS RING & AUTO-REFRESH SYNC */
/* ============================================================================ */
function emitUploadLifecycle(eventName, detail = {}) {
    emitAppEvent(eventName, detail);
}

function getLocalVideoMetadata(file) {
    return new Promise((resolve) => {
        if (!file || !file.type?.startsWith('video/')) return resolve({ duration: 0, width: 0, height: 0 });
        const tempVideo = document.createElement('video');
        tempVideo.preload = 'metadata';
        tempVideo.muted = true;
        const objectUrl = URL.createObjectURL(file);
        const cleanup = () => {
            try {
                tempVideo.pause();
                tempVideo.removeAttribute('src');
                tempVideo.load();
                URL.revokeObjectURL(objectUrl);
            } catch (e) {}
            tempVideo.remove();
        };
        tempVideo.onloadedmetadata = () => {
            const meta = {
                duration: Number.isFinite(tempVideo.duration) ? Math.round(tempVideo.duration) : 0,
                width: tempVideo.videoWidth || 0,
                height: tempVideo.videoHeight || 0
            };
            cleanup();
            resolve(meta);
        };
        tempVideo.onerror = () => {
            cleanup();
            resolve({ duration: 0, width: 0, height: 0 });
        };
        tempVideo.src = objectUrl;
    });
}

function normalizePlayableVideoUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    if (rawUrl.includes('cloudinary.com') && /\.(mov|mkv|avi|webm)(\?.*)?$/i.test(rawUrl)) {
        return rawUrl.replace(/\.(mov|mkv|avi|webm)(\?.*)?$/i, '.mp4$2');
    }
    return rawUrl;
}

const UPLOAD_RING_RADIUS = 24;
const UPLOAD_RING_CIRCUMFERENCE = 2 * Math.PI * UPLOAD_RING_RADIUS;
const LARGE_RING_CIRCUMFERENCE = 2 * Math.PI * 52;

function ensureUploadTelemetryUI(form, prefix) {
    if (!form) return null;
    let box = form.querySelector(`#${prefix}-telemetry-box`);
    if (!box) {
        const submitBtn = form.querySelector('button[type="submit"]');
        box = document.createElement('div');
        box.id = `${prefix}-telemetry-box`;
        box.className = 'hidden';
        box.style.cssText = 'margin: 14px 0; padding: 14px; background: rgba(20, 20, 20, 0.92); backdrop-filter: blur(10px); border: 1px solid rgba(212, 160, 23, 0.35); border-radius: 12px; text-align: left;';
        box.innerHTML = `
            <div id="${prefix}-file-details" style="font-size: 12px; color: #bbb; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;"></div>
            <div id="${prefix}-progress-wrap" class="hidden" style="display: flex; align-items: center; gap: 14px;">
                <div style="position: relative; width: 60px; height: 60px; flex-shrink: 0; display: flex; align-items: center; justify-content: center;">
                    <svg viewBox="0 0 60 60" width="60" height="60" style="transform: rotate(-90deg);">
                        <circle cx="30" cy="30" r="${UPLOAD_RING_RADIUS}" stroke="#262626" stroke-width="5" fill="none"></circle>
                        <circle id="${prefix}-ring-circle" cx="30" cy="30" r="${UPLOAD_RING_RADIUS}" stroke="#d4a017" stroke-width="5" stroke-linecap="round" fill="none" stroke-dasharray="${UPLOAD_RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${UPLOAD_RING_CIRCUMFERENCE.toFixed(2)}" style="transition: stroke-dashoffset 0.2s ease, stroke 0.25s ease;"></circle>
                    </svg>
                    <strong id="${prefix}-percent-text" style="position: absolute; font-size: 12px; font-weight: 800; color: #ffd24c;">0%</strong>
                </div>
                <div style="flex: 1; min-width: 0;">
                    <div id="${prefix}-stage-text" style="font-size: 13px; color: #f5f5f5; font-weight: 700; margin-bottom: 6px;">Preparing upload...</div>
                    <div style="width: 100%; height: 6px; background: #262626; border-radius: 999px; overflow: hidden; margin-bottom: 6px;">
                        <div id="${prefix}-progress-bar" style="width: 0%; height: 100%; background: linear-gradient(90deg, #b8860b, #d4a017, #f1c40f); border-radius: 999px; transition: width 0.2s ease;"></div>
                    </div>
                    <div id="${prefix}-transfer-stats" style="font-size: 11px; color: #999; display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                        <span id="${prefix}-bytes-text">0 MB / 0 MB</span>
                        <span id="${prefix}-speed-text">Calculating speed...</span>
                    </div>
                </div>
            </div>
        `;
        if (submitBtn?.parentNode) {
            submitBtn.parentNode.insertBefore(box, submitBtn);
        } else {
            form.appendChild(box);
        }
    }

    return {
        box,
        fileDetails: box.querySelector(`#${prefix}-file-details`),
        progressWrap: box.querySelector(`#${prefix}-progress-wrap`),
        ringCircle: box.querySelector(`#${prefix}-ring-circle`),
        stageText: box.querySelector(`#${prefix}-stage-text`),
        percentText: box.querySelector(`#${prefix}-percent-text`),
        progressBar: box.querySelector(`#${prefix}-progress-bar`),
        bytesText: box.querySelector(`#${prefix}-bytes-text`),
        speedText: box.querySelector(`#${prefix}-speed-text`)
    };
}

function syncNativeAppHtmlRings(form, clampedPercent, stage, isError, isSuccess) {
    try {
        if (window.AfriStoryUploadUI) {
            if (isError || isSuccess) {
                window.AfriStoryUploadUI.finish?.(!isError, stage || (isError ? 'Upload failed' : 'Upload complete'));
            } else {
                window.AfriStoryUploadUI.progress?.(clampedPercent, stage);
            }
        }
    } catch (e) {}

    const roundFill = $('#round-progress-fill');
    const roundPct = $('#round-progress-pct');
    const roundTag = $('#round-progress-tag');
    const stageTitle = $('#upload-stage-title');
    const pill = $('#bg-upload-pill');
    const pillPct = $('#pill-ring-pct');

    if (roundFill) {
        roundFill.style.strokeDasharray = `${LARGE_RING_CIRCUMFERENCE.toFixed(2)}`;
        roundFill.style.strokeDashoffset = `${(LARGE_RING_CIRCUMFERENCE * (1 - clampedPercent / 100)).toFixed(2)}`;
        roundFill.classList.toggle('is-complete', isSuccess);
        if (isError) roundFill.style.stroke = '#ff5c4d';
    }
    if (roundPct) roundPct.textContent = `${clampedPercent}%`;
    if (roundTag) roundTag.textContent = isError ? 'Failed' : (isSuccess ? 'Live' : 'Uploading');
    if (stageTitle && stage) stageTitle.textContent = stage;
    if (pillPct) pillPct.textContent = `${clampedPercent}%`;
    if (pill && !isError && !isSuccess && clampedPercent > 0 && clampedPercent < 100) {
        pill.classList.remove('hidden');
    } else if (pill && (isError || isSuccess)) {
        setTimeout(() => pill.classList.add('hidden'), 1500);
    }

    if (!form) return;
    const modal = form.closest('.modal, .modal-root') || form;
    const ringContainer = modal.querySelector('[data-upload-ring], #upload-progress-ring, #upload-progress-container');
    if (ringContainer) ringContainer.classList.remove('hidden');

    const ringStrokeColor = isError ? '#e74c3c' : (isSuccess ? '#2ecc71' : '#d4a017');
    modal.querySelectorAll('circle[data-ring-progress], .upload-ring-progress, #upload-ring-circle').forEach(circle => {
        const r = Number(circle.getAttribute('r')) || UPLOAD_RING_RADIUS;
        const circ = 2 * Math.PI * r;
        circle.style.strokeDasharray = `${circ.toFixed(2)}`;
        circle.style.strokeDashoffset = `${(circ * (1 - clampedPercent / 100)).toFixed(2)}`;
        circle.style.stroke = ringStrokeColor;
    });

    modal.querySelectorAll('[data-upload-percent], #upload-ring-percent').forEach(el => {
        el.textContent = `${clampedPercent}%`;
    });

    if (stage) {
        modal.querySelectorAll('[data-upload-stage], #upload-ring-stage').forEach(el => {
            el.textContent = stage;
        });
    }
}

function updateUploadTelemetry(ui, { percent = 0, stage = '', bytesText = '', speedText = '', isError = false, isSuccess = false } = {}) {
    if (!ui) return;
    ui.box?.classList.remove('hidden');
    ui.progressWrap?.classList.remove('hidden');
    if (ui.progressWrap) ui.progressWrap.style.display = 'flex';

    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    const activeColor = isError ? '#e74c3c' : (isSuccess ? '#2ecc71' : '#d4a017');

    if (ui.percentText) {
        ui.percentText.textContent = `${clamped}%`;
        ui.percentText.style.color = isError ? '#e74c3c' : (isSuccess ? '#2ecc71' : '#ffd24c');
    }

    if (ui.ringCircle) {
        const offset = UPLOAD_RING_CIRCUMFERENCE * (1 - clamped / 100);
        ui.ringCircle.style.strokeDashoffset = `${offset.toFixed(2)}`;
        ui.ringCircle.style.stroke = activeColor;
    }

    if (ui.progressBar) {
        ui.progressBar.style.width = `${clamped}%`;
        ui.progressBar.style.background = isError
            ? '#e74c3c'
            : (isSuccess ? '#2ecc71' : 'linear-gradient(90deg, #b8860b, #d4a017, #f1c40f)');
    }

    if (stage && ui.stageText) ui.stageText.textContent = stage;
    if (bytesText !== undefined && ui.bytesText) ui.bytesText.textContent = bytesText;
    if (speedText !== undefined && ui.speedText) ui.speedText.textContent = speedText;

    syncNativeAppHtmlRings(ui.box?.closest('form'), clamped, stage, isError, isSuccess);
}

function resetUploadTelemetry(form, prefix) {
    if (!form) return;
    delete form.dataset.uploading;
    const box = form.querySelector(`#${prefix}-telemetry-box`);
    if (box) {
        box.classList.add('hidden');
        const progressWrap = box.querySelector(`#${prefix}-progress-wrap`);
        if (progressWrap) progressWrap.classList.add('hidden');
        const fileDetails = box.querySelector(`#${prefix}-file-details`);
        if (fileDetails) fileDetails.innerHTML = '';
        const ringCircle = box.querySelector(`#${prefix}-ring-circle`);
        if (ringCircle) ringCircle.style.strokeDashoffset = `${UPLOAD_RING_CIRCUMFERENCE.toFixed(2)}`;
    }
    const modal = form.closest('.modal, .modal-root') || form;
    const ringContainer = modal.querySelector('[data-upload-ring], #upload-progress-ring, #upload-progress-container');
    if (ringContainer) ringContainer.classList.add('hidden');
    $('#upload-progress-stage')?.classList.add('hidden');
    $('#bg-upload-pill')?.classList.add('hidden');
}

async function bindFileSelectionPreviews() {
    const seriesCoverInput = $('#series-form input[name="cover"]');
    if (seriesCoverInput && !seriesCoverInput.dataset.previewBound) {
        seriesCoverInput.dataset.previewBound = 'true';
        seriesCoverInput.addEventListener('change', () => {
            const file = seriesCoverInput.files?.[0];
            const form = $('#series-form');
            const ui = ensureUploadTelemetryUI(form, 'series');
            if (!ui) return;
            if (!file) {
                resetUploadTelemetry(form, 'series');
                return;
            }
            ui.box.classList.remove('hidden');
            ui.progressWrap.classList.add('hidden');
            if (ui.fileDetails) ui.fileDetails.innerHTML = `<span>🖼 <strong>${esc(file.name)}</strong></span><span style="color:#d4a017; font-weight:600;">${formatFileSize(file.size)}</span>`;
        });
    }

    const episodeVideoInput = $('#upload-form input[name="video"]');
    if (episodeVideoInput && !episodeVideoInput.dataset.previewBound) {
        episodeVideoInput.dataset.previewBound = 'true';
        episodeVideoInput.addEventListener('change', async () => {
            const file = episodeVideoInput.files?.[0];
            const form = $('#upload-form');
            const ui = ensureUploadTelemetryUI(form, 'episode');
            if (!ui) return;
            if (!file) {
                resetUploadTelemetry(form, 'episode');
                return;
            }
            ui.box.classList.remove('hidden');
            ui.progressWrap.classList.add('hidden');
            if (ui.fileDetails) ui.fileDetails.innerHTML = `<span>🎬 <strong>${esc(file.name)}</strong></span><span style="color:#d4a017; font-weight:600;">${formatFileSize(file.size)} · Reading duration...</span>`;

            const meta = await getLocalVideoMetadata(file);
            form.dataset.localDuration = String(meta.duration || 0);
            const extraBits = [formatFileSize(file.size)];
            if (meta.duration > 0) extraBits.push(formatDurationSeconds(meta.duration));
            if (meta.width > 0 && meta.height > 0) extraBits.push(`${meta.width}×${meta.height}`);
            if (ui.fileDetails) ui.fileDetails.innerHTML = `<span>🎬 <strong>${esc(file.name)}</strong></span><span style="color:#d4a017; font-weight:600;">${extraBits.join(' · ')}</span>`;
        });
    }
}

async function uploadAsset(path, file, onProgress = null) {
    const isVideo = path.includes('video');
    if (typeof onProgress === 'function') {
        onProgress({ percent: 2, stage: 'Step 1/3 · Securing cloud upload...', loaded: 0, total: file.size, speedBps: 0, etaSeconds: null });
    }

    const signRes = await api(`/upload/sign?type=${isVideo ? 'video' : 'image'}`);
    const cloudName = signRes?.cloudName || signRes?.cloud_name;
    const apiKey = signRes?.apiKey || signRes?.api_key;

    if (!signRes || !signRes.signature || !cloudName || !apiKey) {
        throw new Error('Failed to secure upload connection');
    }

    const resourceType = isVideo ? 'video' : 'image';
    const cloudinaryUrl = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/upload`;

    const formData = new FormData();
    formData.append('file', file);
    formData.append('api_key', apiKey);
    formData.append('timestamp', signRes.timestamp);
    formData.append('signature', signRes.signature);
    if (signRes.folder) formData.append('folder', signRes.folder);
    if (signRes.uploadPreset || signRes.upload_preset) {
        formData.append('upload_preset', signRes.uploadPreset || signRes.upload_preset);
    }
    if (signRes.publicId || signRes.public_id) {
        formData.append('public_id', signRes.publicId || signRes.public_id);
    }

    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const startedAt = performance.now();

        xhr.open('POST', cloudinaryUrl, true);
        xhr.withCredentials = false;
        xhr.timeout = 10 * 60 * 1000;

        xhr.upload.onprogress = (event) => {
            if (!event.lengthComputable || typeof onProgress !== 'function') return;
            const rawRatio = event.total > 0 ? (event.loaded / event.total) : 0;
            const mappedPercent = Math.min(88, Math.max(5, Math.round(5 + rawRatio * 83)));
            const elapsedSec = Math.max(0.25, (performance.now() - startedAt) / 1000);
            const speedBps = event.loaded / elapsedSec;
            const remainingBytes = Math.max(0, event.total - event.loaded);
            const etaSeconds = speedBps > 0 ? Math.ceil(remainingBytes / speedBps) : null;

            onProgress({
                percent: mappedPercent,
                rawPercent: Math.round(rawRatio * 100),
                stage: `Step 2/3 · Uploading ${isVideo ? 'video' : 'cover image'} (${Math.round(rawRatio * 100)}%)...`,
                loaded: event.loaded,
                total: event.total,
                speedBps,
                etaSeconds
            });
        };

        xhr.upload.onload = () => {
            if (typeof onProgress === 'function') {
                onProgress({
                    percent: 90,
                    rawPercent: 100,
                    stage: `Step 2/3 · Processing ${isVideo ? 'video' : 'image'} on cloud...`,
                    loaded: file.size,
                    total: file.size,
                    speedBps: 0,
                    etaSeconds: 0
                });
            }
        };

        xhr.onload = () => {
            let data = {};
            try { data = JSON.parse(xhr.responseText || '{}'); } catch (e) {}

            if (xhr.status >= 200 && xhr.status < 300 && data.secure_url) {
                resolve({
                    url: data.secure_url,
                    mediaUrl: data.secure_url,
                    secure_url: data.secure_url,
                    publicId: data.public_id,
                    format: data.format || '',
                    duration: Number(data.duration) || 0
                });
            } else {
                const msg = data.error?.message || `Cloud upload failed (${xhr.status})`;
                reject(new Error(msg));
            }
        };

        xhr.onerror = () => reject(new Error('Network error during upload. Check your internet connection and try again.'));
        xhr.ontimeout = () => reject(new Error('Upload timed out. Please try again on a stronger connection.'));

        xhr.send(formData);
    });
}

async function syncAfterContentMutation({ seriesId = null } = {}) {
    discoverLoaded = false;
    state.feedEpisodes = [];
    invalidateWatchHistoryCache();
    invalidateContentCaches(['series', 'episodes', 'discover', 'trending', 'creator']);

    const tasks = [
        loadCreator(seriesId || null),
        refreshNotificationBadge()
    ];

    const notifModal = getNotificationModalElement();
    if (notifModal && !notifModal.classList.contains('hidden')) {
        tasks.push(loadNotifications());
    }

    const activeSection = getActiveSectionName();
    if (activeSection === 'discover') {
        if (state.viewingSeriesId && (!seriesId || String(state.viewingSeriesId) === String(seriesId))) {
            tasks.push(openSeries(state.viewingSeriesId, { silent: true }));
        } else {
            tasks.push(loadDiscover());
        }
    } else if (activeSection === 'trending') {
        tasks.push(loadTrending());
    } else if (activeSection === 'watch') {
        tasks.push(openDefaultFeed());
    }

    await Promise.allSettled(tasks);
}

async function submitSeries(event) {
    event.preventDefault();
    const form = event.target;
    if (form.dataset.uploading === 'true') return;

    const submit = form.querySelector('button[type="submit"]');
    const values = new FormData(form);
    const cover = values.get('cover');

    if (!cover?.size) return toast('Choose a cover image', 'error');

    const ui = ensureUploadTelemetryUI(form, 'series');
    if (ui) {
        if (ui.fileDetails) ui.fileDetails.innerHTML = `<span>🖼 <strong>${esc(cover.name)}</strong></span><span style="color:#d4a017; font-weight:600;">${formatFileSize(cover.size)}</span>`;
    }

    form.dataset.uploading = 'true';
    if (submit) {
        submit.disabled = true;
        submit.textContent = 'Uploading series...';
    }
    window.AfriStoryUploadUI?.start?.('Uploading series cover...');
    updateUploadTelemetry(ui, {
        percent: 2,
        stage: 'Step 1/3 · Preparing series upload...',
        bytesText: `0 MB / ${formatFileSize(cover.size)}`,
        speedText: 'Starting...'
    });
    emitUploadLifecycle('afristory:upload-progress', { kind: 'series', percent: 2, stage: 'Step 1/3 · Preparing series upload...' });

    try {
        const upload = await uploadAsset('/upload/image', cover, (p) => {
            const speedLabel = p.speedBps > 0
                ? `${formatFileSize(p.speedBps)}/s${p.etaSeconds != null ? ` · ~${p.etaSeconds}s left` : ''}`
                : 'Finalizing image...';
            updateUploadTelemetry(ui, {
                percent: p.percent,
                stage: p.stage,
                bytesText: `${formatFileSize(p.loaded)} / ${formatFileSize(p.total)}`,
                speedText: speedLabel
            });
            emitUploadLifecycle('afristory:upload-progress', { kind: 'series', percent: p.percent, stage: p.stage, loaded: p.loaded, total: p.total });
        });

        updateUploadTelemetry(ui, {
            percent: 94,
            stage: 'Step 3/3 · Creating series & updating studio...',
            bytesText: `${formatFileSize(cover.size)} / ${formatFileSize(cover.size)}`,
            speedText: 'Saving details...'
        });
        emitUploadLifecycle('afristory:upload-progress', { kind: 'series', percent: 94, stage: 'Step 3/3 · Creating series...' });

        const isCompleted = values.get('completed') === 'on' || values.get('isCompleted') === 'on';
        const cultureVal = String(values.get('culture') || values.get('culturalCategory') || '').trim();

        const createdRes = await api('/series/create', {
            method: 'POST',
            timeout: 30000,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: values.get('title'),
                description: values.get('description'),
                coverImage: upload.url,
                genre: values.get('genre'),
                ...(cultureVal ? { culture: cultureVal, culturalCategory: cultureVal } : {}),
                language: values.get('language'),
                tags: String(values.get('tags') || '').split(',').map(tag => tag.trim()).filter(Boolean),
                isPublished: values.get('publish') === 'on',
                isPremiumExclusive: values.get('premium') === 'on',
                isCompleted,
                status: isCompleted ? 'COMPLETED' : 'ONGOING'
            })
        });

        const createdSeries = createdRes?.series || createdRes || {};
        updateUploadTelemetry(ui, {
            percent: 100,
            stage: '✓ Series created successfully!',
            bytesText: `${formatFileSize(cover.size)} / ${formatFileSize(cover.size)}`,
            speedText: 'Complete',
            isSuccess: true
        });
        emitUploadLifecycle('afristory:upload-complete', { kind: 'series', series: createdSeries });

        const modal = $('#series-modal');
        if (modal) modal.classList.add('hidden');
        form.reset();
        resetUploadTelemetry(form, 'series');
        await syncAfterContentMutation({ seriesId: createdSeries._id || null });
        toast('Series created! Studio & library updated automatically.', 'success');
    } catch (error) {
        updateUploadTelemetry(ui, {
            percent: 100,
            stage: `Upload failed: ${error.message}`,
            speedText: 'Stopped',
            isError: true
        });
        emitUploadLifecycle('afristory:upload-error', { kind: 'series', message: error.message });
        toast(error.message, 'error');
    } finally {
        delete form.dataset.uploading;
        if (submit) {
            submit.disabled = false;
            submit.textContent = 'Create Series';
        }
    }
}

async function submitUpload(event) {
    event.preventDefault();
    const form = event.target;
    if (form.dataset.uploading === 'true') return;

    const submit = form.querySelector('button[type="submit"]');
    const values = new FormData(form);
    const seriesId = values.get('seriesId');
    const file = values.get('video');
    const genre = values.get('genre');
    const culturalCategory = values.get('culturalCategory');
    const language = values.get('language');
    const hookStart = Math.max(0, Math.floor(Number(values.get('hookStart')) || 0));
    const episodeNumberRaw = values.get('episodeNumber');
    const episodeNumber = episodeNumberRaw ? Math.max(1, Math.floor(Number(episodeNumberRaw))) : undefined;

    if (!seriesId || !file?.size) return toast('Choose a series and video', 'error');
    if (!genre || !culturalCategory || !language) return toast('Choose a genre, cultural category, and language', 'error');

    const localDuration = Number(form.dataset.localDuration || 0) || (await getLocalVideoMetadata(file)).duration;
    const ui = ensureUploadTelemetryUI(form, 'episode');
    if (ui) {
        const metaParts = [formatFileSize(file.size)];
        if (localDuration > 0) metaParts.push(formatDurationSeconds(localDuration));
        if (ui.fileDetails) ui.fileDetails.innerHTML = `<span>🎬 <strong>${esc(file.name)}</strong></span><span style="color:#d4a017; font-weight:600;">${metaParts.join(' · ')}</span>`;
    }

    const stageEp = $('#upload-stage-ep');
    if (stageEp) stageEp.textContent = String(values.get('title') || file.name);
    const pillTitle = $('#pill-upload-title');
    if (pillTitle) pillTitle.textContent = `Uploading ${String(values.get('title') || 'episode')}...`;

    form.dataset.uploading = 'true';
    if (submit) {
        submit.disabled = true;
        submit.textContent = 'Uploading episode...';
    }
    window.AfriStoryUploadUI?.start?.('Uploading episode...');
    updateUploadTelemetry(ui, {
        percent: 2,
        stage: 'Step 1/3 · Securing cloud upload...',
        bytesText: `0 MB / ${formatFileSize(file.size)}`,
        speedText: 'Starting...'
    });
    emitUploadLifecycle('afristory:upload-progress', { kind: 'episode', percent: 2, stage: 'Step 1/3 · Securing cloud upload...' });

    try {
        const upload = await uploadAsset('/upload/video', file, (p) => {
            const speedLabel = p.speedBps > 0
                ? `${formatFileSize(p.speedBps)}/s${p.etaSeconds != null ? ` · ~${p.etaSeconds}s left` : ''}`
                : 'Processing video...';
            updateUploadTelemetry(ui, {
                percent: p.percent,
                stage: p.stage,
                bytesText: `${formatFileSize(p.loaded)} / ${formatFileSize(p.total)}`,
                speedText: speedLabel
            });
            emitUploadLifecycle('afristory:upload-progress', { kind: 'episode', percent: p.percent, stage: p.stage, loaded: p.loaded, total: p.total });
        });

        const rawMediaUrl = upload.hlsUrl || upload.mediaUrl || upload.secure_url || upload.url;
        const baseMediaUrl = normalizePlayableVideoUrl(rawMediaUrl);
        if (!baseMediaUrl || !/^https?:\/\/.+/i.test(baseMediaUrl)) {
            throw new Error('Cloud storage did not return a playable video URL');
        }

        const mediaUrl = hookStart > 0 ? `${baseMediaUrl}#t=${hookStart}` : baseMediaUrl;
        const access = values.get('access');
        const rawCoinCost = values.get('coinCost');
        const coinCost = (rawCoinCost !== null && rawCoinCost !== '' && Number.isFinite(Number(rawCoinCost)))
            ? Math.max(0, Number(rawCoinCost))
            : 10;
        const finalDuration = Math.max(1, Math.round(Number(upload.duration) || localDuration || 0));
        const markSeriesCompleted = values.get('completeSeries') === 'on' || values.get('isSeriesCompleted') === 'on';

        updateUploadTelemetry(ui, {
            percent: 95,
            stage: 'Step 3/3 · Publishing episode & updating feed...',
            bytesText: `${formatFileSize(file.size)} / ${formatFileSize(file.size)}`,
            speedText: 'Saving episode...'
        });
        emitUploadLifecycle('afristory:upload-progress', { kind: 'episode', percent: 95, stage: 'Step 3/3 · Saving episode...' });

        const createdEpRes = await api(`/episodes/series/${encodeURIComponent(seriesId)}/create`, {
            method: 'POST',
            timeout: 30000,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: values.get('title'),
                description: values.get('description'),
                ...(episodeNumber ? { episodeNumber } : {}),
                mediaUrl,
                thumbnailUrl: null,
                hookStart,
                genre,
                culturalCategory,
                language,
                tags: String(values.get('tags') || '').split(',').map(tag => tag.trim()).filter(Boolean),
                duration: finalDuration,
                coinCost,
                isFree: false,
                adUnlockable: access === 'Ad',
                isPublished: values.get('publish') === 'on',
                completeSeries: markSeriesCompleted
            })
        });

        if (markSeriesCompleted) {
            await setSeriesCompletionStatus(seriesId, true).catch(() => {});
        }

        const createdEpisode = createdEpRes?.episode || createdEpRes || {};
        updateUploadTelemetry(ui, {
            percent: 100,
            stage: '✓ Upload complete! Episode is live.',
            bytesText: `${formatFileSize(file.size)} / ${formatFileSize(file.size)}`,
            speedText: 'Complete',
            isSuccess: true
        });
        emitUploadLifecycle('afristory:upload-complete', { kind: 'episode', seriesId, episode: createdEpisode });

        const modal = $('#upload-modal');
        if (modal) modal.classList.add('hidden');
        form.reset();
        delete form.dataset.localDuration;
        resetUploadTelemetry(form, 'episode');
        await syncAfterContentMutation({ seriesId });
        toast('Upload successful! Your episode is live across your studio & feed.', 'success');
    } catch (error) {
        updateUploadTelemetry(ui, {
            percent: 100,
            stage: `Upload failed: ${error.message}`,
            speedText: 'Stopped',
            isError: true
        });
        emitUploadLifecycle('afristory:upload-error', { kind: 'episode', message: error.message });
        toast(error.message, 'error');
    } finally {
        delete form.dataset.uploading;
        if (submit) {
            submit.disabled = false;
            submit.textContent = 'Upload Episode';
        }
    }
}

async function showPackages() {
    try {
        const plans = await api('/payment/packages') || {};
        const choices = Object.entries(plans)
            .filter(([, plan]) => plan.active)
            .map(([key, plan]) => `<button class="plan-option" data-package="${key}"><strong>${key}</strong><span>${plan.coins} coins · ₦${Number(plan.naira).toLocaleString()}</span></button>`)
            .join('');

        const root = $('#modal-root');
        if (root) {
            root.innerHTML = `<div class="modal"><div class="modal-header"><div><p class="eyebrow">POWER YOUR WATCHLIST</p><h2>Choose your coins</h2></div><button class="modal-close" data-action="close-modal">×</button></div><div class="plan-grid">${choices}</div></div>`;
            root.classList.remove('hidden');
        }
    } catch (error) {
        toast(error.message, 'error');
    }
}

async function showSubscriptionPlans() {
    try {
        const plans = await api('/vip/plans') || {};
        const choices = Object.entries(plans)
            .filter(([, plan]) => plan.active)
            .map(([tier, plan]) => `<button class="plan-option" data-tier="${tier}"><strong>${tier.replaceAll('_', ' ')}</strong><span>${plan.purchasedCoinPrice} purchased coins · ${plan.vipCreditsGranted} VIP credits</span></button>`)
            .join('');

        const root = $('#modal-root');
        if (root) {
            root.innerHTML = `<div class="modal"><div class="modal-header"><div><p class="eyebrow">FIXED EPISODE ACCESS</p><h2>Choose VIP credits</h2></div><button class="modal-close" data-action="close-modal">×</button></div><div class="plan-grid">${choices || '<p>No VIP credit packages are currently available.</p>'}</div></div>`;
            root.classList.remove('hidden');
        }
    } catch (error) {
        toast(error.message, 'error');
    }
}

let watchHistoryCache = { data: null, fetchedAt: 0, promise: null };

function invalidateWatchHistoryCache() {
    watchHistoryCache = { data: null, fetchedAt: 0, promise: null };
}

async function fetchWatchHistoryCompact(force = false) {
    const now = Date.now();
    if (!force && watchHistoryCache.data && (now - watchHistoryCache.fetchedAt) < 15000) {
        return watchHistoryCache.data;
    }
    if (watchHistoryCache.promise) {
        return watchHistoryCache.promise;
    }
    watchHistoryCache.promise = api('/users/history/watch?limit=20')
        .then(result => {
            const list = result?.history || result?.data || result || [];
            watchHistoryCache = { data: Array.isArray(list) ? list : [], fetchedAt: Date.now(), promise: null };
            return watchHistoryCache.data;
        })
        .catch(err => {
            watchHistoryCache.promise = null;
            throw err;
        });
    return watchHistoryCache.promise;
}

async function loadHistory() {
    try {
        const list = await fetchWatchHistoryCompact();
        const listEl = $('#history-list');
        if (listEl) {
            listEl.innerHTML = list.filter(item => item.episodeId).map(item => watchProgressRow(item, 'history-row')).join('') || '<p>Your watched episodes will appear here.</p>';
            applyLowDataMediaGuard(listEl);
        }
    } catch (error) {
        toast(error.message, 'error');
    }
}

async function loadContinue() {
    try {
        const list = await fetchWatchHistoryCompact();
        const listEl = $('#continue-list');
        if (listEl) {
            listEl.innerHTML = list.filter(item => item.episodeId && !watchProgressForItem(item).completed).map(item => watchProgressRow(item, 'history-row')).join('') || '<p>Nothing to continue yet.</p>';
            applyLowDataMediaGuard(listEl);
        }
    } catch (error) {
        toast(error.message, 'error');
    }
}

async function openHistoryEpisode(seriesId, episodeId) {
    try {
        if (seriesId && seriesId !== 'undefined') {
            const rawSeries = await api(`/series/${seriesId}`).catch(() => null);
            const series = rawSeries?.series || rawSeries;
            if (series) state.currentSeries = series;
        }
        await openEpisode(episodeId);
    } catch (error) {
        toast(error.message, 'error');
    }
}

/* ============================================================================ */
/* STRUCTURED USER & CREATOR PROFILE (WATCH FEED CREATOR CLICK SUPPORT) */
/* ============================================================================ */
function setProfileViewMode(mode = 'self') {
    const isCreatorMode = mode === 'creator';
    const eyebrow = $('#profile-role-eyebrow');
    if (eyebrow) eyebrow.textContent = isCreatorMode ? 'CREATOR PROFILE' : 'YOUR STORY SPACE';

    $('#profile-self-actions')?.classList.toggle('hidden', isCreatorMode);
    $('#profile-creator-actions')?.classList.toggle('hidden', !isCreatorMode);
    if (isCreatorMode) {
        $('#profile-edit-panel')?.classList.add('hidden');
    }
}

function renderProfile(profile) {
    state.viewingCreatorId = null;
    state.viewingCreatorData = null;
    setProfileViewMode('self');

    const user = profile.user || {};
    const details = user.profile || {};
    const avatar = details.avatarUrl || user.profileImage;

    const nameEl = $('#profile-display-name');
    if (nameEl) nameEl.textContent = details.displayName || user.username || 'Profile';

    const handleEl = $('#profile-handle');
    if (handleEl) handleEl.textContent = `@${user.username || 'story-lover'}`;

    const bioEl = $('#profile-bio');
    if (bioEl) bioEl.textContent = details.bio || 'Complete your profile to help your story journey feel like home.';

    const locEl = $('#profile-location');
    if (locEl) locEl.textContent = [details.region, details.country].filter(Boolean).join(' · ');

    const avatarEl = $('#profile-avatar');
    if (avatarEl) {
        const optimizedAvatar = avatar ? getOptimizedAssetUrl(avatar, { width: 160 }) : '';
        avatarEl.innerHTML = optimizedAvatar
            ? `<img src="${optimizedAvatar}" alt="" loading="lazy" decoding="async">`
            : esc((details.displayName || user.username || 'A')[0].toUpperCase());
    }

    const coverEl = $('#profile-cover');
    if (coverEl) {
        if (details.coverUrl) {
            const optimizedCover = getOptimizedAssetUrl(details.coverUrl, { width: 720 });
            coverEl.style.backgroundImage = `linear-gradient(120deg,#111b,#1118),url('${optimizedCover}')`;
        } else {
            coverEl.style.backgroundImage = '';
        }
    }

    const tabEl = $('.creator-profile-tab');
    if (tabEl) tabEl.classList.toggle('hidden', !profile.creator);

    const historyItems = Array.isArray(profile.watchHistory) ? profile.watchHistory : [];
    const favoriteItems = Array.isArray(profile.favorites) ? profile.favorites : [];
    const unlockedItems = Array.isArray(profile.unlockedEpisodes) ? profile.unlockedEpisodes : [];

    const statWatched = $('#profile-stat-watched');
    if (statWatched) statWatched.textContent = Number(profile.stats?.watchedCount ?? historyItems.length).toLocaleString();
    const statSaved = $('#profile-stat-saved');
    if (statSaved) statSaved.textContent = Number(profile.stats?.savedCount ?? favoriteItems.length).toLocaleString();
    const statLibrary = $('#profile-stat-library');
    if (statLibrary) statLibrary.textContent = Number(profile.stats?.unlockedCount ?? unlockedItems.length).toLocaleString();

    const recentEl = $('#profile-recent');
    if (recentEl) {
        recentEl.innerHTML = historyItems.slice(0, 4).filter(i => i.episodeId).map(item => watchProgressRow(item)).join('') || '<p class="muted">No recently watched episodes yet.</p>';
        applyLowDataMediaGuard(recentEl);
    }

    const savedEl = $('#profile-saved');
    if (savedEl) {
        savedEl.innerHTML = favoriteItems.slice(0, 4).map(s => card(s)).join('') || '<p class="muted">No saved series yet.</p>';
        applyLowDataMediaGuard(savedEl);
    }

    const watchlistEl = $('#profile-watchlist');
    if (watchlistEl) {
        watchlistEl.innerHTML = favoriteItems.map(s => card(s)).join('') || '<p class="muted">Save series from Discover or Watch to build your watchlist.</p>';
        applyLowDataMediaGuard(watchlistEl);
    }

    const historyEl = $('#profile-history');
    if (historyEl) {
        historyEl.innerHTML = historyItems.filter(i => i.episodeId).map(item => watchProgressRow(item)).join('') || '<p class="muted">Your watch history will appear here.</p>';
        applyLowDataMediaGuard(historyEl);
    }

    const libraryEl = $('#profile-library');
    if (libraryEl) {
        libraryEl.innerHTML = unlockedItems.map(item => {
            const ep = item?.episodeId && typeof item.episodeId === 'object' ? item.episodeId : item;
            const epId = ep?._id || item?.episodeId || '';
            const epTitle = ep?.title || item?.title || 'Unlocked Episode';
            const seriesTitle = ep?.seriesId?.title || item?.seriesTitle || '';
            const method = String(item?.method || item?.unlockMethod || ep?.unlockMethod || '').toUpperCase();
            const methodBadge = (method === 'AD' || method === 'WATCH_AD' || method === 'DIRECT_AD')
                ? '<span style="color:#ffd24c; font-size:11.5px; font-weight:700; white-space:nowrap;">▶ Watch Ad Unlocked</span>'
                : method === 'VIP_CREDIT' || method === 'VIP'
                    ? '<span style="color:#d4a017; font-size:11.5px; font-weight:700; white-space:nowrap;">👑 VIP Credit Unlock</span>'
                    : '<span style="color:var(--success); font-size:12px; font-weight:700; white-space:nowrap;">✓ Unlocked</span>';
            return `
            <button type="button" class="profile-list-row" data-episode-id="${esc(epId)}" style="width:100%; text-align:left; cursor:pointer; color:var(--text-primary); display:flex; align-items:center; justify-content:space-between; gap:12px;">
                <span style="min-width:0; flex:1;">
                    <strong style="display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(epTitle)}</strong>
                    ${seriesTitle ? `<small style="color:#999; font-size:12px;">${esc(seriesTitle)}</small>` : ''}
                </span>
                ${methodBadge}
            </button>
        `;
        }).join('') || '<p class="muted">Unlocked premium episodes appear in your library.</p>';
    }

    const interestsEl = $('#profile-interests');
    if (interestsEl) {
        const genres = Array.isArray(details.favoriteGenres) ? details.favoriteGenres : [];
        const cultures = Array.isArray(details.favoriteCultures) ? details.favoriteCultures : [];
        const chips = [...genres, ...cultures];
        interestsEl.innerHTML = chips.length > 0
            ? chips.map(c => `<span class="interest-chip">${esc(c)}</span>`).join('')
            : '<span class="interest-chip">Add favorite genres in Edit profile</span>';
    }

    const aboutEl = $('#profile-about');
    if (aboutEl) {
        aboutEl.innerHTML = `
            <div><span>Username</span><strong>@${esc(user.username || 'story-lover')}</strong></div>
            <div><span>Preferred Language</span><strong>${esc(details.preferredLanguage || 'English')}</strong></div>
            <div><span>Location</span><strong>${esc([details.region, details.country].filter(Boolean).join(', ') || 'Not set')}</strong></div>
            <div><span>Member Since</span><strong>${esc(formatDateTime(user.createdAt) || 'AfriStory Member')}</strong></div>
        `;
    }
}

async function openCreatorProfile(creatorId) {
    if (!creatorId || creatorId === 'undefined') return;
    try {
        state.viewingCreatorId = String(creatorId);
        setSection('profile');
        setProfileViewMode('creator');

        $$('.profile-tab').forEach(item => item.classList.toggle('active', item.dataset.profileTab === 'overview'));
        $$('.profile-panel').forEach(panel => panel.classList.toggle('hidden', panel.id !== 'profile-panel-overview'));

        const nameEl = $('#profile-display-name');
        if (nameEl) nameEl.textContent = 'Loading creator...';

        const cm = getCacheManager();
        const cacheKey = `creator:public:${creatorId}`;
        let cachedBundle = cm ? await cm.get(cacheKey).catch(() => null) : null;

        let creatorRes = cachedBundle?.creatorRes || null;
        let seriesRes = cachedBundle?.seriesRes || null;

        if (!creatorRes || !seriesRes) {
            [creatorRes, seriesRes] = await Promise.all([
                api(`/creators/${encodeURIComponent(creatorId)}`).catch(() => null),
                api(`/creators/${encodeURIComponent(creatorId)}/series?limit=20`).catch(() => ({}))
            ]);
            if (cm && (creatorRes || seriesRes)) {
                cm.set(cacheKey, { creatorRes, seriesRes }, { ttlMs: 120000 }).catch(() => {});
            }
        }

        const feedEpMatch = state.feedEpisodes.find(ep => String(ep.seriesId?.creatorId?._id) === String(creatorId));
        const fallbackCreator = feedEpMatch?.seriesId?.creatorId || {};
        const creator = creatorRes?.creator || creatorRes || fallbackCreator;
        const creatorSeries = seriesRes?.series || [];

        state.viewingCreatorData = creator;

        const brandName = creator.brandName || creator.displayName || 'AfriStory Creator';
        const username = creator.userId?.username || brandName.toLowerCase().replace(/[^a-z0-9]+/g, '');
        const bio = creator.bio || creator.userId?.profile?.bio || 'Original African storyteller on AfriStory.';
        const avatar = creator.profileImage || creator.userId?.profileImage || creator.userId?.profile?.avatarUrl;
        const cover = creator.coverImage || creator.userId?.profile?.coverUrl;
        const locationText = [creator.userId?.profile?.region, creator.userId?.profile?.country].filter(Boolean).join(' · ');

        if (nameEl) nameEl.textContent = brandName;
        const handleEl = $('#profile-handle');
        if (handleEl) handleEl.textContent = `@${username}`;
        const bioEl = $('#profile-bio');
        if (bioEl) bioEl.textContent = bio;
        const locEl = $('#profile-location');
        if (locEl) locEl.textContent = locationText;

        const avatarEl = $('#profile-avatar');
        if (avatarEl) {
            const optimizedAvatar = avatar ? getOptimizedAssetUrl(avatar, { width: 160 }) : '';
            avatarEl.innerHTML = optimizedAvatar
                ? `<img src="${optimizedAvatar}" alt="${esc(brandName)}" loading="lazy" decoding="async">`
                : esc(brandName.charAt(0).toUpperCase());
        }

        const coverEl = $('#profile-cover');
        if (coverEl) {
            const optimizedCover = cover ? getOptimizedAssetUrl(cover, { width: 720 }) : '';
            coverEl.style.backgroundImage = optimizedCover
                ? `linear-gradient(120deg,#111b,#1118),url('${optimizedCover}')`
                : '';
        }

        const followActionBtn = $('[data-action="toggle-follow-creator"]');
        const isFollowing = Boolean(creator.isFollowing || feedEpMatch?.isFollowing);
        if (followActionBtn) {
            followActionBtn.dataset.creator = String(creatorId);
            followActionBtn.dataset.following = String(isFollowing);
            followActionBtn.disabled = false;
            followActionBtn.textContent = isFollowing ? 'Following ✓' : 'Follow creator';
        }

        const statBoxes = $$('.profile-stats-bar .profile-stat-box');
        if (statBoxes[0]) {
            const label = statBoxes[0].querySelector('span');
            const value = statBoxes[0].querySelector('strong');
            if (label) label.textContent = 'Total Views';
            if (value) value.textContent = formatViews(creator.totalViews || 0);
        }
        if (statBoxes[1]) {
            const label = statBoxes[1].querySelector('span');
            const value = statBoxes[1].querySelector('strong');
            if (label) label.textContent = 'Published Series';
            if (value) value.textContent = Number(creatorSeries.length).toLocaleString();
        }
        if (statBoxes[2]) {
            const label = statBoxes[2].querySelector('span');
            const value = statBoxes[2].querySelector('strong');
            if (label) label.textContent = 'Followers';
            if (value) value.textContent = formatViews(creator.totalFollowers || 0);
        }

        const savedEl = $('#profile-saved');
        if (savedEl) {
            savedEl.innerHTML = creatorSeries.length > 0
                ? creatorSeries.map(s => card(s)).join('')
                : '<p class="muted">No published series from this creator yet.</p>';
            applyLowDataMediaGuard(savedEl);
        }

        const recentEl = $('#profile-recent');
        if (recentEl) {
            recentEl.innerHTML = creatorSeries.slice(0, 4).map(s => `
                <button type="button" class="profile-list-row" data-series-id="${esc(s._id)}" style="width:100%; text-align:left; cursor:pointer; color:var(--text-primary);">
                    <strong style="flex:1;">${esc(s.title)}</strong>
                    <span style="color:var(--gold-bright); font-size:12px;">${esc(s.genre || 'Series')} →</span>
                </button>
            `).join('') || '<p class="muted">No series listed.</p>';
        }

        const watchlistEl = $('#profile-watchlist');
        if (watchlistEl) {
            watchlistEl.innerHTML = creatorSeries.map(s => card(s)).join('') || '<p class="muted">No series available.</p>';
            applyLowDataMediaGuard(watchlistEl);
        }

        const aboutEl = $('#profile-about');
        if (aboutEl) {
            aboutEl.innerHTML = `
                <div><span>Creator Name</span><strong>${esc(brandName)}</strong></div>
                <div><span>Total Views</span><strong>${Number(creator.totalViews || 0).toLocaleString()}</strong></div>
                <div><span>Followers</span><strong>${Number(creator.totalFollowers || 0).toLocaleString()}</strong></div>
                <div><span>Series Count</span><strong>${creatorSeries.length}</strong></div>
            `;
        }

        window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
        toast(error.message || 'Could not load creator profile', 'error');
    }
}

window.addEventListener('afristory:open-creator-profile', (event) => {
    const creatorId = event?.detail?.creatorId;
    if (creatorId) openCreatorProfile(creatorId);
});

async function loadProfile(refresh = false) {
    try {
        const statBoxes = $$('.profile-stats-bar .profile-stat-box');
        const labels = ['Watched Episodes', 'Saved Series', 'Unlocked Library'];
        statBoxes.slice(0, labels.length).forEach((box, index) => {
            const label = box.querySelector('span');
            if (label) label.textContent = labels[index];
        });

        const cm = getCacheManager();
        if (!state.profile && !refresh && cm) {
            const cachedProfile = await cm.get('user:me:profile').catch(() => null);
            if (cachedProfile) state.profile = cachedProfile;
        }

        if (!state.profile && !refresh) setSection('profile');
        if (state.profile && !refresh) {
            renderProfile(state.profile);
            setSection('profile');
            loadProfile(true);
            return;
        }
        const profile = await api('/users/me/profile');
        if (profile) {
            state.profile = profile;
            if (cm) cm.set('user:me:profile', profile, { ttlMs: 120000 }).catch(() => {});
            renderProfile(profile);
            setSection('profile');
        }
    } catch (error) {
        if (!state.profile) toast(error.message, 'error');
    }
}

function openProfileEditor() {
    const user = state.profile?.user;
    const profile = user?.profile || {};
    if (!user) return;

    const form = $('#profile-form');
    const nameInput = $('#profile-display-name-input');
    if (nameInput) nameInput.value = profile.displayName || user.username || '';

    const usernameInput = $('#profile-username');
    if (usernameInput) usernameInput.value = user.username || '';

    const emailInput = $('#profile-email');
    if (emailInput) emailInput.value = user.email || '';

    if (form) {
        const bioField = form.querySelector('[name="bio"]');
        if (bioField) bioField.value = profile.bio || '';
        const countryField = form.querySelector('[name="country"]');
        if (countryField) countryField.value = profile.country || '';
        const regionField = form.querySelector('[name="region"]');
        if (regionField) regionField.value = profile.region || '';
        const langField = form.querySelector('[name="preferredLanguage"]');
        if (langField) langField.value = profile.preferredLanguage || 'English';

        const culturesField = form.querySelector('[name="favoriteCultures"]');
        if (culturesField && Array.isArray(profile.favoriteCultures)) {
            culturesField.value = profile.favoriteCultures.join(', ');
        }
        const genresSelect = $('#profile-genres');
        if (genresSelect && Array.isArray(profile.favoriteGenres)) {
            [...genresSelect.options].forEach(opt => {
                opt.selected = profile.favoriteGenres.includes(opt.value);
            });
        }
        const pubCheck = $('#profile-public');
        if (pubCheck) pubCheck.checked = profile.profileVisibility !== false;
        const favCheck = $('#profile-show-favorites');
        if (favCheck) favCheck.checked = profile.showFavorites !== false;
    }

    const editPanel = $('#profile-edit-panel');
    if (editPanel) {
        editPanel.classList.remove('hidden');
        editPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

/* ============================================================================ */
/* NOTIFICATIONS, BADGE RECONCILIATION & DELETION SYNC */
/* ============================================================================ */
const DELETED_NOTIF_STORAGE_KEY = 'afrostory_deleted_notifications';
let lastReconciledServerUnread = null;
let pendingServerClearSync = false;

function getDeletedNotificationIds() {
    try {
        const raw = JSON.parse(localStorage.getItem(DELETED_NOTIF_STORAGE_KEY) || '[]');
        return new Set(Array.isArray(raw) ? raw.map(String) : []);
    } catch (e) {
        return new Set();
    }
}

function rememberDeletedNotificationIds(ids) {
    try {
        const existing = [...getDeletedNotificationIds()];
        const merged = [...new Set([...existing, ...ids.map(String)])].slice(-200);
        localStorage.setItem(DELETED_NOTIF_STORAGE_KEY, JSON.stringify(merged));
    } catch (e) {}
}

function clearDeletedNotificationIds() {
    try {
        localStorage.removeItem(DELETED_NOTIF_STORAGE_KEY);
    } catch (e) {}
}

function setNotificationBadgeCount(count) {
    const safeCount = Math.max(0, Math.floor(Number(count) || 0));
    $$('#notification-badge, #notif-badge, [data-notification-badge]').forEach(badge => {
        badge.textContent = String(safeCount);
        badge.classList.toggle('hidden', safeCount === 0);
        badge.setAttribute('aria-label', `${safeCount} unread notifications`);
    });
    emitAppEvent('afristory:notifications-updated', { unreadCount: safeCount });
}

function extractNotificationList(result) {
    if (Array.isArray(result)) return result;
    if (!result || typeof result !== 'object') return [];
    if (Array.isArray(result.notifications)) return result.notifications;
    if (Array.isArray(result.items)) return result.items;
    if (Array.isArray(result.results)) return result.results;
    if (Array.isArray(result.data)) return result.data;
    if (result.data && typeof result.data === 'object') {
        if (Array.isArray(result.data.notifications)) return result.data.notifications;
        if (Array.isArray(result.data.items)) return result.data.items;
        if (Array.isArray(result.data.results)) return result.data.results;
    }
    if (result.result && typeof result.result === 'object') {
        if (Array.isArray(result.result.notifications)) return result.result.notifications;
        if (Array.isArray(result.result.items)) return result.result.items;
    }
    return [];
}

function extractServerUnreadCount(result) {
    if (typeof result === 'number' && Number.isFinite(result)) {
        return Math.max(0, Math.floor(result));
    }
    if (!result || typeof result !== 'object') return null;

    const candidates = [
        result.unreadNotificationsCount,
        result.unreadCount,
        result.count,
        result.unread,
        result.data?.unreadNotificationsCount,
        result.data?.unreadCount,
        result.data?.count,
        result.data?.unread
    ];

    for (const val of candidates) {
        if (val !== undefined && val !== null && Number.isFinite(Number(val))) {
            return Math.max(0, Math.floor(Number(val)));
        }
    }
    return null;
}

function reconcileStaleClearedNotificationsOnServer() {
    if (pendingServerClearSync) return;
    pendingServerClearSync = true;
    api('/notifications/me/all', { method: 'DELETE' })
        .then(() => {
            clearDeletedNotificationIds();
            lastReconciledServerUnread = 0;
        })
        .catch(() => {})
        .finally(() => {
            pendingServerClearSync = false;
        });
}

function getNotificationModalElement() {
    return $('#notification-modal, #notifications-modal, #notif-modal, #notification-sheet, [data-notification-modal]');
}

function getNotificationListElement() {
    return $('#notification-list, #notifications-list, #notif-list, [data-notification-list]');
}

function renderNotificationItem(item) {
    const notifId = String(item._id || item.id || '');
    const title = item.title || item.subject || 'Notification';
    const createdLabel = formatDateTime(item.createdAt) || 'Just now';
    return `
        <article class="notification-item ${item.read ? '' : 'notification-unread'}" data-notification-id="${esc(notifId)}">
            <span class="notification-item-icon">✧</span>
            <div class="notification-item-content">
                <strong>${esc(title)}</strong>
                <p>${esc(stripUrlsFromText(item.message || item.body || ''))}</p>
                <time>${esc(createdLabel)}</time>
            </div>
            <div class="notification-item-actions" style="display:flex; align-items:center; gap:8px;">
                ${item.read ? '' : `<button type="button" class="text-button" data-read-notification="${esc(notifId)}">Read</button>`}
                <button type="button" class="text-button" style="color:#e74c3c;" data-delete-notification="${esc(notifId)}" title="Delete notification">Delete</button>
            </div>
        </article>
    `;
}

function showEpisodeUnlockFeedback(result, cost, method) {
    const notification = result?.notification || result?.data?.notification;
    const currentCount = Number($('#notification-badge, #notif-badge')?.textContent || 0);
    if (notification?._id) {
        const listEl = getNotificationListElement();
        if (listEl && !listEl.querySelector(`[data-notification-id="${String(notification._id)}"]`)) {
            if (!listEl.querySelector('[data-notification-id]')) listEl.innerHTML = '';
            listEl.insertAdjacentHTML('afterbegin', renderNotificationItem(notification));
        }
    }

    const unreadCount = extractServerUnreadCount(result);
    setNotificationBadgeCount(
        unreadCount == null ? currentCount + (notification?._id ? 1 : 0) : unreadCount
    );

    const remainingCoins = Number(
        result?.balances?.totalCoins ?? result?.balances?.storyCoins ?? state.wallet?.totalCoins ?? 0
    );
    const normalizedMethod = String(method || '').toUpperCase();
    const message = normalizedMethod === 'AD'
        ? `Episode unlocked with an ad • Balance: ${remainingCoins.toLocaleString()} Coins`
        : normalizedMethod === 'VIP_CREDIT'
            ? `Episode unlocked! -${Number(cost).toLocaleString()} VIP credits • Balance: ${remainingCoins.toLocaleString()} Coins`
            : `Episode unlocked! -${Number(cost).toLocaleString()} Coins deducted`;
    toast(message, 'episode-unlock');
}

function ensureNotificationClearAllButton() {
    if ($('#clear-all-notifications-btn')) return;
    const modal = getNotificationModalElement();
    const readAllBtn = modal?.querySelector('[data-action="read-all"]') || $('[data-action="read-all"]');
    if (!readAllBtn) return;
    const parent = readAllBtn.parentElement;
    if (parent && !parent.querySelector('[data-action="clear-notifications"]')) {
        const clearBtn = document.createElement('button');
        clearBtn.id = 'clear-all-notifications-btn';
        clearBtn.type = 'button';
        clearBtn.className = 'text-button';
        clearBtn.dataset.action = 'clear-notifications';
        clearBtn.style.cssText = 'color: #e74c3c; margin-left: 10px;';
        clearBtn.textContent = 'Clear all';
        readAllBtn.insertAdjacentElement('afterend', clearBtn);
    }
}

async function clearAllNotifications() {
    const listEl = getNotificationListElement();
    const allIds = listEl
        ? [...listEl.querySelectorAll('[data-notification-id]')].map(el => el.dataset.notificationId).filter(Boolean)
        : [];
    if (allIds.length > 0) {
        rememberDeletedNotificationIds(allIds);
    }
    if (listEl) listEl.innerHTML = '<p>No new notifications</p>';
    setNotificationBadgeCount(0);

    try {
        await api('/notifications/me/all', { method: 'DELETE' });
        clearDeletedNotificationIds();
        lastReconciledServerUnread = 0;
    } catch (e) {
        await api('/notifications/me', { method: 'DELETE' })
            .then(() => {
                clearDeletedNotificationIds();
                lastReconciledServerUnread = 0;
            })
            .catch(() => api('/notifications/me/read-all', { method: 'PUT' }))
            .catch(() => {});
    }
    toast('Notifications cleared', 'success');
}

async function openNotificationsPanel() {
    const modal = getNotificationModalElement();
    if (modal) modal.classList.remove('hidden');
    await loadNotifications();
}

async function loadNotifications() {
    const listEl = getNotificationListElement();
    if (listEl && !listEl.querySelector('[data-notification-id]')) {
        listEl.innerHTML = '<p style="color:#999; padding:12px 0;">Loading notifications...</p>';
    }
    try {
        ensureNotificationClearAllButton();
        const result = await api('/notifications/me?limit=20', { skipCache: true })
            .catch(() => api('/notifications?limit=20', { skipCache: true }))
            .catch(() => ({}));
        const deletedIds = getDeletedNotificationIds();
        const rawList = extractNotificationList(result);
        const visibleList = rawList.filter(item => item && !deletedIds.has(String(item._id || item.id)));

        const unreadInList = visibleList.filter(item => !item.read).length;
        const serverUnreadCount = extractServerUnreadCount(result);

        if (rawList.length > 0 && visibleList.length === 0 && deletedIds.size > 0 && (serverUnreadCount || 0) > 0) {
            reconcileStaleClearedNotificationsOnServer();
        }

        const effectiveBadgeCount = visibleList.length === 0
            ? 0
            : (serverUnreadCount !== null && deletedIds.size === 0 ? serverUnreadCount : unreadInList);

        setNotificationBadgeCount(effectiveBadgeCount);

        if (listEl) {
            listEl.innerHTML = visibleList.map(renderNotificationItem).join('') || '<p>No new notifications</p>';
        }
    } catch (error) {
        if (listEl) listEl.innerHTML = '<p>No new notifications</p>';
        toast(error.message, 'error');
    }
}

async function refreshNotificationBadge() {
    try {
        const result = await api('/notifications/me/unread-count', { skipCache: true }).catch(() => null);
        const deletedIds = getDeletedNotificationIds();
        const serverUnread = extractServerUnreadCount(result);

        if (serverUnread === null) {
            const listRes = await api('/notifications/me?limit=20', { skipCache: true }).catch(() => null);
            const items = extractNotificationList(listRes);
            const realUnread = items.filter(n => n && !n.read && !deletedIds.has(String(n._id || n.id))).length;
            setNotificationBadgeCount(realUnread);
            return;
        }

        if (serverUnread > 0 && deletedIds.size > 0 && lastReconciledServerUnread !== serverUnread) {
            lastReconciledServerUnread = serverUnread;
            const listRes = await api('/notifications/me?limit=20', { skipCache: true }).catch(() => null);
            const items = extractNotificationList(listRes);
            const visibleItems = items.filter(n => n && !deletedIds.has(String(n._id || n.id)));
            const realUnread = visibleItems.filter(n => !n.read).length;

            if (items.length > 0 && visibleItems.length === 0) {
                reconcileStaleClearedNotificationsOnServer();
            }

            setNotificationBadgeCount(realUnread);
            return;
        }

        if (serverUnread === 0) {
            lastReconciledServerUnread = 0;
            if (deletedIds.size > 0) clearDeletedNotificationIds();
        }

        if (deletedIds.size === 0 || serverUnread === 0) {
            setNotificationBadgeCount(serverUnread);
        }
    } catch {}
}

async function saveProfile(event) {
    event.preventDefault();
    const form = event.target;
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving profile...';
    }

    try {
        const values = new FormData(form);

        const profileImgFile = values.get('profileImage');
        const coverImgFile = values.get('coverImage');

        let avatarUrl;
        let coverUrl;

        if (profileImgFile && profileImgFile.size) {
            const upload = await uploadAsset('/upload/image', profileImgFile);
            avatarUrl = upload.url || upload.secure_url || upload.mediaUrl;
        }

        if (coverImgFile && coverImgFile.size) {
            const upload = await uploadAsset('/upload/image', coverImgFile);
            coverUrl = upload.url || upload.secure_url || upload.mediaUrl;
        }

        const favoriteGenres = [...($('#profile-genres')?.selectedOptions || [])].map(o => o.value);
        const favoriteCultures = String(values.get('favoriteCultures') || '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);

        const payload = {
            username: values.get('username'),
            profile: {
                displayName: values.get('displayName'),
                bio: values.get('bio'),
                country: values.get('country'),
                region: values.get('region'),
                preferredLanguage: values.get('preferredLanguage'),
                favoriteGenres,
                favoriteCultures,
                profileVisibility: $('#profile-public')?.checked !== false,
                showFavorites: $('#profile-show-favorites')?.checked !== false
            }
        };

        if (avatarUrl) payload.profile.avatarUrl = avatarUrl;
        if (coverUrl) payload.profile.coverUrl = coverUrl;

        const updated = await api('/users/profile/update', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (updated) {
            state.user = { ...state.user, ...updated };
            renderHeaderUser(state.user);
            const editPanel = $('#profile-edit-panel');
            if (editPanel) editPanel.classList.add('hidden');
            form.reset();
            invalidateContentCaches(['user:me']);
            await loadProfile(true);
            toast('Profile updated successfully!', 'success');
        }
    } catch (error) {
        toast(error.message, 'error');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Save profile';
        }
    }
}

/* ============================================================================ */
/* GLOBAL & LIBRARY SEARCH */
/* ============================================================================ */
function extractSearchBucket(bucket) {
    if (Array.isArray(bucket)) return bucket;
    if (!bucket || typeof bucket !== 'object') return [];
    if (Array.isArray(bucket.data)) return bucket.data;
    if (Array.isArray(bucket.items)) return bucket.items;
    if (Array.isArray(bucket.results)) return bucket.results;
    return [];
}

function getSearchResultsContainer() {
    return $('#search-results, #library-search-results, [data-search-results]');
}

function syncSearchInputs(query) {
    $$('#search-form input, #library-search-form input, #library-search-input, #search-input, [data-search-input]').forEach(el => {
        if (el.value !== query) el.value = query;
    });
}

async function executeSearch(rawQuery) {
    const query = String(rawQuery || '').trim();
    if (query.length < 2) {
        toast('Enter at least two characters', 'error');
        return;
    }

    syncSearchInputs(query);
    if (getActiveSectionName() !== 'search') {
        setSection('search');
    }

    const resEl = getSearchResultsContainer();
    if (resEl) {
        clearEpisodeCardPreviews();
        resEl.innerHTML = '<p style="grid-column:1/-1; color:#999;">Searching stories...</p>';
    }

    try {
        const result = await api(`/search/global?q=${encodeURIComponent(query)}&limit=20`, { skipCache: true }).catch(() => null);

        let seriesList = extractSearchBucket(result?.series);
        let episodesList = extractSearchBucket(result?.episodes);

        if (seriesList.length === 0 && episodesList.length === 0 && Array.isArray(result)) {
            seriesList = result.filter(item => !item.seriesId && !item.episodeNumber);
            episodesList = result.filter(item => Boolean(item.seriesId || item.episodeNumber));
        }

        if (seriesList.length === 0 && episodesList.length === 0) {
            const qLower = query.toLowerCase();
            const [fallbackSeriesRes, fallbackEpRes] = await Promise.all([
                api(`/series/discover/all?q=${encodeURIComponent(query)}&limit=20`, { skipCache: true }).catch(() => ({})),
                api(`/episodes/feed?q=${encodeURIComponent(query)}&limit=20`, { skipCache: true }).catch(() => ({}))
            ]);

            const candidateSeries = [
                ...extractSeriesListFromPayload(fallbackSeriesRes),
                ...(Array.isArray(state.series) ? state.series : []),
                ...(Array.isArray(state.creatorSeries) ? state.creatorSeries : [])
            ];
            const seenSeries = new Set();
            seriesList = candidateSeries.filter(s => {
                if (!s || !s._id || seenSeries.has(String(s._id))) return false;
                seenSeries.add(String(s._id));
                const haystack = `${s.title || ''} ${s.description || ''} ${s.genre || ''} ${s.language || ''}`.toLowerCase();
                return haystack.includes(qLower);
            });

            const candidateEpisodes = [
                ...(Array.isArray(fallbackEpRes?.episodes) ? fallbackEpRes.episodes : []),
                ...(Array.isArray(state.feedEpisodes) ? state.feedEpisodes : [])
            ];
            const seenEpisodes = new Set();
            episodesList = candidateEpisodes.filter(ep => {
                if (!ep || !ep._id || seenEpisodes.has(String(ep._id))) return false;
                seenEpisodes.add(String(ep._id));
                const sTitle = typeof ep.seriesId === 'object' ? (ep.seriesId?.title || '') : '';
                const haystack = `${ep.title || ''} ${ep.description || ''} ${sTitle} ${ep.genre || ''} ${ep.language || ''}`.toLowerCase();
                return haystack.includes(qLower);
            });
        }

        const seriesHtml = seriesList.map(s => card(s)).join('');
        const episodesHtml = episodesList.map(ep => episodeCard(ep)).join('');

        if (resEl) {
            clearEpisodeCardPreviews();
            resEl.innerHTML = (seriesHtml + episodesHtml) || `<p style="grid-column:1/-1;">No stories matched "${esc(query)}".</p>`;
            initializeSeriesCoverImages(resEl);
            applyLowDataMediaGuard(resEl);
            observeEpisodeCardPreviews(resEl, false);
        }
    } catch (error) {
        if (resEl) resEl.innerHTML = '<p style="grid-column:1/-1;">Could not complete search right now.</p>';
        toast(error.message, 'error');
    }
}

async function searchLibrary(event) {
    if (event?.preventDefault) event.preventDefault();
    const form = event?.target?.closest?.('form') || event?.target || $('#library-search-form') || $('#search-form');
    const input = form?.querySelector?.('input[type="search"], input[type="text"], input:not([type="hidden"])')
        || $('#library-search-input, #search-input, #search-form input');
    const query = input ? input.value.trim() : '';
    return executeSearch(query);
}

async function loadTrending() {
    try {
        const result = await api('/search/trending?limit=20', { skipCache: true }) || {};
        const trendingList = Array.isArray(result)
            ? result
            : (result.trending || result.episodes || result.items || result.data || []);
        const listEl = $('#trending-list');
        if (listEl) {
            clearEpisodeCardPreviews();
            listEl.innerHTML = trendingList.map(ep => episodeCard(ep)).join('') || '<p>No trending episodes yet.</p>';
            initializeSeriesCoverImages(listEl);
            applyLowDataMediaGuard(listEl);
            observeEpisodeCardPreviews(listEl, false);
        }
    } catch (error) {
        toast(error.message, 'error');
    }
}

async function loadFavorites() {
    try {
        const result = await api('/favorites?limit=20') || {};
        const rawList = Array.isArray(result) ? result : (result.favorites || result.data || result.items || []);
        const list = rawList.map(item => (item?.seriesId && typeof item.seriesId === 'object') ? item.seriesId : item).filter(Boolean);
        const favEl = $('#favorites-list');
        if (favEl) {
            favEl.innerHTML = list.map(s => card(s)).join('') || '<p>Save stories from the player to build your library.</p>';
            initializeSeriesCoverImages(favEl);
            applyLowDataMediaGuard(favEl);
        }
    } catch (error) {
        toast(error.message, 'error');
    }
}

async function toggleFavorite() {
    if (!state.currentSeries) return toast('Open a story first', 'error');
    try {
        const result = await api(`/favorites/${state.currentSeries._id}/toggle`, { method: 'POST' });
        if (result) {
            toast(result.saved ? 'Added to favorites' : 'Removed from favorites', 'success');
            invalidateContentCaches(['user:me', 'favorites']);
            loadFavorites().catch(() => {});
        }
    } catch (error) {
        toast(error.message, 'error');
    }
}

function loadSettings() {
    const settings = JSON.parse(localStorage.getItem('afrostory-settings') || '{}');
    const langEl = $('#settings-language');
    if (langEl) langEl.value = settings.language || 'en';
    const notifEl = $('#settings-notifications');
    if (notifEl) notifEl.checked = settings.notifications !== false;
}

function saveSettings(event) {
    event.preventDefault();
    const langEl = $('#settings-language');
    const notifEl = $('#settings-notifications');
    localStorage.setItem('afrostory-settings', JSON.stringify({
        language: langEl ? langEl.value : 'en',
        notifications: notifEl ? notifEl.checked : true
    }));
    toast('Settings saved', 'success');
}

/* ============================================================================ */
/* GLOBAL EVENT DELEGATION & WATERFALL AD TRIGGERS */
/* ============================================================================ */
let lastOpenedEpisodeGuard = { id: null, at: 0 };

document.addEventListener('change', event => {
    try {
        const targetId = event.target.id;
        if (['genre-filter', 'sort-filter', 'culture-filter', 'cultural-filter', 'language-filter'].includes(targetId)) {
            loadDiscover();
        }
    } catch (e) {
        logFrontendError('filter_change_error', e.message, e.stack);
    }
});

document.addEventListener('submit', event => {
    const form = event.target;
    if (!form || typeof form.matches !== 'function') return;
    if (form.matches('#search-form, #library-search-form, #section-search form, [data-search-form]')) {
        event.preventDefault();
        const input = form.querySelector('input[type="search"], input[type="text"], input:not([type="hidden"])');
        executeSearch(input ? input.value : '');
    }
});

document.addEventListener('click', async event => {
    try {
        // Rewarded ad clicks are handled directly by public/js/ads.js
        if (event.target.closest('[data-robins-rewarded], [data-rs-rewarded]')) {
            return;
        }

        if (event.target.closest('#mobile-more-btn')) {
            event.preventDefault();
            applyAdminVisibility();
            $('#mobile-more-sheet')?.classList.remove('hidden');
            return;
        }

        if (event.target.id === 'mobile-more-sheet' || event.target.closest('.sheet-item')) {
            $('#mobile-more-sheet')?.classList.add('hidden');
        }

        // Open Creator Profile when clicking creator pill/link in Watch Feed or Discover
        const creatorProfileTrigger = event.target.closest('[data-open-creator-profile]');
        if (creatorProfileTrigger) {
            event.preventDefault();
            event.stopPropagation();
            const cId = creatorProfileTrigger.dataset.openCreatorProfile;
            if (cId) await openCreatorProfile(cId);
            return;
        }

        if (event.target.closest('[data-action="back-to-my-profile"]')) {
            event.preventDefault();
            await loadProfile(true);
            return;
        }

        const toggleCreatorFollowBtn = event.target.closest('[data-action="toggle-follow-creator"]');
        if (toggleCreatorFollowBtn && !toggleCreatorFollowBtn.disabled) {
            event.preventDefault();
            const cId = toggleCreatorFollowBtn.dataset.creator || state.viewingCreatorId;
            if (cId) {
                const currentlyFollowing = toggleCreatorFollowBtn.dataset.following === 'true';
                toggleCreatorFollowBtn.disabled = true;
                toggleCreatorFollowBtn.textContent = 'Updating...';
                try {
                    const res = await api(`/creators/${encodeURIComponent(cId)}/follow`, {
                        method: currentlyFollowing ? 'DELETE' : 'POST'
                    });
                    const nextFollowing = Boolean(res?.isFollowing ?? !currentlyFollowing);
                    toast(nextFollowing ? 'Following creator!' : 'Unfollowed creator', 'success');
                    toggleCreatorFollowBtn.dataset.following = String(nextFollowing);
                    toggleCreatorFollowBtn.textContent = nextFollowing ? 'Following ✓' : 'Follow creator';
                    invalidateContentCaches([`creator:public:${cId}`]);
                    state.feedEpisodes.forEach(ep => {
                        if (String(ep.seriesId?.creatorId?._id) === String(cId)) ep.isFollowing = nextFollowing;
                    });
                } catch (err) {
                    toggleCreatorFollowBtn.textContent = currentlyFollowing ? 'Following ✓' : 'Follow creator';
                    toast(err.message, 'error');
                } finally {
                    toggleCreatorFollowBtn.disabled = false;
                }
            }
            return;
        }

        // Next Episode button in Watch Feed
        if (event.target.closest('[data-action="next-episode"]')) {
            event.preventDefault();
            const feedContainer = $('#tiktok-feed');
            if (feedContainer) {
                feedContainer.scrollBy({ top: feedContainer.clientHeight, behavior: 'smooth' });
            }
            return;
        }

        const toggleCompleteBtn = event.target.closest('[data-action="toggle-series-complete"]');
        if (toggleCompleteBtn) {
            event.preventDefault();
            event.stopPropagation();
            const sId = toggleCompleteBtn.dataset.seriesId;
            const isComp = toggleCompleteBtn.dataset.completed === 'true';
            await toggleSeriesCompletion(sId, isComp);
            invalidateContentCaches(['series', 'discover']);
            return;
        }

        const section = event.target.closest('[data-section]');
        if (section) {
            setSection(section.dataset.section);
            return;
        }

        const series = event.target.closest('[data-series-id]');
        if (series) {
            const innerControl = event.target.closest('button, a, input, select');
            if (!innerControl || innerControl === series) {
                event.preventDefault();
                await openSeries(series.dataset.seriesId);
                return;
            }
        }

        const episodeRow = event.target.closest('[data-episode-id]');
        if (episodeRow && !episodeRow.closest('.feed-video-card')) {
            const innerControl = event.target.closest('button, a, input, select');
            if (!innerControl || innerControl === episodeRow) {
                const epId = episodeRow.dataset.episodeId;
                const now = Date.now();
                if (epId && !(lastOpenedEpisodeGuard.id === epId && (now - lastOpenedEpisodeGuard.at) < 250)) {
                    lastOpenedEpisodeGuard = { id: epId, at: now };
                    $('#ep-drawer-sheet')?.classList.add('hidden');
                    await openEpisode(epId);
                }
                return;
            }
        }

        if (event.target.closest('[data-action="view-followers"]')) loadFollowersList();

        const likeBtn = event.target.closest('[data-action="toggle-like"]');
        if (likeBtn && !likeBtn.disabled) {
            event.preventDefault();
            const epId = likeBtn.dataset.episodeId;
            likeBtn.disabled = true;
            try {
                const res = await api(`/episodes/${epId}/like/toggle`, { method: 'POST' });
                if (res) {
                    const svg = likeBtn.querySelector('svg');
                    const span = likeBtn.querySelector('.like-count-text');
                    if (res.isLiked) {
                        if (svg) {
                            svg.setAttribute('fill', '#e74c3c');
                            svg.setAttribute('color', '#e74c3c');
                        }
                    } else {
                        if (svg) {
                            svg.setAttribute('fill', 'none');
                            svg.setAttribute('color', 'currentColor');
                        }
                    }
                    if (span) span.textContent = formatViews(res.likeCount || 0);
                    const epObj = state.feedEpisodes.find(e => String(e._id) === String(epId));
                    if (epObj) {
                        epObj.isLiked = res.isLiked;
                        epObj.likeCount = res.likeCount;
                    }
                }
            } catch (err) {
                toast(err.message, 'error');
            } finally {
                likeBtn.disabled = false;
            }
        }

        const rateBtn = event.target.closest('[data-action="rate-episode"]');
        if (rateBtn) {
            event.preventDefault();
            const epId = rateBtn.dataset.episodeId;
            if (window.Swal) {
                const { value: rating } = await Swal.fire({
                    title: 'Rate this story',
                    input: 'select',
                    inputOptions: { '5': '5 Stars - Excellent', '4': '4 Stars - Good', '3': '3 Stars - Average', '2': '2 Stars - Poor', '1': '1 Star - Terrible' },
                    inputPlaceholder: 'Select a rating',
                    showCancelButton: true,
                    background: '#1b1b1b',
                    color: '#f5f5f5',
                    confirmButtonColor: '#d4a017'
                });
                if (rating) {
                    try {
                        const rateRes = await api(`/episodes/${epId}/rate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rating: Number(rating) }) });
                        const epObj = state.feedEpisodes.find(e => String(e._id) === String(epId));
                        if (epObj) {
                            const prevCount = Number(epObj.ratingCount || 0);
                            const prevAvg = Number(epObj.rating || 0);
                            epObj.ratingCount = Number(rateRes?.ratingCount ?? (prevCount + 1));
                            epObj.rating = Number(rateRes?.rating ?? (((prevAvg * prevCount) + Number(rating)) / Math.max(1, epObj.ratingCount)));
                            const feedCard = document.querySelector(`.feed-video-card[data-episode-id="${epId}"] .feed-stats-line`);
                            if (feedCard) {
                                feedCard.innerHTML = `${formatRating(epObj.rating, epObj.ratingCount)} &nbsp;·&nbsp; 👁 ${formatViews(epObj.totalViews || 0)} views`;
                            }
                        }
                        toast('Rating saved successfully!', 'success');
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                }
            } else {
                toast('Rating system is initializing, try again.', 'info');
            }
        }

        const replyCommentBtn = event.target.closest('[data-reply-comment]');
        if (replyCommentBtn) {
            event.preventDefault();
            const input = $('#comment-input');
            const username = replyCommentBtn.dataset.replyUser || '';
            if (input) {
                input.focus();
                if (username && !input.value.startsWith(`@${username}`)) {
                    input.value = `@${username} ${input.value}`.trimStart();
                }
            }
        }

        const followBtn = event.target.closest('[data-action="follow-creator"]');
        if (followBtn && !followBtn.disabled) {
            event.preventDefault();
            const creatorId = followBtn.dataset.creator;
            if (creatorId && creatorId !== 'undefined') {
                const isFollowing = followBtn.dataset.following === 'true' ||
                    state.feedEpisodes.some(ep =>
                        String(ep.seriesId?.creatorId?._id) === String(creatorId) && ep.isFollowing
                    );
                $$(`[data-action="follow-creator"][data-creator="${creatorId}"]`).forEach(btn => {
                    btn.disabled = true;
                    const iconBadge = btn.matches('.follow-badge-icon') ? btn : btn.querySelector('.follow-badge-icon');
                    if (iconBadge) {
                        iconBadge.innerHTML = '<span style="font-size:10px; font-weight:900; color:#0b0b0b;">···</span>';
                    }
                    if (!iconBadge) {
                        btn.textContent = 'Updating...';
                    }
                });

                try {
                    const res = await api(`/creators/${creatorId}/follow`, {
                        method: isFollowing ? 'DELETE' : 'POST'
                    });
                    const nextFollowing = Boolean(res?.isFollowing ?? !isFollowing);
                    toast(nextFollowing ? 'Following creator!' : 'Unfollowed creator', 'success');
                    invalidateContentCaches([`creator:public:${creatorId}`]);

                    state.feedEpisodes.forEach(ep => {
                        if (String(ep.seriesId?.creatorId?._id) === String(creatorId)) {
                            ep.isFollowing = nextFollowing;
                        }
                    });

                    $$(`[data-action="follow-creator"][data-creator="${creatorId}"]`).forEach(btn => {
                        const iconBadge = btn.matches('.follow-badge-icon') ? btn : btn.querySelector('.follow-badge-icon');
                        if (iconBadge) {
                            iconBadge.outerHTML = buildFollowBadgeMarkup(nextFollowing, creatorId);
                        }
                        if (!iconBadge) {
                            btn.disabled = nextFollowing;
                            btn.textContent = nextFollowing ? 'Following' : 'Follow creator';
                        }
                    });

                    emitAppEvent('afristory:follow-updated', { creatorId, isFollowing: nextFollowing });
                    loadCreator().catch(() => {});
                } catch (error) {
                    toast(error.message, 'error');
                    $$(`[data-action="follow-creator"][data-creator="${creatorId}"]`).forEach(btn => {
                        btn.disabled = false;
                        const iconBadge = btn.matches('.follow-badge-icon') ? btn : btn.querySelector('.follow-badge-icon');
                        if (iconBadge) {
                            iconBadge.outerHTML = buildFollowBadgeMarkup(isFollowing, creatorId);
                        }
                        if (!iconBadge) {
                            btn.textContent = isFollowing ? 'Following' : 'Follow creator';
                        }
                    });
                }
            }
        }

        const followUserBtn = event.target.closest('[data-action="follow-user"]');
        if (followUserBtn && !followUserBtn.disabled) {
            event.preventDefault();
            const targetUserId = followUserBtn.dataset.user;

            if (targetUserId && targetUserId !== 'undefined') {
                $$(`[data-action="follow-user"][data-user="${targetUserId}"]`).forEach(btn => {
                    btn.disabled = true;
                    btn.style.pointerEvents = 'none';
                    btn.textContent = 'Updating...';
                });

                try {
                    const res = await api(`/users/${targetUserId}/follow`, { method: 'POST' });

                    if (res && res.alreadyFollowing) {
                        toast('You already follow this user', 'info');
                    } else {
                        toast('Following user!', 'success');
                    }

                    $$(`[data-action="follow-user"][data-user="${targetUserId}"]`).forEach(btn => {
                        btn.textContent = 'Following';
                    });
                    loadCreator().catch(() => {});
                } catch (error) {
                    toast(error.message, 'error');
                    $$(`[data-action="follow-user"][data-user="${targetUserId}"]`).forEach(btn => {
                        btn.disabled = false;
                        btn.style.pointerEvents = 'auto';
                        btn.textContent = 'Follow Back';
                    });
                }
            }
        }

        if (event.target.closest('[data-action="back-to-discover"]')) loadDiscover();
        if (event.target.closest('[data-action="unlock-current"]')) unlockEpisode();
        if (event.target.closest('[data-action="refresh-discover"]')) {
            invalidateContentCaches(['discover', 'series']);
            loadDiscover();
        }
        if (event.target.closest('[data-action="refresh-creator-status"]')) loadCreator();
        if (event.target.closest('[data-action="buy-coins"]')) showPackages();
        if (event.target.closest('[data-action="buy-pass"]')) showSubscriptionPlans();

        if (event.target.closest('[data-action="minimize-upload"]')) {
            event.preventDefault();
            $('#upload-modal')?.classList.add('hidden');
            if ($('#upload-form')?.dataset.uploading === 'true') {
                $('#bg-upload-pill')?.classList.remove('hidden');
            }
            return;
        }
        if (event.target.closest('#bg-upload-pill')) {
            event.preventDefault();
            $('#upload-modal')?.classList.remove('hidden');
            return;
        }
        if (event.target.closest('[data-action="close-upload"]') || event.target.id === 'upload-modal') {
            if ($('#upload-form')?.dataset.uploading === 'true') {
                return toast('Episode upload is in progress — tap Minimize to browse while it finishes.', 'info');
            }
            const el = $('#upload-modal');
            if (el) el.classList.add('hidden');
        }
        if (event.target.closest('[data-action="close-series"]') || event.target.id === 'series-modal') {
            if ($('#series-form')?.dataset.uploading === 'true') {
                return toast('Series creation is in progress — please wait until it completes.', 'info');
            }
            const el = $('#series-modal');
            if (el) el.classList.add('hidden');
        }
        if (event.target.closest('[data-action="close-modal"]') || event.target.id === 'modal-root') {
            const el = $('#modal-root');
            if (el) el.classList.add('hidden');
        }
        if (
            event.target.closest('[data-action="close-notifications"]') ||
            event.target.id === 'notification-modal' ||
            event.target.id === 'notifications-modal'
        ) {
            const el = getNotificationModalElement();
            if (el) el.classList.add('hidden');
        }

        if (event.target.closest('[data-action="new-series"]')) {
            const el = $('#series-modal');
            if (el) el.classList.remove('hidden');
            bindFileSelectionPreviews();
        }
        if (event.target.closest('[data-action="open-upload"]')) {
            const el = $('#upload-modal');
            if (el) el.classList.remove('hidden');
            bindFileSelectionPreviews();
            loadCreator();
        }

        if (event.target.closest('[data-action="logout"]')) {
            try {
                localStorage.removeItem('token');
                localStorage.removeItem('authToken');
                localStorage.removeItem('afristory_token');
                await getCacheManager()?.clearAll?.().catch(() => {});
                await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
            } catch (err) {
                console.warn('Logout request failed silently');
            } finally {
                window.location.replace('/');
            }
            return;
        }

        if (event.target.closest('[data-action="profile"]')) loadProfile();
        if (event.target.closest('[data-action="edit-profile"]')) openProfileEditor();
        if (event.target.closest('[data-action="close-profile-edit"]')) {
            const el = $('#profile-edit-panel');
            if (el) el.classList.add('hidden');
        }

        if (event.target.closest('[data-action="notifications"], #notification-btn, #notifications-btn, #notif-btn, [data-notification-trigger]')) {
            event.preventDefault();
            await openNotificationsPanel();
            return;
        }

        if (event.target.closest('[data-action="read-all"]')) {
            try {
                const listEl = getNotificationListElement();
                listEl?.querySelectorAll('.notification-unread').forEach(el => {
                    el.classList.remove('notification-unread');
                    el.querySelector('[data-read-notification]')?.remove();
                });
                setNotificationBadgeCount(0);

                await api('/notifications/me/read-all', { method: 'PUT' }).catch(() =>
                    api('/notifications/me/read-all', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({})
                    })
                );
            } catch (error) {
                toast(error.message, 'error');
            }
        }

        const notification = event.target.closest('[data-read-notification]');
        if (notification) {
            const notifId = notification.dataset.readNotification;
            try {
                const itemEl = notification.closest('.notification-item');
                if (itemEl) itemEl.classList.remove('notification-unread');
                notification.remove();
                const listEl = getNotificationListElement();
                const remainingUnread = listEl ? listEl.querySelectorAll('.notification-unread').length : 0;
                setNotificationBadgeCount(remainingUnread);

                await api(`/notifications/${encodeURIComponent(notifId)}/read`, { method: 'PUT' }).catch(() =>
                    api(`/notifications/${encodeURIComponent(notifId)}/read`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({})
                    })
                );
            } catch (error) {
                toast(error.message, 'error');
            }
        }

        const deleteNotifBtn = event.target.closest('[data-delete-notification]');
        if (deleteNotifBtn) {
            event.preventDefault();
            const notifId = deleteNotifBtn.dataset.deleteNotification;
            if (notifId) {
                rememberDeletedNotificationIds([notifId]);
                const itemEl = deleteNotifBtn.closest('.notification-item');
                if (itemEl) itemEl.remove();

                const listEl = getNotificationListElement();
                if (listEl && !listEl.querySelector('.notification-item')) {
                    listEl.innerHTML = '<p>No new notifications</p>';
                }
                const remainingUnread = listEl ? listEl.querySelectorAll('.notification-unread').length : 0;
                setNotificationBadgeCount(remainingUnread);

                api(`/notifications/${encodeURIComponent(notifId)}`, { method: 'DELETE' })
                    .then(() => {
                        const remaining = [...getDeletedNotificationIds()].filter(id => id !== String(notifId));
                        if (remaining.length === 0) {
                            clearDeletedNotificationIds();
                        } else {
                            localStorage.setItem(DELETED_NOTIF_STORAGE_KEY, JSON.stringify(remaining));
                        }
                    })
                    .catch(() => api(`/notifications/me/${encodeURIComponent(notifId)}`, { method: 'DELETE' }))
                    .catch(() => api(`/notifications/${encodeURIComponent(notifId)}/read`, { method: 'PUT' }))
                    .catch(() => {});
            }
        }

        const unreadRow = event.target.closest('.notification-item.notification-unread');
        if (unreadRow && !event.target.closest('button')) {
            const readBtn = unreadRow.querySelector('[data-read-notification]');
            if (readBtn) readBtn.click();
        }

        if (event.target.closest('#clear-all-notifications-btn, [data-action="clear-notifications"]')) {
            event.preventDefault();
            await clearAllNotifications();
        }

        const historyLink = event.target.closest('[data-history-episode]');
        if (historyLink) openHistoryEpisode(historyLink.dataset.historySeries, historyLink.dataset.historyEpisode);

        if (event.target.closest('[data-action="save-current"]')) toggleFavorite();

        const tab = event.target.closest('[data-profile-tab]');
        if (tab) {
            $$('.profile-tab').forEach(item => item.classList.toggle('active', item === tab));
            $$('.profile-panel').forEach(panel => panel.classList.toggle('hidden', panel.id !== `profile-panel-${tab.dataset.profileTab}`));
        }

        const packageButton = event.target.closest('[data-package]');
        if (packageButton) {
            if (packageButton.dataset.loading === 'true') return;
            const packageKey = packageButton.dataset.package;
            const originalHtml = packageButton.innerHTML;
            const allPackageButtons = $$('#modal-root [data-package]');
            allPackageButtons.forEach(btn => {
                btn.disabled = true;
                btn.dataset.loading = 'true';
            });
            packageButton.innerHTML = `<strong>${esc(packageKey)}</strong><span>Opening Paystack...</span>`;

            try {
                const result = await api('/payment/initialize-transaction', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ packageKey })
                });
                if (result?.authorizationUrl) {
                    try {
                        localStorage.setItem(PENDING_PAYSTACK_KEY, JSON.stringify({
                            reference: result.reference,
                            packageKey: result.packageKey || packageKey,
                            coins: Number(result.coins || 0),
                            naira: Number(result.naira || 0),
                            initializedAt: Date.now()
                        }));
                    } catch (e) {}
                    window.location.href = result.authorizationUrl;
                    return;
                }
                throw new Error('Could not open Paystack checkout');
            } catch (error) {
                allPackageButtons.forEach(btn => {
                    btn.disabled = false;
                    delete btn.dataset.loading;
                });
                packageButton.innerHTML = originalHtml;
                toast(error.message, 'error');
            }
        }

        const tierButton = event.target.closest('[data-tier]');
        if (tierButton) {
            try {
                const res = await api('/vip/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ packageKey: tierButton.dataset.tier, paymentMethod: 'wallet' }) });
                const root = $('#modal-root');
                if (root) root.classList.add('hidden');
                toast(`${Number(res?.vipCreditsGranted || 0).toLocaleString()} VIP Unlock Credits added.`, 'success');
                await Promise.all([loadWallet(), loadRewards(), refreshNotificationBadge()]);
            } catch (error) {
                toast(error.message, 'error');
            }
        }
    } catch (globalError) {
        logFrontendError('click_handler_failure', globalError.message, globalError.stack);
    }
});

/* ============================================================================ */
/* ROBINS ADS REWARDED & ANTI-FREEZE LIFECYCLE HANDLERS */
/* ============================================================================ */
function pauseFeedForAd() {
    try {
        if (currentlyPlaying && !currentlyPlaying.paused) {
            currentlyPlaying.pause();
        }
        $$('#tiktok-feed video').forEach(v => {
            if (!v.paused) v.pause();
        });
    } catch (e) {}
}

function resetRewardedAdButtons(event) {
    const rawTarget = event?.target;
    const btn = (rawTarget && typeof rawTarget.closest === 'function')
        ? (rawTarget.closest('[data-robins-rewarded], [data-rs-rewarded]') || rawTarget)
        : null;

    const targets = btn ? [btn] : $$('[data-robins-loading], [data-rs-loading]');
    targets.forEach(el => {
        delete el.dataset.robinsLoading;
        delete el.dataset.rsLoading;
        delete el.dataset.robinsVerifying;
        el.disabled = false;
        if (el.dataset.originalHtml) {
            el.innerHTML = el.dataset.originalHtml;
        }
    });
}

async function handleRewardedAdComplete(event) {
    const rawTarget = event?.target;
    const btn = (rawTarget && typeof rawTarget.closest === 'function')
        ? (rawTarget.closest('[data-robins-rewarded], [data-rs-rewarded]') || rawTarget)
        : (event?.detail?.button || null);
    if (!btn) return;

    if (btn.dataset?.robinsVerifying === 'true') return;
    if (btn.dataset) btn.dataset.robinsVerifying = 'true';

    const receipt = {
        provider: 'robinsads',
        websiteId: '6b06e5d10354f7305a5bc51b',
        zoneId: '9824292',
        ...(event.detail || {})
    };

    try {
        // 1. Episode Unlock Logic
        if (btn.dataset?.action === 'waterfall-ad-unlock' || (btn.id && btn.id.startsWith('waterfall-ad-btn-'))) {
            const episodeId = btn.dataset.episodeId || state.currentEpisode?._id;
            if (!episodeId) return;

            const originalHtml = btn.dataset.originalHtml || btn.innerHTML;
            btn.dataset.originalHtml = originalHtml;

            delete btn.dataset.robinsLoading;
            delete btn.dataset.rsLoading;
            btn.disabled = true;
            btn.innerHTML = 'Verifying ad...';

            try {
                const unlockResult = await api('/wallet/unlock-episode', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ episodeId, method: 'AD', provider: 'ROBINS_ADS', receipt })
                });

                unlockFeedEpisodeInDOM(episodeId);
                showEpisodeUnlockFeedback(unlockResult, 0, 'AD');
                invalidateWatchHistoryCache();
                invalidateContentCaches(['episodes', 'user:me']);
                Promise.all([loadWallet(), refreshNotificationBadge()]).catch(() => {});
            } catch (error) {
                toast('Ad verification failed. You must watch the full ad to unlock.', 'error');
                btn.disabled = false;
                btn.innerHTML = originalHtml || 'Watch Ad to Unlock';
            }
            return;
        }

        // 2. Reward Claim Logic (Rewards Tab & Wallet Watch-Ad Buttons)
        const isWalletOrPromoAdBtn = btn.id === 'wallet-watch-ad-btn' || btn.id === 'watch-ad-earn-coins-btn' || btn.dataset?.purpose === 'PROMO_REWARD';
        let rewardId = btn.dataset?.rewardId || btn.dataset?.targetId || '';

        if (!rewardId && isWalletOrPromoAdBtn) {
            const latestRewards = state.rewards || (await api('/rewards/me').catch(() => null));
            const matchedReward = findWatchAdsReward(latestRewards?.rewards || []);
            if (matchedReward?._id) {
                rewardId = matchedReward._id;
                btn.dataset.rewardId = rewardId;
            }
        }

        if (rewardId || isWalletOrPromoAdBtn) {
            const originalHtml = btn.dataset.originalHtml || btn.innerHTML;
            btn.dataset.originalHtml = originalHtml;

            delete btn.dataset.robinsLoading;
            delete btn.dataset.rsLoading;
            btn.disabled = true;
            btn.textContent = 'Verifying ad...';

            try {
                const claimPath = rewardId
                    ? `/rewards/${encodeURIComponent(rewardId)}/claim`
                    : '/rewards/watch-ad/claim';

                await api(claimPath, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ method: 'AD', provider: 'ROBINS_ADS', receipt })
                });

                toast('+5 Promotional Coins verified and added to your wallet!', 'success');
                btn.innerHTML = originalHtml;
                await Promise.all([loadRewards(), loadWallet(), refreshNotificationBadge()]);
            } catch (error) {
                toast(error.message || 'Ad verification failed. You must watch the full ad to claim.', 'error');
                btn.disabled = false;
                btn.innerHTML = originalHtml;
            }
        }
    } finally {
        if (btn.dataset) delete btn.dataset.robinsVerifying;
    }
}

['robins:start', 'rs:start'].forEach(evt => {
    document.addEventListener(evt, pauseFeedForAd);
    window.addEventListener(evt, pauseFeedForAd);
});

['robins:closed', 'rs:closed', 'robins:error', 'rs:error'].forEach(evt => {
    document.addEventListener(evt, resetRewardedAdButtons);
    window.addEventListener(evt, resetRewardedAdButtons);
});

['robins:rewarded', 'rs:rewarded'].forEach(evt => {
    document.addEventListener(evt, handleRewardedAdComplete);
    window.addEventListener(evt, handleRewardedAdComplete);
});

const uploadForm = $('#upload-form');
if (uploadForm) uploadForm.addEventListener('submit', submitUpload);

const seriesForm = $('#series-form');
if (seriesForm) seriesForm.addEventListener('submit', submitSeries);

const profileForm = $('#profile-form');
if (profileForm) profileForm.addEventListener('submit', saveProfile);

const settingsForm = $('#settings-form');
if (settingsForm) settingsForm.addEventListener('submit', saveSettings);

const payoutForm = $('#payout-form');
if (payoutForm) {
    payoutForm.addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.target;
        const submitBtn = form.querySelector('button[type="submit"]');
        const values = Object.fromEntries(new FormData(form).entries());
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Saving payout details...';
        }
        try {
            const saved = await api('/creators/me/payout', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(values)
            }).catch(() => api('/creators/me/payout', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(values)
            }));
            const payout = saved?.payout || saved || values;
            const verified = ['VERIFIED', 'ACTIVE', 'APPROVED', 'READY'].includes(
                String(payout.payoutStatus || payout.status || '').toUpperCase()
            );
            syncPayoutStatusBadge(payout);
            emitAppEvent('afristory:payout-updated', { verified });
            toast(verified ? 'Payout account verified!' : 'Payout details saved and awaiting verification.', 'success');
        } catch (error) {
            toast(error.message || 'Could not save payout details', 'error');
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Save Payout Details';
            }
        }
    });
}

const commentForm = $('#comment-form');
if (commentForm) {
    commentForm.addEventListener('submit', async event => {
        event.preventDefault();
        const input = $('#comment-input');
        const submit = $('#comment-submit');
        if (!state.currentEpisode) return toast('Open an episode before commenting', 'error');
        if (!input || !input.value.trim()) return toast('Write a comment first', 'error');
        if (submit) {
            submit.disabled = true;
            submit.textContent = 'Posting...';
        }
        try {
            await api('/comments/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ episodeId: state.currentEpisode._id, text: input.value.trim() }) });
            input.value = '';
            await loadComments(state.currentEpisode._id, true);
            toast('Comment posted', 'success');
        } catch (error) {
            toast(error.message, 'error');
        } finally {
            if (submit) {
                submit.disabled = false;
                submit.textContent = 'Post';
            }
        }
    });
}

/* ============================================================================ */
/* EVENT-DRIVEN & ADAPTIVE VISIBILITY-AWARE SYNCHRONIZATION ENGINE */
/* ============================================================================ */
let isSyncingLiveState = false;
let lastSyncCompletedAt = 0;

function getAdaptiveSyncIntervalMs() {
    const dc = getDataController();
    const mode = dc?.getProfile?.() || dc?.getCurrentProfile?.() || dc?.getMode?.() || dc?.profile || 'ultra';
    if (mode === 'high') return 30000;
    if (mode === 'balanced') return 45000;
    return 90000;
}

async function syncLiveAppState({ force = false } = {}) {
    if (isSyncingLiveState || !state.user || document.visibilityState !== 'visible') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const now = Date.now();
    if (!force && (now - lastSyncCompletedAt) < 8000) return;

    await reconcilePendingPaystackPayment();

    const isUploading = $('#upload-form')?.dataset.uploading === 'true' || $('#series-form')?.dataset.uploading === 'true';
    if (isUploading) return;

    isSyncingLiveState = true;
    try {
        await refreshNotificationBadge();

        const notifModal = getNotificationModalElement();
        if (notifModal && !notifModal.classList.contains('hidden')) {
            await loadNotifications();
        }

        const activeSection = getActiveSectionName();
        if (activeSection === 'wallet') {
            await loadWallet();
        } else if (activeSection === 'rewards') {
            await loadRewards();
        } else if (activeSection === 'creator') {
            await loadCreator();
        } else if (activeSection === 'history') {
            await loadHistory();
        } else if (activeSection === 'continue') {
            await loadContinue();
        }
        lastSyncCompletedAt = Date.now();
    } catch (e) {
    } finally {
        isSyncingLiveState = false;
    }
}

let liveSyncTimerId = null;

function scheduleAdaptiveLiveSync() {
    if (liveSyncTimerId) {
        clearTimeout(liveSyncTimerId);
        liveSyncTimerId = null;
    }
    if (document.visibilityState !== 'visible') return;
    liveSyncTimerId = setTimeout(async () => {
        await syncLiveAppState();
        scheduleAdaptiveLiveSync();
    }, getAdaptiveSyncIntervalMs());
}

scheduleAdaptiveLiveSync();

window.addEventListener('afristory:data-mode-changed', () => {
    syncServiceWorkerDataMode();
    scheduleAdaptiveLiveSync();
});

window.addEventListener('focus', () => syncLiveAppState({ force: false }));
window.addEventListener('pageshow', () => {
    reconcilePendingPaystackPayment();
});
window.addEventListener('online', () => {
    syncLiveAppState({ force: true });
    scheduleAdaptiveLiveSync();
});
window.addEventListener('afristory:sync-requested', () => syncLiveAppState({ force: true }));
window.addEventListener('afrostory:sync-requested', () => syncLiveAppState({ force: true }));

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
        syncLiveAppState({ force: false });
        scheduleAdaptiveLiveSync();
    } else if (liveSyncTimerId) {
        clearTimeout(liveSyncTimerId);
        liveSyncTimerId = null;
    }
});

window.addEventListener('hashchange', () => {
    if (suppressHashSync) return;
    const name = location.hash.slice(1).split('?')[0];
    if (['discover', 'search', 'watch', 'history', 'wallet', 'rewards', 'creator', 'admin', 'profile', 'trending', 'continue', 'favorites', 'settings'].includes(name)) {
        setSection(name);
    }
});

window.addEventListener('webpushr_subscriber_id', function (e) {
    if (e.detail) {
        localStorage.setItem('afrostory_webpushr_sid', e.detail);
        if (state.user) {
            api('/notifications/push/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sid: e.detail })
            }).catch(err => logFrontendError('webpushr_event_registration', err.message, ''));
        }
    }
});

async function registerAfriStoryServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        if (reg.active) {
            syncServiceWorkerDataMode();
        }
        navigator.serviceWorker.addEventListener('controllerchange', syncServiceWorkerDataMode);
    } catch (e) {}
}

async function boot() {
    try {
        getDataController()?.init?.();
        window.AfriStoryDataMonitor?.init?.();
        applyLowDataMediaGuard(document.body);
        registerAfriStoryServiceWorker();

        state.user = await api('/auth/me').catch(() => null);
        renderHeaderUser(state.user);
        applyAdminVisibility();

        if (state.user) {
            try {
                const savedSid = localStorage.getItem('afrostory_webpushr_sid');
                if (savedSid) {
                    api('/notifications/push/register', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ sid: savedSid })
                    }).catch(err => logFrontendError('webpushr_cache_registration', err.message, ''));
                }

                if (typeof window.webpushr === 'function') {
                    window.webpushr('fetch_id', function (sid) {
                        if (sid) {
                            localStorage.setItem('afrostory_webpushr_sid', sid);
                            api('/notifications/push/register', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ sid })
                            }).catch(err => logFrontendError('webpushr_active_registration', err.message, ''));
                        }
                    });
                }
            } catch (err) {
                logFrontendError('webpushr_initialization', err.message, '');
            }
        }

        ensureClassificationControls();
        bindFileSelectionPreviews();
        const initialSection = (location.hash.slice(1).split('?')[0]) || 'discover';
        if (initialSection === 'discover') {
            await loadDiscover().catch(e => console.warn(e));
        }

        Promise.allSettled([
            refreshNotificationBadge(),
            state.user ? loadWallet() : Promise.resolve(),
            initialSection === 'rewards' && state.user ? loadRewards() : Promise.resolve()
        ]);

        if (state.user && extractPaystackReturnReference().reference) {
            await reconcilePendingPaystackPayment();
        }

        setupLazyLoading();
        refreshAdsBridge();
        return true;
    } catch (error) {
        logFrontendError('boot_failure', error.message, error.stack);
        return true;
    }
}

(async () => {
    if (await boot()) {
        setSection((location.hash.slice(1).split('?')[0]) || 'discover');
    }
})();
