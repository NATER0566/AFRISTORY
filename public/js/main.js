const API = '/api';
const PREVIEW_LIMIT = 5; // Seconds of gripping hook preview before the video locks
const PENDING_PAYSTACK_KEY = 'afrostory_pending_paystack';
const LEGACY_PENDING_PAYSTACK_KEY = 'afristory_pending_paystack_tx';
const DEFAULT_CANCELLED_PAYMENT_MSG = 'Your payment was closed before completion, so your coins could not be credited.';
const FALLBACK_POSTER_URL = 'https://images.unsplash.com/photo-1539650116574-75c0c6d73f6e?auto=format&fit=max&w=480&q=70';

const state = {
    user: null,
    profile: null,
    wallet: null,
    rewards: null,
    series: [],
    discoverEpisodes: [],
    creatorSeries: [],
    episodes: [],
    currentSeries: null,
    currentEpisode: null,
    hls: null,
    recommendedEpisodes: [],
    feedEpisodes: [],
    feedPage: 1,
    feedHasMore: true,
    feedLoading: false,
    coinRateNaira: 2,
    viewingSeriesId: null,
    viewingCreatorId: null,
    viewingCreatorData: null,
    watchProgress: new Map()
};

const $ = (selector, root = document) => (root ? root.querySelector(selector) : null);
const $$ = (selector, root = document) => (root ? [...root.querySelectorAll(selector)] : []);

const getDC = () => window.AfriStoryDataController || window.AfristoryDataController || window.dataController || null;
const getRM = () => window.AfriStoryRequestManager || window.AfristoryRequestManager || window.requestManager || null;
const getCM = () => window.AfriStoryCacheManager || window.AfristoryCacheManager || window.cacheManager || null;
const getDM = () => window.AfriStoryDataMonitor || window.AfristoryDataMonitor || window.dataMonitor || null;

function getActiveDataMode() {
    const dc = getDC();
    return dc?.getProfile?.() || dc?.getMode?.() || 'ultra';
}

function getMaxVideoHeightForMode(mode = getActiveDataMode()) {
    if (mode === 'high') return 720;
    if (mode === 'balanced') return 480;
    return 240; // Ultra Data Saver default cap
}

function emitAppEvent(name, detail = {}) {
    try {
        window.dispatchEvent(new CustomEvent(name, { detail }));
        if (name.startsWith('afrostory:')) {
            window.dispatchEvent(new CustomEvent(name.replace(/^afrostory:/, 'afristory:'), { detail }));
        } else if (name.startsWith('afristory:')) {
            window.dispatchEvent(new CustomEvent(name.replace(/^afristory:/, 'afrostory:'), { detail }));
        }
    } catch (e) {}
}

function refreshAdsBridge() {
    try {
        window.AfriStoryAds?.refresh?.().catch?.(() => {});
    } catch (e) {}
}

/* ============================================================================ */
/* ADMIN VISIBILITY CHECKER */
/* ============================================================================ */
function applyAdminVisibility() {
    const isAdmin = Boolean(
        state.user &&
        (state.user.isAdmin === true || String(state.user.role || '').toLowerCase() === 'admin')
    );

    const desktopBtn = $('#desktop-admin-btn');
    if (desktopBtn) {
        desktopBtn.classList.toggle('hidden', !isAdmin);
        desktopBtn.style.display = isAdmin ? 'flex' : 'none';
    }

    const mobileBtn = $('#mobile-admin-btn');
    if (mobileBtn) {
        mobileBtn.classList.toggle('hidden', !isAdmin);
        mobileBtn.style.display = isAdmin ? 'flex' : 'none';
    }
}

/* ============================================================================ */
/* FRONTEND ERROR LOGGING TO RENDER BACKEND (DEDUPLICATED) */
/* ============================================================================ */
const recentClientErrorKeys = new Map();

async function logFrontendError(type, message, stack) {
    if (!state.user || !(state.user.isAdmin === true || String(state.user.role || '').toLowerCase() === 'admin')) return;
    const dedupeKey = `${type}:${String(message || '').slice(0, 120)}`;
    const now = Date.now();
    const lastSent = recentClientErrorKeys.get(dedupeKey) || 0;
    if (now - lastSent < 60000) return;
    recentClientErrorKeys.set(dedupeKey, now);

    try {
        console.error(`[Frontend Error Caught]: ${type} - ${message}`);
        await fetch('/api/admin/log-client-error', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                type,
                message,
                stack,
                userId: state.user._id,
                url: window.location.href,
                time: new Date().toISOString()
            })
        });
    } catch (e) {}
}

window.addEventListener('error', (event) => {
    logFrontendError('uncaught_error', event.message, event.error ? event.error.stack : '');
});

window.addEventListener('unhandledrejection', (event) => {
    const msg = event.reason ? (event.reason.message || String(event.reason)) : 'Unknown';
    if (event.reason?.name === 'AbortError' || msg.includes('interrupted by a call to pause')) return;
    logFrontendError('unhandled_promise', msg, event.reason ? event.reason.stack : '');
});

/* ============================================================================ */
/* NON-BLOCKING, DEDUPLICATED & CACHE-AWARE API WRAPPER */
/* ============================================================================ */
const CACHEABLE_GET_PREFIXES = [
    '/series/discover',
    '/series/',
    '/episodes/feed',
    '/episodes/',
    '/creators/',
    '/payment/packages'
];

function isCacheableGetPath(path) {
    if (!CACHEABLE_GET_PREFIXES.some(prefix => path.startsWith(prefix))) return false;
    return !/\/(watch|record-view|comments|unlock|like|rate|me\/)/.test(path);
}

const api = async (path, options = {}) => {
    const normalizedPath = path.startsWith('/api') ? path.slice(4) || '/' : (path.startsWith('/') ? path : `/${path}`);
    const controller = new AbortController();
    const timeoutMs = Number(options.timeout) > 0 ? Number(options.timeout) : 15000;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const method = (options.method || 'GET').toUpperCase();
    const cm = getCM();
    const rm = getRM();
    const dm = getDM();
    const dataMode = getActiveDataMode();
    const cacheKey = `api:${dataMode}:${normalizedPath}`;
    const startTime = performance.now();

    try {
        if (method === 'GET' && !options.skipCache && isCacheableGetPath(normalizedPath) && cm?.get) {
            const cached = await cm.get(cacheKey).catch(() => null);
            if (cached !== null && cached !== undefined) return cached;
        }

        const { timeout, isExplicitLogout, skipCache, dedupeGroup, ...restOptions } = options;
        const headers = new Headers(restOptions.headers || {});
        if (!headers.has('X-Data-Mode')) {
            headers.set('X-Data-Mode', dataMode);
        }
        if (!headers.has('X-Data-Profile')) {
            headers.set('X-Data-Profile', dataMode);
        }

        const fetchOptions = {
            credentials: 'include',
            signal: controller.signal,
            ...restOptions,
            headers
        };

        if (method === 'GET' && !fetchOptions.cache) {
            fetchOptions.cache = 'no-cache';
        }

        const fullUrl = `${API}${normalizedPath}`;
        let response;
        if (rm?.request) {
            response = await rm.request(fullUrl, {
                ...fetchOptions,
                dedupeKey: `${method}:${dataMode}:${normalizedPath}`,
                group: dedupeGroup || normalizedPath.split('/')[1] || 'api'
            });
        } else if (rm?.fetch) {
            response = await rm.fetch(fullUrl, fetchOptions);
        } else {
            response = await fetch(fullUrl, fetchOptions);
        }

        dm?.recordResponse?.(normalizedPath, response);

        const duration = performance.now() - startTime;
        if (duration > 3500) {
            logFrontendError('performance_warning', `Slow API call: ${normalizedPath} took ${Math.round(duration)}ms`, '');
        }

        const data = await response.json().catch(() => ({}));

        if (response.status === 401) {
            if (isExplicitLogout) window.location.replace('/');
            return null;
        }

        if (!response.ok || data.success === false) {
            throw new Error(data.message || 'Request failed');
        }

        const result = data.data !== undefined ? data.data : data;

        const isEmptySeriesPayload = normalizedPath.startsWith('/series/discover')
            && Array.isArray(result?.series)
            && result.series.length === 0;

        if (method === 'GET' && !isEmptySeriesPayload && isCacheableGetPath(normalizedPath) && cm?.set) {
            cm.set(cacheKey, result, { ttlMs: 120000 }).catch(() => {});
        } else if (method !== 'GET' && (cm?.invalidateByPrefix || cm?.invalidatePrefix)) {
            const invalidate = cm.invalidateByPrefix || cm.invalidatePrefix;
            invalidate.call(cm, `api:${dataMode}:/series`).catch(() => {});
            invalidate.call(cm, `api:${dataMode}:/episodes`).catch(() => {});
            invalidate.call(cm, `api:${dataMode}:/creators`).catch(() => {});
        }

        return result;
    } catch (error) {
        if (error.name === 'AbortError') throw new Error('Request timeout');
        throw error;
    } finally {
        clearTimeout(timeoutId);
    }
};

const esc = value => {
    if (value == null) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

const image = (value, options = {}) => {
    if (!value || typeof value !== 'string') {
        return 'https://images.unsplash.com/photo-1539650116574-75c0c6d73f6e?auto=format&fit=crop&w=360&q=65';
    }
    if (options.preserveAspect || options.uncropped) return value;
    const dc = getDC();
    const mode = getActiveDataMode();
    const targetWidth = Number(options.width) || (mode === 'ultra' ? 240 : mode === 'balanced' ? 360 : 480);

    if (dc?.optimizeImageUrl) {
        return dc.optimizeImageUrl(value, targetWidth);
    }
    if (dc?.getOptimizedImageUrl) {
        return dc.getOptimizedImageUrl(value, { ...options, width: targetWidth });
    }
    if (value.includes('unsplash.com')) {
        try {
            const url = new URL(value);
            url.searchParams.set('auto', 'format');
            url.searchParams.set('fit', 'crop');
            url.searchParams.set('w', String(targetWidth));
            url.searchParams.set('q', mode === 'ultra' ? '60' : '70');
            return url.toString();
        } catch (e) {
            return value;
        }
    }
    if (value.includes('cloudinary.com')) {
        const quality = mode === 'ultra' ? 'q_auto:eco' : 'q_auto';
        return value.replace('/upload/', `/upload/${quality},f_auto,w_${targetWidth}/`);
    }
    return value;
};

function seriesCoverImage(value) {
    if (!value || typeof value !== 'string') {
        return FALLBACK_POSTER_URL;
    }
    const dc = getDC();
    const mode = getActiveDataMode();
    const targetWidth = mode === 'ultra' ? 320 : mode === 'balanced' ? 480 : 600;

    if (dc?.optimizeImageUrl) {
        return dc.optimizeImageUrl(value, targetWidth);
    }
    if (value.includes('unsplash.com')) {
        try {
            const url = new URL(value);
            url.searchParams.set('auto', 'format');
            url.searchParams.set('fit', 'max');
            url.searchParams.set('w', String(targetWidth));
            url.searchParams.set('q', mode === 'ultra' ? '60' : '75');
            return url.toString();
        } catch (e) {
            return value;
        }
    }
    if (value.includes('cloudinary.com')) {
        const quality = mode === 'ultra' ? 'q_auto:eco' : 'q_auto';
        return value.replace('/upload/', `/upload/${quality},f_auto,w_${targetWidth},c_limit/`);
    }
    return value;
}

function getRawSeriesCover(series) {
    if (!series || typeof series !== 'object') return '';
    return series.rawCoverImage || series.coverImage || series.coverUrl || series.posterUrl || series.thumbnailUrl || '';
}

/* ============================================================================ */
/* HOOK PREVIEW & EPISODE ORDER HELPERS */
/* ============================================================================ */
function getEpisodeHookStart(episode) {
    if (!episode) return 0;
    if (Number.isFinite(Number(episode.hookStart)) && Number(episode.hookStart) > 0) {
        return Number(episode.hookStart);
    }
    const rawUrl = episode.originalMediaUrl || episode.mediaUrl || episode.videoUrl || episode.hlsUrl || '';
    const hashMatch = String(rawUrl).match(/#t=(\d+(?:\.\d+)?)/i);
    if (hashMatch) return Number(hashMatch[1]) || 0;
    return 0;
}

function getCleanMediaUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    return rawUrl.split('#')[0].trim();
}

function stripCloudinaryVideoTransform(rawUrl) {
    const clean = getCleanMediaUrl(rawUrl);
    if (!clean || !clean.includes('res.cloudinary.com') || !clean.includes('/video/upload/')) {
        return '';
    }
    const parts = clean.split('/video/upload/');
    if (parts.length !== 2) return '';
    const rest = parts[1];
    const slashIdx = rest.indexOf('/');
    if (slashIdx === -1) return '';
    const firstSeg = rest.slice(0, slashIdx);
    if (/^v\d+$/.test(firstSeg)) return clean;
    if (/(^|,)(c_|w_|h_|g_|q_|f_|ar_|dpr_|e_|so_|eo_|sp_|br_|vc_|ac_)/.test(firstSeg)) {
        const directUrl = `${parts[0]}/video/upload/${rest.slice(slashIdx + 1)}`;
        return directUrl.replace(/\.m3u8(\?.*)?$/i, '.mp4$1');
    }
    return '';
}

function deriveCloudinaryVideoPoster(rawUrl, frameTime = 0.5) {
    const direct = stripCloudinaryVideoTransform(rawUrl) || getCleanMediaUrl(rawUrl);
    if (!direct || !direct.includes('res.cloudinary.com') || !direct.includes('/video/upload/')) {
        return '';
    }
    const offset = Math.max(0, Number(frameTime) || 0.5).toFixed(1);
    return direct
        .replace('/video/upload/', `/video/upload/so_${offset},w_320,q_auto:eco,f_webp/`)
        .replace(/\.(mp4|webm|mov|m3u8)(\?.*)?$/i, '.webp$2');
}

function getEpisodeThumbnailUrl(episode, series = null) {
    if (!episode || typeof episode !== 'object') return FALLBACK_POSTER_URL;
    const explicitThumb = episode.thumbnailUrl || episode.posterUrl || episode.coverImage || episode.hookFrameUrl;
    if (explicitThumb && typeof explicitThumb === 'string') {
        return seriesCoverImage(explicitThumb);
    }
    const hookStart = getEpisodeHookStart(episode);
    const frameTime = hookStart > 0 ? hookStart : 0.5;
    const rawVideo = episode.originalMediaUrl || episode.mediaUrl || episode.videoUrl || '';
    const cloudinaryFrame = deriveCloudinaryVideoPoster(rawVideo, frameTime);
    if (cloudinaryFrame) return cloudinaryFrame;

    const parentSeries = series || ((episode.seriesId && typeof episode.seriesId === 'object') ? episode.seriesId : null);
    const seriesCover = getRawSeriesCover(parentSeries);
    return seriesCover ? seriesCoverImage(seriesCover) : FALLBACK_POSTER_URL;
}

function getEpisodeCardVideoUrl(episode) {
    if (!episode || typeof episode !== 'object') return '';
    const rawCandidates = [
        episode.hls240Url,
        episode.lowResUrl,
        episode.originalMediaUrl,
        episode.mediaUrl,
        episode.videoUrl,
        episode.hlsUrl,
        episode.fileUrl,
        episode.streamUrl
    ];

    const cleaned = [];
    for (const raw of rawCandidates) {
        const clean = getCleanMediaUrl(raw);
        if (clean && !cleaned.includes(clean)) cleaned.push(clean);
        const direct = stripCloudinaryVideoTransform(raw);
        if (direct && !cleaned.includes(direct)) cleaned.push(direct);
    }

    const directMp4 = cleaned.find(u => !/\.m3u8(\?.*)?$/i.test(u));
    return directMp4 || cleaned[0] || '';
}

function getEpisodeCandidateMediaUrls(episode, mode = getActiveDataMode()) {
    if (!episode) return [];
    const rawList = mode === 'ultra'
        ? [
            episode.hls240Url,
            episode.lowResUrl,
            episode.hlsUrl,
            episode.videoUrl,
            episode.mediaUrl,
            episode.originalMediaUrl,
            episode.fileUrl,
            episode.streamUrl
        ]
        : [
            episode.hlsUrl,
            episode.originalMediaUrl,
            episode.mediaUrl,
            episode.videoUrl,
            episode.lowResUrl,
            episode.hls240Url,
            episode.fileUrl,
            episode.streamUrl
        ];

    const seen = new Set();
    const candidates = [];
    const addCandidate = (url) => {
        const clean = getCleanMediaUrl(url);
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            candidates.push(clean);
        }
    };

    for (const raw of rawList) {
        addCandidate(raw);
        const untransformed = stripCloudinaryVideoTransform(raw);
        if (untransformed) addCandidate(untransformed);
    }

    return candidates;
}

function sortSeriesEpisodes(episodes) {
    return [...episodes].sort((a, b) => {
        const numA = Number(a.episodeNumber);
        const numB = Number(b.episodeNumber);
        if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
            return numA - numB;
        }
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
    });
}

function isSeriesCompleted(series) {
    if (!series) return false;
    return Boolean(
        series.isCompleted === true ||
        series.completed === true ||
        String(series.status || '').toUpperCase() === 'COMPLETED'
    );
}

/* ============================================================================ */
/* FORMATTERS */
/* ============================================================================ */
function formatRating(rating, count) {
    if (!count || count === 0) return '★ No ratings';
    return `★ ${Number(rating).toFixed(1)} (${count})`;
}

function formatViews(views) {
    const v = Number(views) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
    if (v >= 1000) return (v / 1000).toFixed(1) + 'K';
    return v.toString();
}

function formatNaira(amount) {
    const num = Number(amount) || 0;
    return `₦${num.toLocaleString(undefined, { minimumFractionDigits: num % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

function formatDateTime(dateInput) {
    if (!dateInput) return '';
    const d = new Date(dateInput);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
    });
}

function formatFileSize(bytes) {
    const b = Number(bytes) || 0;
    if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    if (b >= 1024) return `${Math.round(b / 1024)} KB`;
    return `${b} B`;
}

function formatDurationSeconds(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
}

function getUserDisplayName(user) {
    return user?.profile?.displayName || user?.displayName || user?.username || 'Account';
}

function getUserAvatarUrl(user) {
    return user?.profile?.avatarUrl || user?.profileImage || user?.avatarUrl || null;
}

function renderHeaderUser(user = state.user) {
    const avatarWrap = $('#user-avatar');
    const nameEl = $('#user-name');
    if (!avatarWrap) return;
    const displayName = getUserDisplayName(user);
    const avatarUrl = getUserAvatarUrl(user);
    if (nameEl) {
        nameEl.textContent = displayName;
        nameEl.title = displayName;
    }
    if (avatarUrl) {
        avatarWrap.innerHTML = `<img src="${image(avatarUrl, { width: 96 })}" alt="${esc(displayName)}" loading="lazy" decoding="async" style="width: 100%; height: 100%; object-fit: cover; border-radius: 50%;"/>`;
    } else {
        const initial = (displayName || 'A').trim().charAt(0).toUpperCase() || 'A';
        avatarWrap.innerHTML = `<span class="profile-initial">${esc(initial)}</span>`;
    }
}

function toast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<span class="toast-icon"></span><span class="toast-message">${esc(message)}</span>`;
    $('#toast-region')?.appendChild(el);
    setTimeout(() => {
        el.style.animation = 'fadeOutToast 0.4s ease-out forwards';
        setTimeout(() => el.remove(), 400);
    }, 4000);
}

function setupLazyLoading() {
    if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting && entry.target.dataset.src) {
                    entry.target.src = entry.target.dataset.src;
                    delete entry.target.dataset.src;
                    observer.unobserve(entry.target);
                }
            });
        }, { rootMargin: '50px' });
        $$('[data-src]').forEach(el => observer.observe(el));
    }
    initializeSeriesCoverImages(document);
}

let discoverLoaded = false;
let suppressHashSync = false;

function getActiveSectionName() {
    const activeSection = document.querySelector('.app-section:not(.hidden)');
    if (activeSection && activeSection.id?.startsWith('section-')) {
        return activeSection.id.replace('section-', '');
    }
    return (location.hash.slice(1).split('?')[0]) || 'discover';
}

function setSection(name) {
    const cleanName = String(name || '').split('?')[0];
    if (!cleanName) return;

    if (cleanName !== 'profile') {
        state.viewingCreatorId = null;
        state.viewingCreatorData = null;
    }

    if (cleanName !== 'watch' && state.currentEpisode) {
        const activeVideo = currentlyPlaying || document.querySelector('.feed-video-card video');
        if (activeVideo) {
            saveProgressFeed(state.currentEpisode, activeVideo, false, true);
            activeVideo.pause();
            activeVideo._hls?.stopLoad?.();
        }
    }

    $$('.app-section').forEach(section => section.classList.toggle('hidden', section.id !== `section-${cleanName}`));
    $$('.nav-item[data-section]').forEach(item => item.classList.toggle('active', item.dataset.section === cleanName));
    $('#genre-filter')?.closest('.discover-filters')?.classList.toggle('hidden', cleanName !== 'discover');
    $('#save-current')?.classList.toggle('hidden', cleanName !== 'watch');
    $$('.modal-root').forEach(m => m.classList.add('hidden'));
    $('#mobile-more-sheet')?.classList.add('hidden');

    if ((location.hash.slice(1).split('?')[0]) !== cleanName) {
        suppressHashSync = true;
        location.hash = cleanName;
        setTimeout(() => { suppressHashSync = false; }, 0);
    }

    if (cleanName === 'discover') {
        const fallbackSeriesId = state.viewingSeriesId || state.currentSeries?._id || null;
        if (fallbackSeriesId) {
            openSeries(fallbackSeriesId, { silent: false, noScroll: true }).catch(() => loadDiscover());
        } else if (!discoverLoaded) {
            loadDiscover();
        }
    }
    if (cleanName === 'watch' && (!state.currentEpisode || !$('#tiktok-feed')?.children.length)) openDefaultFeed();
    if (cleanName === 'wallet') loadWallet();
    if (cleanName === 'rewards') loadRewards();
    if (cleanName === 'creator') loadCreator();
    if (cleanName === 'history') loadHistory();
    if (cleanName === 'continue') loadContinue();
    if (cleanName === 'favorites') loadFavorites();
    if (cleanName === 'trending') loadTrending();
    if (cleanName === 'settings') loadSettings();
    if (cleanName === 'profile' && !state.viewingCreatorId) loadProfile();

    refreshAdsBridge();
}

const episodeGenres = ['Action', 'Drama', 'Comedy', 'Romance', 'Thriller', 'Horror', 'Adventure', 'Family', 'Historical', 'Traditional', 'Documentary', 'Educational', 'Faith', 'Mystery', 'Other'];
const culturalCategories = ['Tiv', 'Igbo', 'Yoruba', 'Hausa', 'Idoma', 'Nupe', 'Fulani', 'Edo', 'Efik', 'Ibibio', 'Kanuri', 'Ijaw', 'Other African culture'];
const episodeLanguages = ['English', 'Tiv', 'Igbo', 'Yoruba', 'Hausa', 'Idoma', 'Edo', 'Efik', 'Ibibio', 'Nupe', 'Fulfulde', 'Kanuri', 'Ijaw', 'Other'];
function options(values) { return values.map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join(''); }

function ensureClassificationControls() {
    const filters = $('.discover-filters');
    if (filters) {
        const hasCultureFilter = Boolean(filters.querySelector('#culture-filter, #cultural-filter, select[name="culture"], select[name="culturalCategory"]'));
        const hasLanguageFilter = Boolean(filters.querySelector('#language-filter, select[name="language"]'))
            || Array.from(filters.querySelectorAll('label')).some(label => /\blanguage\b/i.test(label.textContent || ''));
        const controls = [];
        if (!hasCultureFilter) {
            controls.push(`<label>Culture<select id="culture-filter"><option value="">All cultures</option>${options(culturalCategories)}</select></label>`);
        }
        if (!hasLanguageFilter) {
            controls.push(`<label>Language<select id="language-filter"><option value="">All languages</option>${options(episodeLanguages)}</select></label>`);
        }
        if (controls.length) filters.insertAdjacentHTML('beforeend', controls.join(''));
    }
    const form = $('#upload-form');
    if (form && !$('#upload-genre')) {
        const access = form.querySelector('[name="access"]');
        if (access) {
            const anchor = access.closest('.studio-field') || access.closest('label') || access;
            anchor.insertAdjacentHTML('beforebegin', `
                <div class="studio-form-row">
                    <div class="studio-field">
                        <label class="studio-field-label" for="upload-genre"><span>Genre</span></label>
                        <select id="upload-genre" name="genre" required><option value="">Choose genre</option>${options(episodeGenres)}</select>
                    </div>
                    <div class="studio-field">
                        <label class="studio-field-label" for="upload-cultural-category"><span>Cultural Category</span></label>
                        <select id="upload-cultural-category" name="culturalCategory" required><option value="">Choose culture</option>${options(culturalCategories)}</select>
                    </div>
                </div>
                <div class="studio-form-row">
                    <div class="studio-field">
                        <label class="studio-field-label" for="upload-language"><span>Language</span></label>
                        <select id="upload-language" name="language" required><option value="">Choose language</option>${options(episodeLanguages)}</select>
                    </div>
                    <div class="studio-field">
                        <label class="studio-field-label" for="upload-tags"><span>Tags</span></label>
                        <input id="upload-tags" name="tags" maxlength="300" placeholder="family, tradition, Lagos">
                    </div>
                </div>
            `);
        }
    }
}

/* ============================================================================ */
/* SERIES & EPISODE CARDS (0-BYTE VIDEO THUMBNAIL CARDS — ULTRA LOW-DATA) */
/* ============================================================================ */
function ensureEpisodeCardVideoStyles() {
    if (document.getElementById('episode-card-video-styles')) return;
    const style = document.createElement('style');
    style.id = 'episode-card-video-styles';
    style.textContent = `
        .series-card.episode-card .card-image {
            position: relative !important;
            width: 100% !important;
            aspect-ratio: 9 / 14 !important;
            height: auto !important;
            min-height: 0 !important;
            max-height: none !important;
            background: #0a0a0d !important;
            overflow: hidden !important;
        }
        .series-card.episode-card .episode-card-thumb {
            position: absolute !important;
            inset: 0 !important;
            width: 100% !important;
            height: 100% !important;
            object-fit: cover !important;
            display: block !important;
            background: #0a0a0d !important;
        }
        .series-card.episode-card .episode-play-pill {
            position: absolute !important;
            right: 10px !important;
            bottom: 10px !important;
            width: 34px !important;
            height: 34px !important;
            border-radius: 50% !important;
            background: rgba(12, 12, 16, 0.78) !important;
            border: 1.5px solid #ffd24c !important;
            color: #ffd24c !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            font-size: 13px !important;
            z-index: 4 !important;
            pointer-events: none !important;
        }
    `;
    document.head.appendChild(style);
}

function setSeriesCoverAspect(img) {
    if (!img || !img.naturalWidth) return;

    const ratio = img.naturalWidth / (img.naturalHeight || 1);
    img.classList.toggle('is-full-bleed', ratio >= 0.82 && ratio <= 1.22);
    img.classList.toggle('is-adaptive-contain', ratio < 0.82 || ratio > 1.22);
}

function initializeSeriesCoverImages(container) {
    if (!container) return;
    container.querySelectorAll('.card-image-main').forEach(img => {
        img.onload = () => setSeriesCoverAspect(img);
        img.onerror = () => {
            const rawFallback = img.dataset.rawCover || '';
            if (rawFallback && img.src !== rawFallback) {
                img.dataset.rawCover = '';
                img.src = rawFallback;
                const backdrop = img.closest('.card-image')?.querySelector('.card-image-backdrop');
                if (backdrop) backdrop.style.backgroundImage = `url('${rawFallback}')`;
                return;
            }
            if (img.src !== FALLBACK_POSTER_URL) {
                img.src = FALLBACK_POSTER_URL;
            }
        };
        if (img.complete && img.naturalWidth) setSeriesCoverAspect(img);
    });
}

function sanitizeCssUrl(url) {
    return String(url || '').replace(/[\u0000-\u001f\u007f\\']/g, char => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

function card(series, opts = {}) {
    const completed = isSeriesCompleted(series);
    const safeTitle = esc(series.title);
    const rawCover = getRawSeriesCover(series);
    const safeCoverUrl = esc(sanitizeCssUrl(seriesCoverImage(rawCover)));
    const safeRawCover = esc(sanitizeCssUrl(rawCover));
    const statusBadge = completed
        ? `<span class="card-tag" style="background: rgba(34, 197, 94, 0.92); color: #09150e; font-weight: 800;">✓ COMPLETED</span>`
        : `<span class="card-tag">${esc(series.genre || 'SERIES')}</span>`;

    const creatorControls = opts.showCreatorControls
        ? `<div style="margin-top: 10px; padding-top: 10px; border-top: 1px solid #262626; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                <span style="font-size: 11px; font-weight: 700; color: ${completed ? '#22c55e' : '#d4a017'};">${completed ? '● Completed Series' : '● Ongoing Series'}</span>
                <button type="button" class="button button-quiet" data-action="toggle-series-complete" data-series-id="${esc(series._id)}" data-completed="${completed ? 'true' : 'false'}" style="padding: 5px 10px; font-size: 11px; border-color: ${completed ? '#444' : '#d4a017'}; color: ${completed ? '#ccc' : '#ffd24c'};">
                    ${completed ? 'Restore' : 'Mark Series Complete'}
                </button>
           </div>`
        : '';

    return `<article class="series-card" data-series-id="${esc(series._id)}">
        <div class="card-image">
            <div class="card-image-backdrop" style="background-image: url('${safeCoverUrl}')"></div>
            <img class="card-image-main" src="${safeCoverUrl}" data-raw-cover="${safeRawCover}" alt="${safeTitle}" loading="lazy" decoding="async" />
            ${statusBadge}
        </div>
        <div class="card-body">
            <h3 class="card-title">${safeTitle}</h3>
            <div class="card-meta">
                <span>${esc(series.language || 'English')} · ${esc(series.genre || 'Story')}</span>
                ${completed ? '<span style="color:#22c55e;">Completed</span>' : ''}
            </div>
            ${creatorControls}
        </div>
    </article>`;
}

function episodeCard(episode, tagOverride = null) {
    ensureEpisodeCardVideoStyles();
    const series = (episode.seriesId && typeof episode.seriesId === 'object') ? episode.seriesId : {};
    const creator = (series.creatorId && typeof series.creatorId === 'object') ? series.creatorId : {};
    const tagLabel = tagOverride || esc(episode.episodeNumber ? `EP ${episode.episodeNumber}` : (episode.genre || 'EPISODE'));
    const durationMin = Math.max(1, Math.round(Number(episode.duration || 0) / 60));

    const thumbUrl = esc(getEpisodeThumbnailUrl(episode, series));
    const fallbackSeriesCover = esc(seriesCoverImage(getRawSeriesCover(series)));

    return `<article class="series-card episode-card" data-episode-id="${esc(episode._id)}">
        <div class="card-image">
            <img class="episode-card-thumb" src="${thumbUrl}" data-fallback-src="${fallbackSeriesCover}" alt="${esc(episode.title || 'Episode')}" loading="lazy" decoding="async" onerror="if(this.dataset.fallbackSrc && this.src !== this.dataset.fallbackSrc){const next=this.dataset.fallbackSrc;this.dataset.fallbackSrc='';this.src=next;}else if(this.src !== '${FALLBACK_POSTER_URL}'){this.src='${FALLBACK_POSTER_URL}';}" />
            <span class="card-tag">${tagLabel}</span>
            <span class="episode-play-pill" aria-hidden="true">▶</span>
        </div>
        <div class="card-body">
            <h3 class="card-title">${esc(episode.title)}</h3>
            <p style="margin:0; font-size:12.5px; color:var(--text-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(series.title || 'Original Story')}${creator.brandName ? ` · @${esc(creator.brandName)}` : ''}</p>
            <div class="card-meta">
                <span>${esc(episode.language || 'English')} · ${durationMin}m</span>
                <span style="color:var(--gold-bright);">👁 ${formatViews(episode.totalViews || 0)}</span>
            </div>
        </div>
    </article>`;
}

function clearEpisodeCardPreviews() {
    // Episode cards now use 0-byte static thumbnails; kept as a safe no-op bridge for callers.
}

function observeEpisodeCardPreviews(grid) {
    if (!grid) return;
    getDC()?.guardMediaElement?.(grid);
}

function extractSeriesListFromPayload(result) {
    if (Array.isArray(result)) return result;
    if (!result || typeof result !== 'object') return [];
    if (Array.isArray(result.series)) return result.series;
    if (Array.isArray(result.items)) return result.items;
    if (Array.isArray(result.results)) return result.results;
    if (Array.isArray(result.data)) return result.data;
    return [];
}

function tokenizeFilterField(rawValue) {
    if (Array.isArray(rawValue)) {
        return rawValue.flatMap(v => tokenizeFilterField(v));
    }
    return String(rawValue || '')
        .split(',')
        .map(v => v.trim().toLowerCase())
        .filter(Boolean);
}

function matchesDiscoverFilters(series, filters = {}) {
    if (!series || typeof series !== 'object') return false;
    if (filters.genre) {
        const targetGenre = filters.genre.trim().toLowerCase();
        const genres = [
            ...tokenizeFilterField(series.genre),
            ...tokenizeFilterField(series.primaryGenre),
            ...tokenizeFilterField(series.secondaryGenres)
        ];
        if (!genres.includes(targetGenre)) return false;
    }
    if (filters.culturalCategory) {
        const targetCulture = filters.culturalCategory.trim().toLowerCase();
        const cultures = [
            ...tokenizeFilterField(series.culture),
            ...tokenizeFilterField(series.culturalCategory)
        ];
        if (!cultures.includes(targetCulture)) return false;
    }
    if (filters.language) {
        const targetLang = filters.language.trim().toLowerCase();
        const langs = tokenizeFilterField(series.language);
        if (!langs.includes(targetLang)) return false;
    }
    return true;
}

function deriveSeriesFromEpisodes(episodes = [], filters = {}) {
    const seen = new Set();
    const derived = [];
    for (const ep of episodes) {
        const s = ep?.seriesId;
        if (!s || typeof s !== 'object' || !s._id) continue;
        const id = String(s._id);
        if (seen.has(id)) continue;
        const mergedMeta = {
            ...s,
            genre: s.genre || ep.genre,
            culture: (Array.isArray(s.culture) && s.culture.length > 0) ? s.culture : (s.culture || ep.culturalCategory),
            language: s.language || ep.language
        };
        if (!matchesDiscoverFilters(mergedMeta, filters)) continue;
        seen.add(id);
        derived.push(s);
    }
    return derived;
}

async function loadDiscover() {
    try {
        discoverLoaded = true;
        state.viewingSeriesId = null;
        document.body.classList.remove('series-detail-active');
        clearEpisodeCardPreviews();
        $('#discover-instruction')?.classList.remove('hidden');
        $('#featured-series')?.classList.add('hidden');

        const genre = ($('#genre-filter')?.value || '').trim();
        const culturalCategory = ($('#culture-filter')?.value || $('#cultural-filter')?.value || '').trim();
        const language = ($('#language-filter')?.value || '').trim();
        const sort = ($('#sort-filter')?.value || 'trending').trim();
        const activeFilters = { genre, culturalCategory, language };

        const params = new URLSearchParams({ page: 1, limit: 20, sort });
        if (genre) params.set('genre', genre);
        if (culturalCategory) {
            params.set('culturalCategory', culturalCategory);
            params.set('culture', culturalCategory);
        }
        if (language) params.set('language', language);

        const result = await api(`/series/discover/all?${params.toString()}`).catch(() => ({}));
        let seriesList = extractSeriesListFromPayload(result);

        if (seriesList.length === 0) {
            const altResult = await api(`/series?${params.toString()}`).catch(() => ({}));
            seriesList = extractSeriesListFromPayload(altResult);
        }

        if (seriesList.length === 0) {
            const epParams = new URLSearchParams({ sort: 'trending', limit: 20 });
            if (genre) epParams.set('genre', genre);
            if (culturalCategory) epParams.set('culturalCategory', culturalCategory);
            if (language) epParams.set('language', language);
            const sourceEpisodes = (await api(`/episodes/feed?${epParams.toString()}`).catch(() => ({})))?.episodes
                || state.feedEpisodes;
            seriesList = deriveSeriesFromEpisodes(sourceEpisodes, activeFilters);
        }

        if (seriesList.length === 0 && state.user) {
            let ownSeries = Array.isArray(state.creatorSeries) ? state.creatorSeries : [];
            if (ownSeries.length === 0) {
                const creatorProfile = await api('/creators/me/profile', { skipCache: true }).catch(() => null);
                if (creatorProfile?._id) {
                    const ownRes = await api(`/creators/${encodeURIComponent(creatorProfile._id)}/series?limit=20`).catch(() => ({}));
                    ownSeries = extractSeriesListFromPayload(ownRes);
                    state.creatorSeries = ownSeries;
                }
            }
            seriesList = ownSeries.filter(s => matchesDiscoverFilters(s, activeFilters));
        }

        state.series = seriesList;

        const seriesGrid = $('#series-grid');
        if (seriesGrid) {
            seriesGrid.innerHTML = state.series.map(s => card(s)).join('') || '<div class="empty-state" style="grid-column:1/-1;">No series match this filter yet.</div>';
            initializeSeriesCoverImages(seriesGrid);
            getDC()?.guardMediaElement?.(seriesGrid);
        }
    } catch (error) {
        toast(error.message, 'error');
    }
}

/* ============================================================================ */
/* SERIES COMPLETION / STATUS MANAGEMENT & ARCHIVE DRAWER SYNC */
/* ============================================================================ */
function renderSeriesArchiveDrawer(seriesList = state.creatorSeries) {
    const drawer = $('#series-archived-drawer');
    if (!drawer) return;

    const completedList = (Array.isArray(seriesList) ? seriesList : []).filter(isSeriesCompleted);
    const listTarget = drawer.querySelector('[data-archived-series-list], #archived-series-list, .archived-series-list') || drawer;

    if (completedList.length === 0) {
        listTarget.innerHTML = '<p style="color:#888; font-size:13px; margin:8px 0;">No completed series yet. Completed series move here so your upload dropdown stays focused on active stories.</p>';
        return;
    }

    listTarget.innerHTML = completedList.map(series => `
        <div class="data-row" data-archived-series-id="${esc(series._id)}" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 12px; border:1px solid #292929; border-radius:10px; background:rgba(255,255,255,0.02); margin-bottom:8px;">
            <div style="display:flex; align-items:center; gap:10px; min-width:0; flex:1;">
                <div style="width:44px; height:44px; border-radius:8px; background:#222 url('${image(getRawSeriesCover(series), { width: 120 })}') center/cover no-repeat; flex-shrink:0;"></div>
                <div style="min-width:0; flex:1;">
                    <strong style="display:block; color:#f5f5f5; font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(series.title)}</strong>
                    <span style="font-size:12px; color:#22c55e; font-weight:600;">✓ Completed · ${esc(series.genre || 'Series')}</span>
                </div>
            </div>
            <button type="button" class="button button-quiet" data-action="toggle-series-complete" data-series-id="${esc(series._id)}" data-completed="true" style="padding:6px 12px; font-size:12px; flex-shrink:0;">
                Restore
            </button>
        </div>
    `).join('');
}

function syncUploadSeriesDropdown(seriesList = state.creatorSeries, preferredSeriesId = null) {
    const uploadSelect = $('#upload-series') || $('#upload-form select[name="seriesId"]');
    if (!uploadSelect) return;

    const allSeries = Array.isArray(seriesList) ? seriesList : [];
    const activeSeries = allSeries.filter(item => !isSeriesCompleted(item));
    const listToRender = activeSeries.length > 0 ? activeSeries : allSeries;
    const previousVal = preferredSeriesId || uploadSelect.value;

    if (listToRender.length === 0) {
        uploadSelect.innerHTML = '<option value="">Create a series first</option>';
        return;
    }

    uploadSelect.innerHTML = listToRender.map(item => {
        const completedSuffix = isSeriesCompleted(item) ? ' (Completed — Restore to add episodes)' : '';
        return `<option value="${esc(item._id)}">${esc(item.title)}${completedSuffix}</option>`;
    }).join('');

    if (previousVal && listToRender.some(s => String(s._id) === String(previousVal))) {
        uploadSelect.value = previousVal;
    }
}

async function setSeriesCompletionStatus(seriesId, nextCompleted) {
    if (!seriesId) return;
    const targetCompleted = Boolean(nextCompleted);
    const nextStatus = targetCompleted ? 'COMPLETED' : 'ONGOING';

    $$(`[data-action="toggle-series-complete"][data-series-id="${seriesId}"]`).forEach(btn => {
        btn.disabled = true;
        btn.textContent = targetCompleted ? 'Completing...' : 'Restoring...';
    });

    try {
        const payload = {
            isCompleted: targetCompleted,
            completed: targetCompleted,
            status: nextStatus
        };

        const updatedRes = await api(`/series/${encodeURIComponent(seriesId)}/update`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        })
        .catch(() => api(`/series/${encodeURIComponent(seriesId)}/complete`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }))
        .catch(() => api(`/series/${encodeURIComponent(seriesId)}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }))
        .catch(() => api(`/series/${encodeURIComponent(seriesId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }));

        const updatedSeries = updatedRes?.series || updatedRes || {};
        if (state.currentSeries && String(state.currentSeries._id) === String(seriesId)) {
            state.currentSeries = { ...state.currentSeries, ...payload, ...updatedSeries };
        }
        state.series = state.series.map(s => String(s._id) === String(seriesId) ? { ...s, ...payload, ...updatedSeries } : s);
        state.creatorSeries = state.creatorSeries.map(s => String(s._id) === String(seriesId) ? { ...s, ...payload, ...updatedSeries } : s);

        syncUploadSeriesDropdown(state.creatorSeries);
        renderSeriesArchiveDrawer(state.creatorSeries);

        emitAppEvent('afristory:series-updated', { seriesId, isCompleted: targetCompleted, status: nextStatus });
        toast(targetCompleted ? 'Series marked as Completed!' : 'Series restored to Active!', 'success');

        if (typeof syncAfterContentMutation === 'function') {
            await syncAfterContentMutation({ seriesId });
        } else if (typeof loadCreator === 'function') {
            await loadCreator(seriesId);
        }
    } catch (error) {
        toast(error.message || 'Could not update series status', 'error');
        $$(`[data-action="toggle-series-complete"][data-series-id="${seriesId}"]`).forEach(btn => {
            btn.disabled = false;
            btn.textContent = targetCompleted ? 'Mark Series Complete' : 'Restore';
        });
    }
}

async function toggleSeriesCompletion(seriesId, currentCompleted) {
    return setSeriesCompletionStatus(seriesId, !Boolean(currentCompleted));
}

['afristory:set-series-status', 'afrostory:set-series-status'].forEach(evtName => {
    window.addEventListener(evtName, (event) => {
        const detail = event?.detail || {};
        const seriesId = detail.seriesId || detail.id;
        if (!seriesId) return;
        const nextCompleted = typeof detail.isCompleted === 'boolean'
            ? detail.isCompleted
            : String(detail.status || '').toUpperCase() === 'COMPLETED';
        setSeriesCompletionStatus(seriesId, nextCompleted);
    });
});

/* ============================================================================ */
/* TIKTOK STYLE FEED, CONTINUOUS AUTO-ADVANCE & 240p ULTRA SAVER STREAMING */
/* ============================================================================ */
function buildFollowBadgeMarkup(isFollowing, creatorId = '') {
    if (isFollowing) {
        return `<button type="button" class="follow-badge-icon" data-action="follow-creator" data-creator="${esc(creatorId)}" data-following="true" aria-label="Unfollow creator" title="Unfollow creator" style="position: absolute; bottom: -7px; left: 50%; transform: translateX(-50%); width: 22px; height: 22px; border-radius: 50%; background: #22c55e; color: #ffffff; border: 2px solid #0b0b0b; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.9); display: flex; align-items: center; justify-content: center; z-index: 6; transition: transform 0.18s ease, background 0.2s ease;">
            <svg viewBox="0 0 24 24" width="13" height="13" stroke="#ffffff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>
        </button>`;
    }
    return `<button type="button" class="follow-badge-icon" data-action="follow-creator" data-creator="${esc(creatorId)}" data-following="false" aria-label="Follow creator" title="Follow creator" style="position: absolute; bottom: -7px; left: 50%; transform: translateX(-50%); width: 22px; height: 22px; border-radius: 50%; background: linear-gradient(135deg, #ffd24c 0%, #d4a017 100%); color: #0b0b0b; border: 2px solid #0b0b0b; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.9), 0 0 0 1.5px rgba(255, 210, 76, 0.45); display: flex; align-items: center; justify-content: center; z-index: 6; transition: transform 0.18s ease, background 0.2s ease;">
        <svg viewBox="0 0 24 24" width="13" height="13" stroke="#0b0b0b" stroke-width="4.2" stroke-linecap="round" fill="none" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
    </button>`;
}

function ensureUnmutePill(videoEl) {
    const cardEl = videoEl?.closest('.feed-video-card');
    if (!cardEl || cardEl.querySelector('.unmute-pill')) return;
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'unmute-pill';
    pill.style.cssText = 'position:absolute; top:68px; right:18px; z-index:130; background:rgba(16,16,20,0.84); border:1px solid rgba(212,160,23,0.55); color:#ffd24c; border-radius:999px; padding:7px 14px; font-size:12.5px; font-weight:700; cursor:pointer;';
    pill.innerHTML = '🔇 Tap for sound';
    pill.addEventListener('click', (e) => {
        e.stopPropagation();
        videoEl.muted = false;
        videoEl.play().catch(() => {});
        pill.remove();
    });
    cardEl.appendChild(pill);
}

function updateFeedPlayTriggerState(videoEl, isPlaying) {
    const cardEl = videoEl?.closest('.feed-video-card');
    const trigger = cardEl?.querySelector('.feed-play-trigger');
    if (trigger) trigger.classList.toggle('hidden', Boolean(isPlaying));
    const backdrop = cardEl?.querySelector('.feed-card-poster-backdrop');
    if (backdrop) backdrop.classList.toggle('hidden', Boolean(isPlaying));
}

function safePlay(videoEl) {
    if (!videoEl) return;
    videoEl.dataset.afUserInitiated = '1';
    videoEl.playsInline = true;
    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('webkit-playsinline', '');
    videoEl.removeAttribute('poster');

    const hasUserActivation = Boolean(navigator.userActivation?.isActive);
    if (!hasUserActivation && !videoEl.muted) {
        videoEl.muted = true;
        ensureUnmutePill(videoEl);
    }

    const playPromise = videoEl.play();
    if (playPromise !== undefined) {
        playPromise.then(() => {
            videoEl.removeAttribute('poster');
            updateFeedPlayTriggerState(videoEl, true);
            if (!videoEl.muted) {
                videoEl.closest('.feed-video-card')?.querySelector('.unmute-pill')?.remove();
            } else {
                ensureUnmutePill(videoEl);
            }
        }).catch((err) => {
            if (err.name === 'AbortError') return;
            if (!videoEl.muted) {
                videoEl.muted = true;
                videoEl.play().then(() => {
                    videoEl.removeAttribute('poster');
                    updateFeedPlayTriggerState(videoEl, true);
                    ensureUnmutePill(videoEl);
                }).catch(() => {
                    updateFeedPlayTriggerState(videoEl, false);
                });
            } else {
                updateFeedPlayTriggerState(videoEl, false);
            }
        });
    }
}

function seekToHookIfNeeded(videoEl, episode) {
    if (!videoEl || !episode) return;
    if (!episode.hasAccess) {
        const hookStart = getEpisodeHookStart(episode);
        if (hookStart > 0 && videoEl.currentTime < hookStart) {
            try {
                if (Number.isFinite(videoEl.duration) && hookStart < videoEl.duration - 2) {
                    videoEl.currentTime = hookStart;
                }
            } catch (e) {}
        }
    } else if (Number(episode.lastPosition) > 1 && videoEl.currentTime < 1) {
        try {
            if (Number.isFinite(videoEl.duration) && Number(episode.lastPosition) < videoEl.duration - 2) {
                videoEl.currentTime = Number(episode.lastPosition);
            }
        } catch (e) {}
    }
}

function detachVideoSource(videoEl) {
    if (!videoEl) return;
    try {
        videoEl.pause();
        if (videoEl._hls) {
            videoEl._hls.destroy();
            videoEl._hls = null;
        }
        videoEl.removeAttribute('src');
        videoEl.removeAttribute('poster');
        videoEl.preload = 'none';
        delete videoEl.dataset.loaded;
        delete videoEl.dataset.candidateIndex;
        delete videoEl.dataset.allowMetadata;
        updateFeedPlayTriggerState(videoEl, false);
        videoEl.load();
    } catch (e) {}
}

function applyHlsQualityCap(hls, mode = getActiveDataMode()) {
    if (!hls || !Array.isArray(hls.levels) || hls.levels.length === 0) return;
    const maxHeight = getMaxVideoHeightForMode(mode);
    let capIndex = 0;
    hls.levels.forEach((lvl, levelIdx) => {
        if ((lvl.height || 0) <= maxHeight) capIndex = levelIdx;
    });
    hls.autoLevelCapping = capIndex;
    hls.startLevel = capIndex;
    hls.currentLevel = capIndex;
}

function applyMediaCandidateToVideo(videoEl, episode, candidates, startIndex = 0, autoPlayAfterLoad = false) {
    if (!videoEl || !Array.isArray(candidates) || candidates.length === 0) return;

    const dc = getDC();
    const mode = getActiveDataMode();
    const canPlayNativeHls = Boolean(videoEl.canPlayType('application/vnd.apple.mpegurl'));
    const canPlayHlsJs = Boolean(window.Hls && window.Hls.isSupported());

    let idx = startIndex;
    while (idx < candidates.length) {
        const url = candidates[idx];
        if (url.includes('.m3u8') && !canPlayNativeHls && !canPlayHlsJs) {
            idx += 1;
            continue;
        }
        break;
    }

    if (idx >= candidates.length) {
        delete videoEl.dataset.loaded;
        updateFeedPlayTriggerState(videoEl, false);
        toast('Video file is unavailable for this episode.', 'error');
        return;
    }

    let actualMediaUrl = candidates[idx];
    if (!actualMediaUrl.includes('.m3u8') && dc?.getOptimalVideoUrl) {
        actualMediaUrl = dc.getOptimalVideoUrl(actualMediaUrl, mode) || actualMediaUrl;
    }

    videoEl.dataset.loaded = 'true';
    videoEl.dataset.allowMetadata = '1';
    videoEl.dataset.candidateIndex = String(idx);
    videoEl.removeAttribute('poster');
    videoEl.preload = mode === 'ultra' ? 'metadata' : 'auto';
    videoEl.controls = false;
    videoEl.removeAttribute('controls');

    if (videoEl._hls) {
        videoEl._hls.destroy();
        videoEl._hls = null;
    }

    const tryNextCandidate = () => {
        const nextIndex = idx + 1;
        if (nextIndex < candidates.length) {
            applyMediaCandidateToVideo(videoEl, episode, candidates, nextIndex, !videoEl.paused || autoPlayAfterLoad);
        } else {
            delete videoEl.dataset.loaded;
            updateFeedPlayTriggerState(videoEl, false);
        }
    };

    videoEl.onerror = () => tryNextCandidate();

    if (actualMediaUrl.includes('.m3u8')) {
        if (canPlayNativeHls) {
            videoEl.src = actualMediaUrl;
        } else if (canPlayHlsJs) {
            const hls = new window.Hls({
                capLevelToPlayerSize: false,
                startLevel: 0,
                maxBufferLength: mode === 'ultra' ? 6 : mode === 'balanced' ? 12 : 20,
                maxMaxBufferLength: mode === 'ultra' ? 12 : mode === 'balanced' ? 24 : 40,
                backBufferLength: mode === 'ultra' ? 10 : 25
            });
            hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
                applyHlsQualityCap(hls, mode);
                if (autoPlayAfterLoad) safePlay(videoEl);
            });
            hls.on(window.Hls.Events.ERROR, (_, data) => {
                if (data?.fatal) {
                    hls.destroy();
                    videoEl._hls = null;
                    tryNextCandidate();
                }
            });
            hls.loadSource(actualMediaUrl);
            hls.attachMedia(videoEl);
            videoEl._hls = hls;
        }
    } else {
        videoEl.src = actualMediaUrl;
        videoEl.load();
    }

    if (episode) {
        videoEl.addEventListener('loadedmetadata', () => seekToHookIfNeeded(videoEl, episode), { once: true });
    }

    if (autoPlayAfterLoad) {
        safePlay(videoEl);
    }
}

async function attachVideoSource(videoEl, episode = null, autoPlayAfterLoad = false) {
    if (!videoEl || videoEl.dataset.loaded === 'true') return;
    const mode = getActiveDataMode();
    let targetEpisode = episode || videoEl._episodeData || null;
    let candidates = getEpisodeCandidateMediaUrls(targetEpisode, mode);

    if (candidates.length === 0 && videoEl.dataset.mediaUrl) {
        const cleanDataUrl = getCleanMediaUrl(videoEl.dataset.mediaUrl);
        if (cleanDataUrl) candidates.push(cleanDataUrl);
        const untransformed = stripCloudinaryVideoTransform(videoEl.dataset.mediaUrl);
        if (untransformed && !candidates.includes(untransformed)) candidates.push(untransformed);
    }

    if (candidates.length === 0 && targetEpisode?._id) {
        videoEl.dataset.loaded = 'loading';
        const fullRes = await api(`/episodes/${targetEpisode._id}`, { skipCache: true }).catch(() => null);
        const fullEp = fullRes?.episode || fullRes;
        if (fullEp && typeof fullEp === 'object') {
            targetEpisode = { ...targetEpisode, ...fullEp };
            videoEl._episodeData = targetEpisode;
            candidates = getEpisodeCandidateMediaUrls(targetEpisode, mode);
        }
    }

    if (candidates.length === 0) {
        delete videoEl.dataset.loaded;
        toast('No playable video URL found for this episode.', 'error');
        return;
    }

    applyMediaCandidateToVideo(videoEl, targetEpisode, candidates, 0, autoPlayAfterLoad);
}

['afristory:data-profile-changed', 'afrostory:data-profile-changed', 'afristory:data-mode-changed'].forEach(evtName => {
    window.addEventListener(evtName, () => {
        const mode = getActiveDataMode();
        $$('#tiktok-feed video').forEach(video => {
            if (video._hls) {
                applyHlsQualityCap(video._hls, mode);
            }
        });
    });
});

document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    if (currentlyPlaying && !currentlyPlaying.paused) {
        currentlyPlaying.pause();
    }
    $$('#tiktok-feed video').forEach(v => {
        if (!v.paused) v.pause();
        v._hls?.stopLoad?.();
    });
});

function cleanupFeedVideos() {
    $$('#tiktok-feed video').forEach(video => detachVideoSource(video));
}

let currentlyPlaying = null;
const feedObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        const video = entry.target.querySelector('video');
        if (!video) return;

        if (entry.isIntersecting) {
            if (currentlyPlaying && currentlyPlaying !== video) {
                currentlyPlaying.pause();
            }
            currentlyPlaying = video;
            const epId = entry.target.dataset.episodeId;
            const epData = state.feedEpisodes.find(e => String(e._id) === String(epId)) || video._episodeData || {};
            const mode = getActiveDataMode();

            const allCards = [...$$('#tiktok-feed .feed-video-card')];
            const activeIndex = allCards.indexOf(entry.target);
            const keepRadius = mode === 'ultra' ? 0 : 1;
            allCards.forEach((c, idx) => {
                if (Math.abs(idx - activeIndex) > keepRadius) {
                    detachVideoSource(c.querySelector('video'));
                }
            });

            if (activeIndex >= allCards.length - 2) {
                appendMoreWatchEpisodes().catch(() => {});
            }

            state.currentEpisode = epData;
            state.currentSeries = epData.seriesId && typeof epData.seriesId === 'object' ? epData.seriesId : { _id: epData.seriesId };
            loadComments(epData._id);

            if (typeof entry.target._triggerPlayback === 'function') {
                entry.target._triggerPlayback();
            } else if (video.dataset.loaded !== 'true') {
                attachVideoSource(video, epData, true);
            } else {
                safePlay(video);
            }
        } else {
            if (!video.paused) video.pause();
            if (getActiveDataMode() === 'ultra') {
                detachVideoSource(video);
            }
        }
    });
}, { threshold: 0.6 });

/* ============================================================================ */
/* CONTINUOUS EPISODE-TO-SERIES AUTO-ADVANCE QUEUE */
/* ============================================================================ */
async function fetchNextSeriesEpisodesQueue(excludeEpisodeIds = new Set()) {
    const nextPage = (state.feedPage || 1) + 1;
    const feedRes = await api(`/episodes/feed?sort=trending&page=${nextPage}&limit=10`, { skipCache: true }).catch(() => null);
    const feedBatch = Array.isArray(feedRes?.episodes) ? feedRes.episodes : [];
    const unseenFeed = feedBatch.filter(ep => ep && ep._id && !excludeEpisodeIds.has(String(ep._id)));
    if (unseenFeed.length > 0) {
        state.feedPage = nextPage;
        return unseenFeed;
    }

    let candidateSeries = Array.isArray(state.series) && state.series.length > 0
        ? state.series
        : extractSeriesListFromPayload(await api('/series/discover/all?limit=20').catch(() => ({})));

    const currentSeriesId = String(state.currentSeries?._id || state.currentEpisode?.seriesId?._id || state.currentEpisode?.seriesId || '');
    const orderedSeries = [
        ...candidateSeries.filter(s => String(s._id) !== currentSeriesId),
        ...candidateSeries.filter(s => String(s._id) === currentSeriesId)
    ];

    for (const s of orderedSeries) {
        const epRes = await api(`/series/${encodeURIComponent(s._id)}/episodes?limit=20`).catch(() => ({}));
        const rawEps = Array.isArray(epRes) ? epRes : (epRes?.episodes || []);
        const sEpisodes = sortSeriesEpisodes(rawEps).map((ep, idx) => ({
            ...ep,
            episodeNumber: ep.episodeNumber || (idx + 1),
            seriesId: (ep.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId : s
        }));
        const unseen = sEpisodes.filter(ep => ep && ep._id && !excludeEpisodeIds.has(String(ep._id)));
        if (unseen.length > 0) {
            return unseen;
        }
    }

    if (orderedSeries.length > 0) {
        const firstSeries = orderedSeries[0];
        const epRes = await api(`/series/${encodeURIComponent(firstSeries._id)}/episodes?limit=20`).catch(() => ({}));
        const rawEps = Array.isArray(epRes) ? epRes : (epRes?.episodes || []);
        return sortSeriesEpisodes(rawEps).map((ep, idx) => ({
            ...ep,
            episodeNumber: ep.episodeNumber || (idx + 1),
            seriesId: (ep.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId : firstSeries
        }));
    }

    return [];
}

async function appendMoreWatchEpisodes() {
    const feedContainer = $('#tiktok-feed');
    if (!feedContainer || state.feedLoading) return 0;

    state.feedLoading = true;
    try {
        const cards = $$('.feed-video-card', feedContainer);
        const existingIds = new Set(state.feedEpisodes.map(e => String(e._id)));
        const nextBatch = await fetchNextSeriesEpisodesQueue(existingIds);
        if (!nextBatch.length) return 0;

        const hasActiveVip = Boolean(state.user?.subscriptionExpiresAt && new Date(state.user.subscriptionExpiresAt) > new Date());
        const normalizedBatch = hasActiveVip ? nextBatch.map(ep => ({ ...ep, hasAccess: true })) : nextBatch;

        const mountedIds = new Set(cards.map(c => String(c.dataset.episodeId)));
        const freshBatch = normalizedBatch.filter(ep => !mountedIds.has(String(ep._id)));
        if (freshBatch.length === 0) return 0;

        const startIdx = state.feedEpisodes.length;
        state.feedEpisodes.push(...freshBatch);

        freshBatch.forEach((ep, idx) => {
            const cardEl = createFeedEpisodeCard(ep, startIdx + idx, state.feedEpisodes.length);
            feedContainer.appendChild(cardEl);
            feedObserver.observe(cardEl);
        });

        refreshAdsBridge();
        return freshBatch.length;
    } finally {
        state.feedLoading = false;
    }
}

async function advanceToNextWatchEpisode(currentEpisodeId = null) {
    const feedContainer = $('#tiktok-feed');
    if (!feedContainer) return;

    let cards = $$('.feed-video-card', feedContainer);
    const activeId = String(currentEpisodeId || state.currentEpisode?._id || '');
    const currentIndex = cards.findIndex(c => String(c.dataset.episodeId) === activeId);

    if (currentIndex >= 0 && currentIndex + 1 < cards.length) {
        const nextCard = cards[currentIndex + 1];
        feedContainer.scrollTo({ top: nextCard.offsetTop, behavior: 'smooth' });
        if (typeof nextCard._triggerPlayback === 'function') {
            nextCard._triggerPlayback();
        }
        return;
    }

    const addedCount = await appendMoreWatchEpisodes();
    if (addedCount > 0) {
        cards = $$('.feed-video-card', feedContainer);
        const targetNextCard = cards[currentIndex + 1] || cards[cards.length - addedCount];
        if (targetNextCard) {
            const nextSeriesTitle = targetNextCard.dataset.seriesTitle;
            if (nextSeriesTitle) {
                toast(`Up Next: ${nextSeriesTitle}`, 'info');
            }
            feedContainer.scrollTo({ top: targetNextCard.offsetTop, behavior: 'smooth' });
            if (typeof targetNextCard._triggerPlayback === 'function') {
                targetNextCard._triggerPlayback();
            }
        }
    }
}

window.advanceToNextWatchEpisode = advanceToNextWatchEpisode;

let isFetchingFeed = false;

async function openDefaultFeed() {
    if (isFetchingFeed) return;
    isFetchingFeed = true;
    try {
        state.feedPage = 1;
        const feedData = await api('/episodes/feed?sort=trending&page=1&limit=10') || {};
        const feedContainer = $('#tiktok-feed');
        if (feedData.episodes && feedData.episodes.length > 0) {
            await openEpisode(feedData.episodes[0]._id, feedData.episodes);
        } else if (feedContainer) {
            feedContainer.innerHTML = '<p style="text-align:center; margin-top:50px;">No stories available right now.</p>';
        }
    } catch (e) {
        toast('Could not load feed.', 'error');
    } finally {
        isFetchingFeed = false;
    }
}

async function openSeries(id, options = {}) {
    try {
        const cleanId = encodeURIComponent(String(id || '').trim());
        if (!cleanId) throw new Error('Missing series ID');

        const [rawSeries, episodesData] = await Promise.all([
            api(`/series/${cleanId}`).catch(() => null),
            api(`/series/${cleanId}/episodes?limit=20`).catch(() => ({}))
        ]);

        const cachedSeries = state.series.find(s => String(s._id) === String(id))
            || state.creatorSeries.find(s => String(s._id) === String(id))
            || (state.currentSeries && String(state.currentSeries._id) === String(id) ? state.currentSeries : null);

        const extractedSeries = rawSeries?.series || (rawSeries && rawSeries._id ? rawSeries : null);
        const seriesInfo = extractedSeries
            ? { ...(cachedSeries || {}), ...extractedSeries }
            : cachedSeries;
        if (!seriesInfo || !seriesInfo._id) throw new Error('Could not load series details');

        const inlineEpisodes = Array.isArray(seriesInfo.episodes) ? seriesInfo.episodes : [];
        const fetchedEpisodes = Array.isArray(episodesData)
            ? episodesData
            : (episodesData?.episodes || episodesData?.items || episodesData?.data || []);

        let rawEpisodesList = fetchedEpisodes.length > 0 ? fetchedEpisodes : inlineEpisodes;

        if (rawEpisodesList.length === 0) {
            const cachedSeriesEps = (state.episodes || []).filter(ep => {
                const epSeriesId = (ep?.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId._id : ep?.seriesId;
                return String(epSeriesId || '') === String(id);
            });
            const feedCacheMatches = (state.feedEpisodes || []).filter(ep => {
                const epSeriesId = (ep?.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId._id : ep?.seriesId;
                return String(epSeriesId || '') === String(id);
            });
            if (cachedSeriesEps.length >= feedCacheMatches.length && cachedSeriesEps.length > 0) {
                rawEpisodesList = cachedSeriesEps;
            } else if (feedCacheMatches.length > 0) {
                rawEpisodesList = feedCacheMatches;
            } else {
                const feedRes = await api('/episodes/feed?limit=20').catch(() => ({}));
                rawEpisodesList = (feedRes?.episodes || []).filter(ep => {
                    const epSeriesId = (ep?.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId._id : ep?.seriesId;
                    return String(epSeriesId || '') === String(id);
                });
            }
        }

        const episodes = sortSeriesEpisodes(rawEpisodesList).map(ep => ({
            ...ep,
            seriesId: (ep.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId : seriesInfo
        }));

        state.currentSeries = seriesInfo;
        state.episodes = episodes;
        state.viewingSeriesId = String(seriesInfo._id);
        discoverLoaded = true;

        if (!options.silent) {
            $$('.app-section').forEach(section => section.classList.toggle('hidden', section.id !== 'section-discover'));
            $$('.nav-item[data-section]').forEach(item => item.classList.toggle('active', item.dataset.section === 'discover'));
            document.body.classList.add('series-detail-active');
            $('#genre-filter')?.closest('.discover-filters')?.classList.remove('hidden');
            $('#save-current')?.classList.add('hidden');
            $('#discover-instruction')?.classList.add('hidden');
            $('#featured-series')?.classList.remove('hidden');
            clearEpisodeCardPreviews();
            if ((location.hash.slice(1).split('?')[0]) !== 'discover') {
                suppressHashSync = true;
                location.hash = 'discover';
                setTimeout(() => { suppressHashSync = false; }, 0);
            }
        }

        const completed = isSeriesCompleted(seriesInfo);
        const ownerUserId = seriesInfo.creatorId?.userId?._id || seriesInfo.creatorId?.userId || seriesInfo.userId;
        const creatorId = seriesInfo.creatorId?._id || '';
        const creatorName = seriesInfo.creatorId?.brandName || '';
        const isOwner = Boolean(state.user && ownerUserId && String(ownerUserId) === String(state.user._id));
        const fullUncroppedCover = seriesCoverImage(getRawSeriesCover(seriesInfo));
        const episodeCount = Math.max(episodes.length, Number(seriesInfo.episodeCount ?? seriesInfo.totalEpisodes ?? 0));
        const episodeFallbackDesc = episodes.find(ep => String(ep?.description || '').trim())?.description || '';
        const descriptionText = String(
            seriesInfo.description ||
            seriesInfo.synopsis ||
            seriesInfo.summary ||
            seriesInfo.storyline ||
            episodeFallbackDesc ||
            ''
        ).trim();

        const featured = $('#featured-series');
        if (featured) {
            featured.classList.remove('hidden');
            featured.innerHTML = `
                <article class="featured-card" style="background: linear-gradient(145deg, rgba(22,22,26,0.98) 0%, rgba(12,12,14,0.99) 100%); border: 1px solid rgba(212,160,23,0.28); padding: 20px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:18px; position:relative; z-index:10;">
                        <button type="button" class="button button-quiet" data-action="back-to-discover">← Back to Series</button>
                        ${completed ? '<span style="background:rgba(34,197,94,0.2); border:1px solid #22c55e; color:#22c55e; font-size:12px; font-weight:700; padding:4px 12px; border-radius:999px;">✓ Completed Series</span>' : '<span style="background:rgba(212,160,23,0.16); border:1px solid rgba(212,160,23,0.5); color:#ffd24c; font-size:12px; font-weight:700; padding:4px 12px; border-radius:999px;">● Ongoing Series</span>'}
                    </div>
                    <div class="series-detail-hero" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:22px; align-items:start; position:relative; z-index:10;">
                        <div class="series-detail-cover-wrap" style="width:100%; max-height:460px; background:#0b0b0b; border-radius:14px; overflow:hidden; border:1px solid rgba(212,160,23,0.28); display:flex; align-items:center; justify-content:center;">
                            ${fullUncroppedCover
                                ? `<img src="${esc(fullUncroppedCover)}" alt="${esc(seriesInfo.title)}" style="width:100%; height:auto; max-height:460px; object-fit:contain; display:block;" loading="eager" decoding="async">`
                                : `<div style="padding:60px 20px; color:#777;">No Cover Image</div>`}
                        </div>
                        <div style="min-width:0;">
                            <p class="eyebrow">${esc(seriesInfo.genre || 'SERIES')}</p>
                            <h2 style="margin:4px 0 10px;">${esc(seriesInfo.title)}</h2>
                            <p style="max-width:620px; color:#d4d4d8; line-height:1.6;">${esc(descriptionText || 'No description available.')}</p>
                            <p style="color:#d4a017; margin-top:12px; font-weight:600;">${esc(seriesInfo.language || 'English')} &nbsp; · &nbsp; ${esc(seriesInfo.genre || 'Story')} &nbsp; · &nbsp; ${episodeCount} Episode${episodeCount === 1 ? '' : 's'}</p>
                            <div style="display:flex; gap:12px; flex-wrap:wrap; margin-top:18px;">
                                ${episodes.length > 0 ? `<button type="button" class="button button-primary" data-episode-id="${esc(episodes[0]._id)}">▶ Play Episode 1</button>` : ''}
                                ${creatorId ? `<button type="button" class="button button-quiet" data-open-creator-profile="${esc(creatorId)}">@${esc(creatorName || 'Creator')} Profile</button>` : ''}
                                ${isOwner ? `<button type="button" class="button button-quiet" data-action="toggle-series-complete" data-series-id="${esc(seriesInfo._id)}" data-completed="${completed ? 'true' : 'false'}">${completed ? 'Restore Series' : 'Mark Series Complete'}</button>` : ''}
                            </div>
                        </div>
                    </div>
                </article>
            `;
        }
        $('#discover-instruction')?.classList.add('hidden');

        const seriesGrid = $('#series-grid');
        if (seriesGrid) {
            if (episodes.length > 0) {
                seriesGrid.innerHTML = episodes.map((episode, index) => episodeCard(episode, `EPISODE ${episode.episodeNumber || (index + 1)}`)).join('');
            } else {
                seriesGrid.innerHTML = '<p style="grid-column: 1/-1;">This story has no episodes yet.</p>';
            }
            observeEpisodeCardPreviews(seriesGrid);
        }

        if (!options.silent && !options.noScroll) {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    } catch (e) {
        if (!options.silent) toast('Could not open story.', 'error');
    }
}

function createFeedEpisodeCard(episode, index, totalQueueLength) {
    const actualMediaUrl = getEpisodeCardVideoUrl(episode);
    const hookStart = getEpisodeHookStart(episode);
    const previewEnd = hookStart + PREVIEW_LIMIT;
    const epSeriesObj = (episode.seriesId && typeof episode.seriesId === 'object') ? episode.seriesId : {};
    const epSeriesId = epSeriesObj._id || episode.seriesId || '';
    const epSeriesTitle = epSeriesObj.title || state.currentSeries?.title || 'All Episodes';
    const totalEpsCount = epSeriesObj.totalEpisodes || state.currentSeries?.totalEpisodes || totalQueueLength;
    const cardPosterUrl = getEpisodeThumbnailUrl(episode, epSeriesObj);

    const cardEl = document.createElement('div');
    cardEl.className = 'feed-video-card';
    cardEl.dataset.episodeId = episode._id;
    if (epSeriesId) cardEl.dataset.seriesId = String(epSeriesId);
    cardEl.dataset.episodeNumber = String(episode.episodeNumber || (index + 1));
    cardEl.dataset.totalEpisodes = String(totalEpsCount);
    cardEl.dataset.seriesTitle = epSeriesTitle;
    cardEl.dataset.access = episode.hasAccess ? 'Free' : (episode.adUnlockable ? 'Ad' : 'Premium');

    let lockScreen = '';

    if (!episode.hasAccess) {
        lockScreen = `
        <div class="feed-lock-overlay hidden" id="lock-${episode._id}">
            <span class="lock-icon">◈</span>
            <h3>Premium Story</h3>
            <p>You've reached the end of the free preview. Unlock now to watch the full episode from the beginning.</p>
            <div style="display:flex; flex-direction:column; gap:12px; width: 85%; max-width: 300px;">
                <button type="button" id="waterfall-ad-btn-${episode._id}" data-robins-rewarded data-action="waterfall-ad-unlock" data-episode-id="${episode._id}" data-purpose="EPISODE_UNLOCK" data-target-id="${episode._id}" class="button button-accent" style="width:100%; display:flex; align-items:center; justify-content:center; gap:8px;">
                    <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                    <span>Watch Ad to Unlock</span>
                </button>
                <button type="button" class="button button-primary" data-action="unlock-current" style="width:100%;">
                    Use ${episode.coinCost || 10} Coins
                </button>
            </div>
        </div>`;
    }

    const creatorObj = episode.seriesId?.creatorId || {};
    const creatorId = creatorObj._id || '';
    const creatorName = creatorObj.brandName || 'AfriStory';
    const creatorImgUrl = creatorObj.profileImage || creatorObj.userId?.profileImage;
    const fallbackInitial = esc((creatorName || 'A')[0].toUpperCase());
    const profileDisplayHtml = creatorImgUrl
        ? `<img src="${image(creatorImgUrl, { width: 96 })}" alt="${esc(creatorName)}" loading="lazy" decoding="async" style="width: 100%; height: 100%; object-fit: cover; border-radius: 50%; display: block;">`
        : `<span style="font-weight:800; color:#fff; font-size:18px; line-height:1;">${fallbackInitial}</span>`;

    const epNumText = episode.episodeNumber ? `Episode ${episode.episodeNumber} · ` : '';
    const isFollowing = Boolean(episode.isFollowing);
    const followIconBadge = buildFollowBadgeMarkup(isFollowing, creatorId);

    cardEl.innerHTML = `
        <img class="feed-card-poster-backdrop" src="${esc(cardPosterUrl)}" alt="" loading="lazy" decoding="async" style="position:absolute; inset:0; width:100%; height:100%; object-fit:cover; filter:brightness(0.55); pointer-events:none; z-index:1;">
        <video preload="none" playsinline webkit-playsinline style="background:#040812; position:relative; z-index:2;"></video>
        <button type="button" class="feed-play-trigger" aria-label="Play episode video" style="position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); width:68px; height:68px; border-radius:50%; background:rgba(15,15,18,0.78); border:2px solid #ffd24c; color:#ffd24c; display:flex; align-items:center; justify-content:center; cursor:pointer; z-index:25; box-shadow:0 8px 28px rgba(0,0,0,0.65);">
            <svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
        </button>
        ${lockScreen}
        <div class="feed-overlay">
            <h3 style="margin:2px 0 0; font-size:18px; font-weight:700;">${esc(episode.title)}</h3>
            <p style="margin:2px 0 0; font-size:13.5px; opacity:0.9;">${epNumText}${esc(episode.seriesId?.title || '')}</p>
            <p class="feed-stats-line" style="margin:2px 0 0; font-size:12px; color:#d4a017;">
                ${formatRating(episode.rating, episode.ratingCount)} &nbsp;·&nbsp; 👁 ${formatViews(episode.totalViews || 0)} views
            </p>
        </div>
        <div class="feed-sidebar">
            <div class="feed-creator-actions">
                <button type="button" class="feed-avatar" ${creatorId ? `data-open-creator-profile="${esc(creatorId)}" data-creator-id="${esc(creatorId)}"` : 'disabled'} title="View ${esc(creatorName)}'s profile" aria-label="View ${esc(creatorName)}'s profile">
                    <span class="feed-avatar-image">
                        ${profileDisplayHtml}
                    </span>
                </button>
                ${creatorId ? `<span class="feed-follow-button">${followIconBadge}</span>` : ''}
            </div>
            <button type="button" class="feed-action-btn" data-action="toggle-like" data-episode-id="${episode._id}" title="Like">
                <svg viewBox="0 0 24 24" width="30" height="30" stroke="currentColor" stroke-width="2.5" fill="${episode.isLiked ? '#e74c3c' : 'none'}" color="${episode.isLiked ? '#e74c3c' : 'currentColor'}"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
                <span class="like-count-text">${formatViews(episode.likeCount || 0)}</span>
            </button>
            <button type="button" class="feed-action-btn" data-action="rate-episode" data-episode-id="${episode._id}" title="Rate">
                <svg viewBox="0 0 24 24" width="30" height="30" stroke="currentColor" stroke-width="2.5" fill="none"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                <span>Rate</span>
            </button>
            <button type="button" class="feed-action-btn" data-action="save-current" title="Save to Favorites">
                <svg viewBox="0 0 24 24" width="30" height="30" stroke="currentColor" stroke-width="2.5" fill="none"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path></svg>
                <span>Save</span>
            </button>
            <button type="button" class="feed-action-btn" onclick="document.getElementById('comments-sheet')?.classList.remove('hidden')" title="Comments">
                <svg viewBox="0 0 24 24" width="30" height="30" stroke="currentColor" stroke-width="2.5" fill="none"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path></svg>
                <span>Reply</span>
            </button>
            <button type="button" class="feed-action-btn" data-action="next-episode" data-episode-id="${episode._id}" title="Next Episode">
                <svg viewBox="0 0 24 24" width="28" height="28" stroke="#ffd24c" stroke-width="2.5" fill="none"><polyline points="6 9 12 15 18 9"></polyline></svg>
                <span style="color:#ffd24c;">Next</span>
            </button>
        </div>`;

    const videoEl = cardEl.querySelector('video');
    const playTriggerBtn = cardEl.querySelector('.feed-play-trigger');
    videoEl.controls = false;
    videoEl.removeAttribute('controls');
    videoEl.removeAttribute('poster');
    videoEl.removeAttribute('loop');
    videoEl.loop = false;
    videoEl.dataset.mediaUrl = actualMediaUrl;
    videoEl._episodeData = episode;

    const triggerPlayback = async () => {
        if (currentlyPlaying && currentlyPlaying !== videoEl) {
            currentlyPlaying.pause();
        }
        currentlyPlaying = videoEl;
        if (videoEl.dataset.loaded !== 'true') {
            await attachVideoSource(videoEl, episode, true);
            seekToHookIfNeeded(videoEl, episode);
        } else {
            safePlay(videoEl);
        }
    };
    cardEl._triggerPlayback = triggerPlayback;

    playTriggerBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        videoEl.muted = false;
        triggerPlayback();
    });

    videoEl.addEventListener('click', () => {
        if (videoEl.muted) {
            videoEl.muted = false;
            cardEl.querySelector('.unmute-pill')?.remove();
            if (videoEl.paused) triggerPlayback();
            return;
        }
        if (videoEl.dataset.loaded === 'true' && !videoEl.paused) {
            videoEl.pause();
            return;
        }
        triggerPlayback();
    });

    videoEl.addEventListener('play', () => {
        videoEl.removeAttribute('poster');
        updateFeedPlayTriggerState(videoEl, true);
        if (videoEl.dataset.loaded !== 'true') {
            triggerPlayback();
        }
    });

    videoEl.addEventListener('playing', () => {
        videoEl.removeAttribute('poster');
        updateFeedPlayTriggerState(videoEl, true);
    });

    let hasTrackedView = false;
    let lastSavedBucket = -1;

    videoEl.addEventListener('timeupdate', () => {
        if (!episode.hasAccess) {
            if (!hasTrackedView && (videoEl.currentTime - hookStart) >= 5) {
                hasTrackedView = true;
                api(`/episodes/${episode._id}/record-view`, { method: 'POST' }).catch(() => {});
            }

            if (videoEl.currentTime >= previewEnd) {
                if (Math.abs(videoEl.currentTime - previewEnd) > 1) {
                    videoEl.currentTime = previewEnd;
                }
                videoEl.pause();
                videoEl.removeAttribute('controls');
                const lockUI = cardEl.querySelector(`#lock-${episode._id}`);
                if (lockUI) lockUI.classList.remove('hidden');
            }
            return;
        }

        if (!hasTrackedView && videoEl.currentTime > 5) {
            hasTrackedView = true;
            api(`/episodes/${episode._id}/record-view`, { method: 'POST' }).catch(() => {});
        }

        const bucket = Math.floor(videoEl.currentTime / 5);
        if (bucket > lastSavedBucket && videoEl.currentTime > 1) {
            lastSavedBucket = bucket;
            const dur = (videoEl.duration && Number.isFinite(videoEl.duration)) ? videoEl.duration : (episode.duration || 0);
            const isDone = dur > 0 && (videoEl.currentTime / dur) >= 0.92;
            saveProgressFeed(episode, videoEl, isDone);
        }
    });

    videoEl.addEventListener('seeked', () => {
        if (episode.hasAccess) return;
        if (videoEl.currentTime >= previewEnd) {
            videoEl.pause();
            videoEl.currentTime = previewEnd;
            videoEl.removeAttribute('controls');
            const lockUI = cardEl.querySelector(`#lock-${episode._id}`);
            if (lockUI) lockUI.classList.remove('hidden');
        }
    });

    videoEl.addEventListener('pause', () => {
        updateFeedPlayTriggerState(videoEl, false);
        saveProgressFeed(episode, videoEl, false, true);
    });

    videoEl.addEventListener('ended', async () => {
        updateFeedPlayTriggerState(videoEl, false);
        await saveProgressFeed(episode, videoEl, true, true);
        await advanceToNextWatchEpisode(episode._id);
    });

    return cardEl;
}

let activeFeedRequestId = 0;

async function openEpisode(id, preloadedEpisodes = null) {
    const requestId = ++activeFeedRequestId;
    try {
        cleanupFeedVideos();
        currentlyPlaying = null;

        state.currentEpisode = { _id: id };
        setSection('watch');
        window.scrollTo({ top: 0, behavior: 'smooth' });

        const feedContainer = $('#tiktok-feed');
        if (!feedContainer) return;
        feedObserver.disconnect();
        feedContainer.innerHTML = '<div class="feed-loading"></div>';

        const rawEp = await api(`/episodes/${id}`, { skipCache: true }).catch(() => null);
        if (requestId !== activeFeedRequestId) return;

        const currentEp = rawEp?.episode || rawEp || {};
        if (!currentEp._id) currentEp._id = id;

        const targetSeriesId = (currentEp.seriesId && typeof currentEp.seriesId === 'object')
            ? currentEp.seriesId._id
            : (currentEp.seriesId || state.viewingSeriesId || state.currentSeries?._id || null);

        if (targetSeriesId && !state.viewingSeriesId) {
            state.viewingSeriesId = String(targetSeriesId);
        }

        let episodes = [];

        if (Array.isArray(preloadedEpisodes) && preloadedEpisodes.length > 0) {
            const startIndex = preloadedEpisodes.findIndex(ep => String(ep._id) === String(id));
            const ordered = startIndex > 0 ? preloadedEpisodes.slice(startIndex) : [...preloadedEpisodes];
            const filtered = ordered.filter(ep => String(ep._id) !== String(id));
            episodes = [currentEp, ...filtered];
        } else {
            const [seriesRes, feedRes] = await Promise.all([
                targetSeriesId ? api(`/series/${targetSeriesId}/episodes?limit=20`).catch(() => ({})) : Promise.resolve({}),
                api('/episodes/feed?sort=trending&limit=12').catch(() => ({}))
            ]);
            if (requestId !== activeFeedRequestId) return;

            const fetchedSeriesEps = Array.isArray(seriesRes)
                ? seriesRes
                : (seriesRes?.episodes || seriesRes?.items || seriesRes?.data || []);
            const fallbackCachedSeriesEps = (state.episodes || []).filter(ep => {
                const epSId = (ep?.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId._id : ep?.seriesId;
                return targetSeriesId && String(epSId || '') === String(targetSeriesId);
            });

            const rawSeriesEpisodes = sortSeriesEpisodes(
                fetchedSeriesEps.length > 0 ? fetchedSeriesEps : fallbackCachedSeriesEps
            );
            const seriesMeta = (currentEp.seriesId && typeof currentEp.seriesId === 'object')
                ? currentEp.seriesId
                : (state.currentSeries && String(state.currentSeries._id) === String(targetSeriesId) ? state.currentSeries : null);

            const normalizedSeriesEpisodes = rawSeriesEpisodes.map((ep, idx) => ({
                ...ep,
                episodeNumber: ep.episodeNumber || (idx + 1),
                seriesId: (ep.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId : (seriesMeta || ep.seriesId)
            }));

            const clickedIdx = normalizedSeriesEpisodes.findIndex(ep => String(ep._id) === String(id));
            let seriesQueue = [];
            if (clickedIdx !== -1) {
                const mergedFirst = {
                    ...normalizedSeriesEpisodes[clickedIdx],
                    ...currentEp,
                    episodeNumber: currentEp.episodeNumber || normalizedSeriesEpisodes[clickedIdx].episodeNumber,
                    seriesId: (currentEp.seriesId && typeof currentEp.seriesId === 'object')
                        ? currentEp.seriesId
                        : normalizedSeriesEpisodes[clickedIdx].seriesId
                };
                seriesQueue = [mergedFirst, ...normalizedSeriesEpisodes.slice(clickedIdx + 1)];
            } else {
                const fallbackFirst = {
                    ...currentEp,
                    seriesId: (currentEp.seriesId && typeof currentEp.seriesId === 'object') ? currentEp.seriesId : (seriesMeta || currentEp.seriesId)
                };
                seriesQueue = [fallbackFirst, ...normalizedSeriesEpisodes.filter(ep => String(ep._id) !== String(id))];
            }

            const seriesEpisodeIds = new Set(normalizedSeriesEpisodes.map(ep => String(ep._id)));
            seriesEpisodeIds.add(String(id));

            const discoveryEpisodes = (feedRes?.episodes || []).filter(ep => {
                if (seriesEpisodeIds.has(String(ep._id))) return false;
                const epSeriesId = (ep.seriesId && typeof ep.seriesId === 'object') ? ep.seriesId._id : ep.seriesId;
                return !targetSeriesId || String(epSeriesId) !== String(targetSeriesId);
            });

            episodes = [...seriesQueue, ...discoveryEpisodes];

            if (discoveryEpisodes.length === 0) {
                const extraDiverse = await fetchNextSeriesEpisodesQueue(new Set(episodes.map(e => String(e._id)))).catch(() => []);
                if (extraDiverse.length > 0) {
                    episodes.push(...extraDiverse);
                }
            }
        }

        const hasActiveVip = Boolean(state.user?.subscriptionExpiresAt && new Date(state.user.subscriptionExpiresAt) > new Date());
        if (hasActiveVip) {
            episodes = episodes.map(ep => ({ ...ep, hasAccess: true }));
        }

        state.feedEpisodes = episodes;
        if (episodes[0]) {
            state.currentEpisode = episodes[0];
            state.currentSeries = (episodes[0].seriesId && typeof episodes[0].seriesId === 'object')
                ? episodes[0].seriesId
                : (state.currentSeries || { _id: episodes[0].seriesId });
        }

        feedContainer.innerHTML = '';

        episodes.forEach((episode, index) => {
            const cardEl = createFeedEpisodeCard(episode, index, episodes.length);
            feedContainer.appendChild(cardEl);
            feedObserver.observe(cardEl);

            if (index === 0 && typeof cardEl._triggerPlayback === 'function') {
                cardEl._triggerPlayback();
            }
        });

        refreshAdsBridge();
    } catch (error) {
        logFrontendError('open_episode_failed', error.message, error.stack);
        toast('Failed to load feed', 'error');
    }
}

['afristory:select-episode', 'afrostory:select-episode'].forEach(evtName => {
    window.addEventListener(evtName, (event) => {
        const episodeId = event?.detail?.episodeId;
        if (episodeId) {
            openEpisode(episodeId);
        }
    });
});

function unlockFeedEpisodeInDOM(episodeId) {
    const epData = state.feedEpisodes.find(e => String(e._id) === String(episodeId));
    if (epData) epData.hasAccess = true;
    if (state.currentEpisode && String(state.currentEpisode._id) === String(episodeId)) {
        state.currentEpisode.hasAccess = true;
    }
    state.profile = null;

    const lockUI = document.getElementById(`lock-${episodeId}`);
    if (lockUI) {
        lockUI.classList.add('hidden');
        const videoEl = lockUI.parentElement?.querySelector('video');
        if (videoEl) {
            videoEl.controls = false;
            videoEl.removeAttribute('controls');
            videoEl.currentTime = 0;
            safePlay(videoEl);
        }
    }
    emitAppEvent('afristory:episode-unlocked', { episodeId });
}

const saveProgressTimers = new Map();
function rememberWatchProgress(episodeId, percentage, completed = false) {
    const key = String(episodeId || '');
    if (!key) return { percent: 0, completed: false };

    const previous = state.watchProgress.get(key) || { percent: 0, completed: false };
    const incoming = Math.max(0, Math.min(100, Number(percentage) || 0));
    const isCompleted = Boolean(previous.completed || completed || incoming >= 92);
    const progress = {
        percent: isCompleted ? 100 : Math.max(previous.percent, incoming),
        completed: isCompleted
    };
    state.watchProgress.set(key, progress);
    return progress;
}

function watchProgressForItem(item) {
    const episodeId = item?.episodeId?._id || item?.episodeId;
    return rememberWatchProgress(episodeId, item?.watchedPercentage, item?.completed);
}

function watchProgressRing(item) {
    const progress = watchProgressForItem(item);
    const circumference = 119.38;
    const offset = circumference * (1 - progress.percent / 100);
    const completed = progress.completed || progress.percent >= 100;
    const label = completed ? '100%' : `${Math.round(progress.percent)}%`;
    return `<span class="progress-ring-meter">
        <svg class="progress-ring-svg${completed ? ' is-complete' : ''}" viewBox="0 0 44 44" role="img" aria-label="${completed ? 'Completed' : `${Math.round(progress.percent)} percent watched`}">
            <circle class="progress-ring-track" cx="22" cy="22" r="19"></circle>
            <circle class="progress-ring-fill" cx="22" cy="22" r="19" stroke-dasharray="${circumference}" stroke-dashoffset="${completed ? 0 : offset}"></circle>
            <text class="progress-ring-label" x="22" y="22" text-anchor="middle" dominant-baseline="central">${label}</text>
        </svg>
    </span>`;
}

function watchProgressRow(item, extraClass = '') {
    const episodeId = item.episodeId?._id || item.episodeId;
    const seriesId = item.seriesId?._id || item.seriesId;
    const seriesTitle = item.seriesId?.title || 'Series';
    const episodeTitle = item.episodeId?.title || 'Episode';
    const thumbnail = image(getRawSeriesCover(item.seriesId), { width: 160 });

    return `<button type="button" class="profile-list-row watch-progress-row ${extraClass}" data-history-episode="${esc(episodeId)}" data-history-series="${esc(seriesId)}">
        <img class="watch-history-thumbnail" src="${esc(thumbnail)}" alt="" loading="lazy" decoding="async">
        <span class="watch-progress-copy">
            <strong>${esc(seriesTitle)}</strong>
            <span>${esc(episodeTitle)}</span>
        </span>
        ${watchProgressRing(item)}
    </button>`;
}

async function saveProgressFeed(episode, video, completed = false, immediate = false) {
    if (!episode || !episode._id || (!completed && video.currentTime === 0)) return;
    const epKey = String(episode._id);

    const sendProgress = async () => {
        saveProgressTimers.delete(epKey);
        const durationToUse = (video.duration && Number.isFinite(video.duration)) ? video.duration : (Number(episode.duration) || 60);
        const rawPct = completed ? 100 : Math.min(100, Math.round((video.currentTime / durationToUse) * 100));
        const progress = rememberWatchProgress(epKey, rawPct, completed);
        const isCompleted = progress.completed;
        const watchedPercentage = progress.percent;
        episode.watchedPercentage = watchedPercentage;
        episode.completed = isCompleted;

        try {
            const saved = await api(`/episodes/${episode._id}/watch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    lastPosition: isCompleted ? 0 : video.currentTime,
                    watchedPercentage,
                    completed: isCompleted
                })
            });
            rememberWatchProgress(epKey, saved?.watchedPercentage ?? watchedPercentage, saved?.completed ?? isCompleted);
            const activeTab = getActiveSectionName();
            if (activeTab === 'history') loadHistory();
            if (activeTab === 'continue') loadContinue();
        } catch (error) {
            toast(error.message, 'error');
        }
    };

    const existingTimer = saveProgressTimers.get(epKey);
    if (existingTimer) clearTimeout(existingTimer);

    if (immediate) {
        await sendProgress();
    } else {
        saveProgressTimers.set(epKey, setTimeout(sendProgress, 800));
    }
}

/* ============================================================================ */
/* PREMIUM EPISODE UNLOCK (COINS) */
/* ============================================================================ */
async function unlockEpisode(targetEpisodeId = null) {
    const targetEpisode = targetEpisodeId
        ? (state.feedEpisodes.find(e => String(e._id) === String(targetEpisodeId)) || state.currentEpisode)
        : state.currentEpisode;
    if (!targetEpisode) return;

    try {
        const hasActiveSubscription = state.user?.subscriptionExpiresAt && new Date(state.user.subscriptionExpiresAt) > new Date();
        if (hasActiveSubscription) {
            unlockFeedEpisodeInDOM(targetEpisode._id);
            toast('✓ This episode is included in your VIP subscription!', 'success');
            return;
        }

        if (!state.wallet) await loadWallet();
        const coinCost = Number(targetEpisode.coinCost || 10);
        const totalCoins = Number(
            state.wallet?.totalCoins ??
            (Number(state.wallet?.purchasedCoins || 0) + Number(state.wallet?.promotionalCoins || 0))
        );
        if (state.wallet && totalCoins < coinCost) {
            toast(`You need ${coinCost} Story Coins, but have ${totalCoins}.`, 'error');
            return;
        }

        if (window.Swal) {
            const result = await Swal.fire({
                title: '🎬 Premium Story',
                html: `<p style="font-size:15px; margin-top:15px;">Use <strong style="color:#d4a017;">${coinCost} coins</strong> to unlock permanently.</p>`,
                showCancelButton: true,
                confirmButtonText: `💰 Unlock (${coinCost} Coins)`,
                cancelButtonText: 'Cancel',
                confirmButtonColor: '#d4a017',
                background: '#1b1b1b',
                color: '#f5f5f5',
                allowOutsideClick: false,
                allowEscapeKey: false
            });

            if (!result.isConfirmed) return;
        }

        const unlockRes = await api('/wallet/unlock-episode', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ episodeId: targetEpisode._id, method: 'COIN' })
        });

        if (!unlockRes) return toast('Failed to unlock (not enough coins)', 'error');

        unlockFeedEpisodeInDOM(targetEpisode._id);
        if (typeof showEpisodeUnlockFeedback === 'function') {
            showEpisodeUnlockFeedback(unlockRes, coinCost, 'PURCHASED');
        } else {
            toast('Episode unlocked!', 'success');
        }
        await Promise.allSettled([loadWallet(), loadRewards(), refreshNotificationBadge?.()]);
    } catch (error) {
        toast(error.message, 'error');
    }
}

let lastCommentsEpisodeId = null;
async function loadComments(id, force = false) {
    if (!id || (!force && lastCommentsEpisodeId === id)) return;
    lastCommentsEpisodeId = id;
    try {
        const result = await api(`/comments/episode/${id}?limit=20`) || {};
        const render = comment => {
            const username = comment.userId?.username || 'Story lover';
            return `<article class="comment"><span class="comment-meta">${esc(username)}</span><p>${esc(comment.text)}</p><button type="button" class="text-button" data-reply-comment="${esc(comment._id)}" data-reply-user="${esc(username)}">Reply</button>${comment.replies?.length ? `<div class="comment-replies">${comment.replies.map(render).join('')}</div>` : ''}</article>`;
        };
        const commentsList = $('#comments-list');
        if (commentsList) commentsList.innerHTML = (result.comments || []).map(render).join('') || '<p>Be the first to share a thought.</p>';

        const input = $('#comment-input');
        const submit = $('#comment-submit');
        if (input && submit) {
            input.placeholder = 'Share what this story brought up for you...';
            input.disabled = false;
            submit.disabled = false;
        }
    } catch (error) {
        lastCommentsEpisodeId = null;
        toast(error.message, 'error');
    }
}

/* ============================================================================ */
/* PAYSTACK CHECKOUT VERIFICATION, ABANDONMENT HANDLING & WALLET LEDGER */
/* ============================================================================ */
function ensureWalletLedgerStyles() {
    if (document.getElementById('wallet-tx-card-styles')) return;
    const style = document.createElement('style');
    style.id = 'wallet-tx-card-styles';
    style.textContent = `
        .wallet-tx-card,
        .wallet-tx-card * {
            box-sizing: border-box;
        }
        .wallet-tx-card {
            display: flex !important;
            flex-direction: column !important;
            gap: 10px !important;
            width: 100% !important;
            max-width: 100% !important;
            padding: 14px !important;
            border: 1px solid #262626 !important;
            background: rgba(255, 255, 255, 0.02) !important;
            border-radius: 12px !important;
            margin-bottom: 10px !important;
            overflow: hidden !important;
        }
        .wallet-tx-top {
            display: flex !important;
            align-items: flex-start !important;
            justify-content: space-between !important;
            gap: 12px !important;
            width: 100% !important;
            min-width: 0 !important;
        }
        .wallet-tx-left {
            display: flex !important;
            align-items: flex-start !important;
            gap: 12px !important;
            min-width: 0 !important;
            flex: 1 1 auto !important;
        }
        .wallet-tx-title {
            display: block !important;
            color: #f5f5f5 !important;
            font-size: 14px !important;
            font-weight: 700 !important;
            line-height: 1.35 !important;
            white-space: normal !important;
            word-break: normal !important;
            overflow-wrap: break-word !important;
            margin: 0 0 6px 0 !important;
        }
        .wallet-tx-meta {
            display: flex !important;
            align-items: center !important;
            gap: 8px !important;
            flex-wrap: wrap !important;
        }
        .wallet-tx-right {
            text-align: right !important;
            flex: 0 0 auto !important;
            white-space: nowrap !important;
        }
        .wallet-tx-note {
            display: block !important;
            width: 100% !important;
            padding: 10px 12px !important;
            border-radius: 8px !important;
            background: rgba(231, 76, 60, 0.12) !important;
            border: 1px solid rgba(231, 76, 60, 0.32) !important;
            color: #ffb4b4 !important;
            font-size: 12.5px !important;
            line-height: 1.45 !important;
            white-space: normal !important;
            word-break: normal !important;
            overflow-wrap: break-word !important;
        }
    `;
    document.head.appendChild(style);
}

function stripUrlsFromText(rawText) {
    return String(rawText || '')
        .replace(/https?:\/\/[^\s"'<>]+/gi, '')
        .replace(/\/api\/[^\s"'<>]+/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function formatCleanPaymentMessage(rawText, isFailed = true) {
    const cleaned = stripUrlsFromText(rawText);
    if (!cleaned) {
        return isFailed
            ? DEFAULT_CANCELLED_PAYMENT_MSG
            : 'Payment completed and coins credited to your wallet.';
    }

    const lower = cleaned.toLowerCase();
    if (
        lower.includes('left paystack') ||
        lower.includes('abandoned') ||
        lower.includes('cancelled') ||
        lower.includes('canceled') ||
        lower.includes('closed') ||
        lower.includes('not completed') ||
        lower.includes('not making payment') ||
        lower.includes('request failed') ||
        lower.includes('request timeout') ||
        lower.includes('verify')
    ) {
        return DEFAULT_CANCELLED_PAYMENT_MSG;
    }

    return cleaned;
}

function extractPaystackReturnReference() {
    let urlRef = '';
    try {
        const searchParams = new URLSearchParams(window.location.search || '');
        urlRef = (searchParams.get('reference') || searchParams.get('trxref') || '').trim();
    } catch (e) {}

    if (!urlRef && window.location.hash.includes('?')) {
        try {
            const hashQuery = window.location.hash.split('?')[1] || '';
            const hashParams = new URLSearchParams(hashQuery);
            urlRef = (hashParams.get('reference') || hashParams.get('trxref') || '').trim();
        } catch (e) {}
    }

    let pendingRecord = null;
    try {
        const raw = localStorage.getItem(PENDING_PAYSTACK_KEY) || localStorage.getItem(LEGACY_PENDING_PAYSTACK_KEY);
        if (raw) {
            pendingRecord = JSON.parse(raw);
        }
    } catch (e) {}

    const savedRef = String(pendingRecord?.reference || '').trim();
    return {
        reference: urlRef || savedRef,
        fromUrl: Boolean(urlRef),
        pendingRecord
    };
}

function clearPaystackReturnState() {
    try {
        localStorage.removeItem(PENDING_PAYSTACK_KEY);
        localStorage.removeItem(LEGACY_PENDING_PAYSTACK_KEY);
    } catch (e) {}

    try {
        const url = new URL(window.location.href);
        let changed = false;
        if (url.searchParams.has('reference')) {
            url.searchParams.delete('reference');
            changed = true;
        }
        if (url.searchParams.has('trxref')) {
            url.searchParams.delete('trxref');
            changed = true;
        }
        if (url.hash.includes('?')) {
            url.hash = url.hash.split('?')[0];
            changed = true;
        }
        if (changed) {
            window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
        }
    } catch (e) {}
}

function showWalletPaymentStatusBanner(statusType, title, message) {
    const isSuccess = statusType === 'success';
    const cleanBannerMsg = isSuccess
        ? stripUrlsFromText(message)
        : formatCleanPaymentMessage(message, true);

    toast(cleanBannerMsg, isSuccess ? 'success' : 'error');

    const walletSection = $('#section-wallet');
    if (!walletSection) return;

    let banner = $('#wallet-payment-status-banner');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'wallet-payment-status-banner';
        const anchor = $('#wallet-live-summary') || $('#transactions-list');
        if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(banner, anchor);
        } else {
            walletSection.prepend(banner);
        }
    }

    const borderColor = isSuccess ? 'rgba(46, 204, 113, 0.55)' : 'rgba(231, 76, 60, 0.65)';
    const bgGradient = isSuccess
        ? 'linear-gradient(135deg, rgba(46, 204, 113, 0.16), rgba(18, 24, 20, 0.96))'
        : 'linear-gradient(135deg, rgba(231, 76, 60, 0.18), rgba(26, 16, 16, 0.96))';
    const accentColor = isSuccess ? '#2ecc71' : '#ff7675';
    const icon = isSuccess ? '✓' : '✕';

    banner.style.cssText = `margin: 14px 0 18px; padding: 14px 16px; border-radius: 12px; border: 1px solid ${borderColor}; background: ${bgGradient}; display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; box-sizing: border-box;`;
    banner.innerHTML = `
        <div style="display: flex; align-items: flex-start; gap: 12px; min-width: 0; flex: 1;">
            <span style="width: 28px; height: 28px; border-radius: 50%; background: ${accentColor}; color: #0b0b0b; font-weight: 900; font-size: 14px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; margin-top: 2px;">${icon}</span>
            <div style="min-width: 0; flex: 1;">
                <strong style="display: block; font-size: 14px; font-weight: 800; color: ${accentColor}; margin-bottom: 3px;">${esc(title)}</strong>
                <p style="margin: 0; font-size: 13px; color: #f0f0f0; line-height: 1.45; overflow-wrap: break-word;">${esc(cleanBannerMsg)}</p>
            </div>
        </div>
        <button type="button" aria-label="Dismiss payment message" onclick="this.parentElement.remove()" style="background: transparent; border: none; color: #aaa; font-size: 18px; line-height: 1; cursor: pointer; padding: 2px 4px;">×</button>
    `;
}

let isVerifyingPaystack = false;

async function reconcilePendingPaystackPayment() {
    if (isVerifyingPaystack || !state.user) return;
    const { reference, pendingRecord } = extractPaystackReturnReference();
    if (!reference) return;

    isVerifyingPaystack = true;
    try {
        const verified = await api('/payment/verify-transaction', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reference })
        }).catch(() => api(`/payment/verify/${encodeURIComponent(reference)}`, { skipCache: true }));

        clearPaystackReturnState();

        const addedCoins = Number(verified?.coins || pendingRecord?.coins || 0);
        const updatedTotal = Number(verified?.newBalance ?? verified?.purchasedCoins ?? 0);

        setSection('wallet');
        await Promise.allSettled([loadWallet(), loadRewards(), refreshNotificationBadge?.()]);

        const successMsg = addedCoins > 0
            ? `Payment successful! +${addedCoins.toLocaleString()} Purchased Story Coins added to your wallet${updatedTotal > 0 ? ` (New balance: ${updatedTotal.toLocaleString()} Story Coins)` : ''}.`
            : 'Payment verified and your Purchased Story Coins have been credited.';

        showWalletPaymentStatusBanner('success', 'Payment Successful', successMsg);
    } catch (error) {
        const failureMsg = formatCleanPaymentMessage(error?.message, true);

        await api('/payment/cancel-transaction', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reference, reason: failureMsg })
        }).catch(() => {});

        clearPaystackReturnState();
        setSection('wallet');
        await Promise.allSettled([loadWallet(), loadRewards(), refreshNotificationBadge?.()]);

        showWalletPaymentStatusBanner('error', 'Transaction Cancelled & Failed', failureMsg);
    } finally {
        isVerifyingPaystack = false;
    }
}

function renderCreatorUnlockBreakdown(creatorUnlocks = []) {
    const walletSection = $('#section-wallet');
    if (!walletSection) return;

    let panel = $('#creator-unlocks-panel');
    if (!Array.isArray(creatorUnlocks) || creatorUnlocks.length === 0) {
        if (panel) panel.remove();
        return;
    }

    if (!panel) {
        panel = document.createElement('div');
        panel.id = 'creator-unlocks-panel';
        panel.style.cssText = 'margin: 0 0 22px; padding: 14px; background: rgba(20, 20, 20, 0.92); border: 1px solid #2b2b2b; border-radius: 12px;';
        const summaryBox = $('#wallet-live-summary');
        if (summaryBox && summaryBox.parentNode) {
            summaryBox.insertAdjacentElement('afterend', panel);
        } else {
            walletSection.appendChild(panel);
        }
    }

    panel.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; flex-wrap: wrap;">
            <strong style="font-size: 13px; letter-spacing: 0.06em; text-transform: uppercase; color: #ffd24c;">Creator Content Unlocks</strong>
            <span style="font-size: 11.5px; color: #999;">Ad unlocks credit Naira only after ad revenue reconciliation</span>
        </div>
        <div style="display: flex; flex-direction: column; gap: 8px; max-height: 260px; overflow-y: auto;">
            ${creatorUnlocks.map(u => {
                const method = String(u.method || 'PURCHASED').toUpperCase();
                const isDirectAd = method === 'DIRECT_AD';
                const badgeText = isDirectAd
                    ? 'WATCH AD UNLOCK'
                    : method === 'PROMOTIONAL'
                        ? 'PROMO COIN UNLOCK'
                        : method === 'VIP_CREDIT'
                            ? 'VIP CREDIT UNLOCK'
                            : 'COIN UNLOCK';
                const badgeColor = isDirectAd ? '#ffd24c' : '#2ecc71';
                const badgeBg = isDirectAd ? 'rgba(212, 160, 23, 0.16)' : 'rgba(46, 204, 113, 0.14)';
                const creditedNaira = Number(u.creditedNaira || 0);
                const payoutLine = creditedNaira > 0
                    ? `+${formatNaira(creditedNaira)}`
                    : `₦0.00 · ${esc(u.statusLabel || 'Pending Ad Settlement')}`;
                const payoutColor = creditedNaira > 0 ? '#2ecc71' : '#aaa';
                const epLabel = u.episodeNumber ? `Ep ${u.episodeNumber}: ${u.episodeTitle || 'Episode'}` : (u.episodeTitle || 'Episode');

                return `
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 12px; border-radius: 10px; border: 1px solid #252525; background: rgba(255,255,255,0.02);">
                        <div style="min-width: 0; flex: 1;">
                            <strong style="display: block; font-size: 13.5px; color: #f5f5f5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${esc(epLabel)}</strong>
                            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px;">
                                <span style="font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px; background: ${badgeBg}; color: ${badgeColor};">${badgeText}</span>
                                ${u.seriesTitle ? `<span style="font-size: 11.5px; color: #999;">${esc(u.seriesTitle)}</span>` : ''}
                                <span style="font-size: 11px; color: #777;">${esc(formatDateTime(u.createdAt))}</span>
                            </div>
                        </div>
                        <div style="text-align: right; flex-shrink: 0;">
                            <span style="display: block; font-size: 13px; font-weight: 700; color: ${payoutColor};">${payoutLine}</span>
                        </div>
                    </div>
                `;
            }).join('')}
        </div>
    `;
}

function ensureWalletSummaryBanner(walletInfo) {
    const walletSection = $('#section-wallet');
    if (!walletSection) return;

    let summaryBox = $('#wallet-live-summary');
    if (!summaryBox) {
        summaryBox = document.createElement('div');
        summaryBox.id = 'wallet-live-summary';
        summaryBox.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 16px 0 22px; padding: 14px; background: linear-gradient(135deg, rgba(212, 160, 23, 0.12), rgba(20, 20, 20, 0.95)); border: 1px solid rgba(212, 160, 23, 0.35); border-radius: 12px;';

        const transList = $('#transactions-list');
        const anchor = transList?.closest('.panel, .card, .section-card') || transList;
        if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(summaryBox, anchor);
        } else {
            walletSection.appendChild(summaryBox);
        }
    }

    if (!summaryBox) return;
    const pendingBreakdown = walletInfo.pendingBreakdownText ||
        `${Number(walletInfo.pendingPromotionalUnlockCoins || 0).toLocaleString()} promo coins & ${Number(walletInfo.pendingDirectAdUnlocks || 0).toLocaleString()} direct ad unlocks awaiting reconciliation`;

    summaryBox.innerHTML = `
        <div style="background: rgba(15, 15, 15, 0.85); border: 1px solid #2b2b2b; border-radius: 10px; padding: 12px 14px;">
            <span style="display: block; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #999; margin-bottom: 4px;">Purchased Story Coins</span>
            <strong style="display: block; font-size: 20px; font-weight: 800; color: #ffd24c; line-height: 1.2;">${walletInfo.purchasedCoins.toLocaleString()}</strong>
            <small style="display: block; margin-top: 4px; font-size: 12px; color: #2ecc71; font-weight: 600;">${formatNaira(walletInfo.purchasedCoins * 2)} at ₦2 per coin</small>
        </div>
        <div style="background: rgba(15, 15, 15, 0.85); border: 1px solid #2b2b2b; border-radius: 10px; padding: 12px 14px;">
            <span style="display: block; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #999; margin-bottom: 4px;">Promotional Story Coins</span>
            <strong style="display: block; font-size: 20px; font-weight: 800; color: #2ecc71; line-height: 1.2;">${walletInfo.promotionalCoins.toLocaleString()}</strong>
            <small style="display: block; margin-top: 4px; font-size: 12px; color: #aaa;">No cash value · episode unlocks only</small>
        </div>
        <div style="background: rgba(15, 15, 15, 0.85); border: 1px solid #2b2b2b; border-radius: 10px; padding: 12px 14px;">
            <span style="display: block; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #999; margin-bottom: 4px;">VIP &amp; Ad Unlocks</span>
            <strong style="display: block; font-size: 20px; font-weight: 800; color: #f5f5f5; line-height: 1.2;">${walletInfo.vipCredits.toLocaleString()} <span style="font-size:12px; font-weight:600; color:#ffd24c;">VIP</span></strong>
            <small style="display: block; margin-top: 4px; font-size: 12px; color: #d4a017; font-weight: 600;">${walletInfo.totalSpent.toLocaleString()} coins spent · ${Number(walletInfo.adUnlocksCount || 0).toLocaleString()} ad unlocks</small>
        </div>
        <div style="background: rgba(15, 15, 15, 0.85); border: 1px solid #2b2b2b; border-radius: 10px; padding: 12px 14px;">
            <span style="display: block; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #999; margin-bottom: 4px;">Available Creator Earnings</span>
            <strong style="display: block; font-size: 20px; font-weight: 800; color: #2ecc71; line-height: 1.2;">${formatNaira(walletInfo.availableCreatorEarnings)}</strong>
            <small style="display: block; margin-top: 4px; font-size: 12px; color: #aaa;">Pending: ${formatNaira(walletInfo.pendingCreatorEarnings)} • ${esc(pendingBreakdown)}</small>
        </div>
    `;
}

function renderWalletTransactionRow(item) {
    ensureWalletLedgerStyles();

    const rawType = String(item.type || item.category || 'TRANSACTION').toUpperCase();
    const rawSource = String(item.source || '').toUpperCase();
    const rawUnit = String(item.unit || '').toLowerCase();
    const txStatus = String(item.status || 'SUCCESS').toUpperCase();
    const isFailedOrCancelled = txStatus === 'FAILED' || txStatus === 'CANCELLED';
    const debitTypes = new Set(['EPISODE_UNLOCK', 'UNLOCK', 'SPEND', 'COIN_SPEND', 'WITHDRAWAL', 'PAYOUT', 'DEBIT', 'VIP_PURCHASE']);
    const creditTypes = new Set(['REWARD_EARNED', 'BONUS', 'PURCHASE', 'TOPUP', 'DEPOSIT', 'CREATOR_EARNING', 'CREDIT', 'COIN_PURCHASE', 'PROMO_REWARD']);
    const transactionDirection = String(item.direction || '').toUpperCase();
    const absAmount = Math.abs(Number(item.amount || 0));

    const isDirectAdUnlock =
        rawType === 'AD_UNLOCK' ||
        rawUnit === 'ad_unlock' ||
        transactionDirection === 'NEUTRAL' ||
        (rawType.includes('UNLOCK') && absAmount === 0 && !isFailedOrCancelled);

    const isSpend = !isDirectAdUnlock && (transactionDirection
        ? transactionDirection === 'DEBIT'
        : debitTypes.has(rawType) || (!creditTypes.has(rawType) && Number(item.amount) < 0));
    const isNairaTransaction = ['WITHDRAWAL', 'PAYOUT', 'CREATOR_EARNING'].includes(rawType);
    const isVipCreditTransaction = rawSource === 'VIP_CREDIT' && isSpend;

    let badgeLabel = rawType.replaceAll('_', ' ');
    let badgeBg = 'rgba(212, 160, 23, 0.16)';
    let badgeColor = '#ffd24c';
    let iconSymbol = '◈';

    if (isFailedOrCancelled) {
        badgeLabel = 'FAILED / CANCELLED';
        badgeBg = 'rgba(231, 76, 60, 0.18)';
        badgeColor = '#ff7675';
        iconSymbol = '✕';
    } else if (isDirectAdUnlock) {
        badgeLabel = 'WATCH AD UNLOCK';
        badgeBg = 'rgba(212, 160, 23, 0.2)';
        badgeColor = '#ffd24c';
        iconSymbol = '▶';
    } else if (rawType.includes('PURCHASE') || rawType.includes('DEPOSIT') || rawType.includes('TOPUP')) {
        badgeLabel = 'COIN PURCHASE';
        badgeBg = 'rgba(46, 204, 113, 0.16)';
        badgeColor = '#2ecc71';
        iconSymbol = '💳';
    } else if (rawType.includes('REWARD') || rawType.includes('BONUS') || rawType.includes('EARN')) {
        badgeLabel = 'REWARD EARNED';
        badgeBg = 'rgba(46, 204, 113, 0.16)';
        badgeColor = '#2ecc71';
        iconSymbol = '✦';
    } else if (rawType.includes('VIP') || rawType.includes('PASS') || rawType.includes('SUB')) {
        badgeLabel = 'VIP GATE PASS';
        badgeBg = 'rgba(212, 160, 23, 0.2)';
        badgeColor = '#ffd24c';
        iconSymbol = '👑';
    } else if (isSpend) {
        badgeLabel = 'STORY UNLOCK';
        badgeBg = 'rgba(231, 76, 60, 0.16)';
        badgeColor = '#ff7675';
        iconSymbol = '🎬';
    }

    const rawDesc = stripUrlsFromText(item.description);
    const cleanTitle = rawDesc || (isFailedOrCancelled ? 'Coin Purchase Cancelled' : badgeLabel);

    const nairaRaw = item.nairaAmount ?? item.amountNaira ?? item.fiatAmount ?? null;
    const nairaSubtext = isDirectAdUnlock
        ? '<small style="display: block; font-size: 11px; color: #aaa; margin-top: 2px;">Unlocked via Robins Ads</small>'
        : (!isFailedOrCancelled && nairaRaw != null && Number(nairaRaw) > 0)
            ? `<small style="display: block; font-size: 11px; color: #aaa; margin-top: 2px;">${formatNaira(nairaRaw)}</small>`
            : '';

    const sign = (isFailedOrCancelled || isDirectAdUnlock || absAmount === 0) ? '' : (isSpend ? '-' : '+');
    const amountColor = isFailedOrCancelled
        ? '#ff6b6b'
        : isDirectAdUnlock
            ? '#ffd24c'
            : rawType === 'WITHDRAWAL' || rawType === 'PAYOUT'
                ? '#f59e0b'
                : (isSpend ? '#ff6b6b' : '#2ecc71');
    const amountText = isFailedOrCancelled
        ? '0 Coins'
        : isDirectAdUnlock
            ? '0 Coins · Ad Verified'
            : isNairaTransaction
                ? `${sign}${formatNaira(absAmount)}`
                : isVipCreditTransaction
                    ? `${sign}${absAmount.toLocaleString()} VIP Credits`
                    : `${sign}${absAmount.toLocaleString()} Coins`;

    const noteBoxHtml = isFailedOrCancelled
        ? `<div class="wallet-tx-note">${esc(formatCleanPaymentMessage(item.metadata?.failureReason, true))}</div>`
        : '';

    return `
        <div class="wallet-tx-card">
            <div class="wallet-tx-top">
                <div class="wallet-tx-left">
                    <div style="width: 38px; height: 38px; border-radius: 10px; background: ${badgeBg}; color: ${badgeColor}; display: flex; align-items: center; justify-content: center; font-size: 16px; flex-shrink: 0; border: 1px solid rgba(255,255,255,0.06);">
                        ${iconSymbol}
                    </div>
                    <div style="min-width: 0; flex: 1;">
                        <strong class="wallet-tx-title">${esc(cleanTitle)}</strong>
                        <div class="wallet-tx-meta">
                            <span style="display: inline-block; font-size: 10px; font-weight: 700; letter-spacing: 0.05em; padding: 2px 8px; border-radius: 999px; background: ${badgeBg}; color: ${badgeColor}; white-space: nowrap;">${esc(badgeLabel)}</span>
                            <span style="font-size: 12px; color: #999; white-space: nowrap;">${esc(formatDateTime(item.createdAt))}</span>
                        </div>
                    </div>
                </div>
                <div class="wallet-tx-right">
                    <span style="display: block; font-size: 15px; font-weight: 800; color: ${amountColor};">${amountText}</span>
                    ${nairaSubtext}
                </div>
            </div>
            ${noteBoxHtml}
        </div>
    `;
}

async function loadWallet() {
    if (!state.user) return null;
    try {
        const [rawWallet = {}, rawTransactions = {}, rawPackages = null, rawProfile = null, rawCreatorUnlocks = null] = await Promise.all([
            api('/wallet/me/balance').catch(() => api('/wallet/me', { skipCache: true })).catch(() => ({})),
            api('/wallet/me/transactions?limit=20').catch(() => ({})),
            api('/payment/packages').catch(() => null),
            api('/users/me/profile').catch(() => null),
            api('/wallet/me/creator-unlocks?limit=20').catch(() => null)
        ]);

        if (rawProfile) state.profile = rawProfile;

        if (rawPackages && typeof rawPackages === 'object') {
            const pkgList = Object.values(rawPackages).filter(p => Number(p?.coins) > 0 && Number(p?.naira) > 0);
            if (pkgList.length > 0) {
                state.coinRateNaira = Number(pkgList[0].naira) / Number(pkgList[0].coins);
            }
        }

        const walletObj = rawWallet?.wallet || rawWallet || {};
        const purchasedCoins = Number(walletObj.purchasedCoins || 0);
        const reportedPromotionalCoins = Number(walletObj.promotionalCoins || 0);
        const totalCoins = Number(
            walletObj.totalCoins ??
            Math.max(
                purchasedCoins + reportedPromotionalCoins,
                Number(walletObj.storyCoins ?? walletObj.balance ?? walletObj.coins ?? 0)
            )
        );
        const promotionalCoins = Math.max(reportedPromotionalCoins, totalCoins - purchasedCoins);
        const storyCoins = totalCoins;
        const legacyRestrictedCoins = Number(walletObj.legacyRestrictedCoins || 0);
        const vipCredits = Number(walletObj.vipCredits ?? walletObj.vipUnlockCredits ?? 0);
        const pendingCreatorEarnings = Number(walletObj.pendingCreatorEarnings || 0);
        const pendingPromotionalUnlockCoins = Number(walletObj.pendingPromotionalUnlockCoins || 0);
        const pendingDirectAdUnlocks = Number(walletObj.pendingDirectAdUnlocks || 0);
        const directAdUnlocksTotal = Number(walletObj.directAdUnlocksTotal || 0);
        const availableCreatorEarnings = Number(walletObj.availableCreatorEarnings || 0);
        const totalEarned = Number(walletObj.totalEarned ?? walletObj.earned ?? 0);
        const totalSpent = Number(walletObj.totalSpent ?? walletObj.spent ?? 0);
        const estimatedNaira = purchasedCoins * state.coinRateNaira;

        const pendingParts = [];
        if (pendingPromotionalUnlockCoins > 0) {
            pendingParts.push(`${pendingPromotionalUnlockCoins.toLocaleString()} promo coins`);
        }
        if (pendingDirectAdUnlocks > 0) {
            pendingParts.push(`${pendingDirectAdUnlocks.toLocaleString()} direct ad unlock${pendingDirectAdUnlocks === 1 ? '' : 's'}`);
        }
        const pendingBreakdownText = pendingParts.length > 0
            ? `${pendingParts.join(' & ')} awaiting ad reconciliation`
            : '0 promo coins & 0 direct ad unlocks awaiting reconciliation';

        const rawTxArray = Array.isArray(rawTransactions)
            ? rawTransactions
            : (rawTransactions.transactions || rawTransactions.data || []);

        const txArray = rawTxArray.filter(item => {
            const txType = String(item?.type || '').toUpperCase();
            const txStatus = String(item?.status || 'SUCCESS').toUpperCase();
            if (txType === 'COIN_PURCHASE' && txStatus === 'PENDING') return false;
            return true;
        });

        const existingAdUnlockEpisodeIds = new Set(
            txArray
                .filter(tx => String(tx?.type || '').toUpperCase() === 'AD_UNLOCK')
                .map(tx => String(tx?.episodeId?._id || tx?.episodeId || tx?.metadata?.episodeId || ''))
                .filter(Boolean)
        );
        const unlockedItems = Array.isArray(rawProfile?.unlockedEpisodes) ? rawProfile.unlockedEpisodes : [];
        const syntheticAdUnlocks = unlockedItems
            .filter(item => {
                const method = String(item?.method || item?.unlockMethod || '').toUpperCase();
                if (method !== 'AD' && method !== 'WATCH_AD' && method !== 'DIRECT_AD') return false;
                const ep = item?.episodeId && typeof item.episodeId === 'object' ? item.episodeId : item;
                const epId = String(ep?._id || item?.episodeId || '');
                return epId && !existingAdUnlockEpisodeIds.has(epId);
            })
            .map(item => {
                const ep = item?.episodeId && typeof item.episodeId === 'object' ? item.episodeId : item;
                return {
                    type: 'AD_UNLOCK',
                    direction: 'NEUTRAL',
                    unit: 'ad_unlock',
                    source: 'ROBINS_ADS',
                    amount: 0,
                    status: 'SUCCESS',
                    description: `Unlocked "${ep?.title || 'Episode'}" via Watch Ad`,
                    createdAt: item?.unlockedAt || item?.createdAt || ep?.updatedAt || new Date().toISOString()
                };
            });

        const mergedTxArray = [...txArray, ...syntheticAdUnlocks].sort(
            (a, b) => new Date(b?.createdAt || 0) - new Date(a?.createdAt || 0)
        );
        const adUnlocksCount = mergedTxArray.filter(tx =>
            String(tx?.type || '').toUpperCase() === 'AD_UNLOCK' || String(tx?.unit || '').toLowerCase() === 'ad_unlock'
        ).length;

        state.wallet = {
            storyCoins,
            totalCoins,
            purchasedCoins,
            promotionalCoins,
            legacyRestrictedCoins,
            vipCredits,
            adUnlocksCount,
            pendingCreatorEarnings,
            pendingPromotionalUnlockCoins,
            pendingDirectAdUnlocks,
            directAdUnlocksTotal,
            pendingBreakdownText,
            availableCreatorEarnings,
            totalEarned,
            totalSpent,
            estimatedNaira
        };

        $$('#wallet-balance, #header-coin-balance, [data-coin-balance]').forEach(el => {
            el.textContent = totalCoins.toLocaleString();
        });
        const vipEl = $('#vip-credits-balance, [data-vip-balance]');
        if (vipEl) vipEl.textContent = vipCredits.toLocaleString();

        const breakdownEl = $('#wallet-coin-breakdown');
        if (breakdownEl) {
            breakdownEl.textContent =
                `Purchased: ${purchasedCoins.toLocaleString()} • Promotional: ${promotionalCoins.toLocaleString()}`;
        }

        const earnEl = $('#wallet-earned');
        if (earnEl) earnEl.textContent = availableCreatorEarnings.toFixed(2);
        const pendingEarnEl = $('#wallet-pending-earnings');
        if (pendingEarnEl) {
            pendingEarnEl.textContent =
                `Pending: ${formatNaira(pendingCreatorEarnings)} · ${pendingBreakdownText}`;
        }

        const rewardsBalEl = $('#rewards-balance');
        if (rewardsBalEl) rewardsBalEl.textContent = promotionalCoins.toLocaleString();

        $$('[data-wallet-balance]').forEach(el => { el.textContent = totalCoins.toLocaleString(); });
        $$('[data-wallet-earned]').forEach(el => { el.textContent = totalEarned.toFixed(2); });
        $$('[data-wallet-spent]').forEach(el => { el.textContent = totalSpent.toLocaleString(); });
        $$('[data-wallet-naira]').forEach(el => { el.textContent = formatNaira(estimatedNaira); });

        ensureWalletSummaryBanner(state.wallet);
        renderCreatorUnlockBreakdown(rawCreatorUnlocks?.isCreator ? (rawCreatorUnlocks.unlocks || []) : []);
        if (typeof syncPayoutStatusBadge === 'function') syncPayoutStatusBadge(walletObj);

        const transList = $('#transactions-list');
        if (transList) {
            transList.innerHTML = mergedTxArray.length > 0
                ? mergedTxArray.map(renderWalletTransactionRow).join('')
                : '<p style="color:#999; padding: 14px 0;">No transactions yet. Claim daily rewards or top up coins to get started.</p>';
        }

        emitAppEvent('afristory:wallet-updated', state.wallet);
        return state.wallet;
    } catch (error) {
        toast(error.message, 'error');
        return null;
    }
}

function renderRewardCard(reward) {
    const eligibility = reward.eligibility || { state: reward.claimed ? 'CLAIMED' : 'LOCKED', reason: 'Complete the required activity first.' };
    const stateVal = eligibility.state;
    const isSocial = reward.type === 'SOCIAL';
    const socialUrl = reward.metadata?.targetUrl;
    let action;

    if (isSocial && (stateVal === 'CLAIMED' || reward.claimed)) {
        action = '<p>Completed ✓<br>+5 Promotional Coins</p>';
    } else if (stateVal === 'PENDING_VERIFICATION') {
        action = '<p>Processing...</p>';
    } else if (stateVal === 'LOCKED') {
        action = `<span class="reward-locked">🔒 ${esc(eligibility.reason)}</span>`;
    } else if (stateVal === 'EXPIRED') {
        action = '<p>Expired</p>';
    } else {
        action = `${socialUrl ? `<a href="${esc(socialUrl)}" target="_blank" class="button button-quiet">Visit ${esc(reward.metadata?.platform || 'official account')}</a>` : ''}<button class="button button-accent reward-action" data-reward-id="${esc(reward._id)}" data-robins-rewarded>Claim reward</button>`;
    }

    return `<article class="reward-card reward-state-${stateVal.toLowerCase()}"><p class="eyebrow">${esc(reward.category || 'MISSION')}</p><h3>${esc(reward.name)}</h3><p class="muted">${esc(reward.description || '')}</p><div class="reward-meta">+${Number(reward.rewardAmount).toLocaleString()} Coins</div><div class="reward-state-label">${isSocial ? (stateVal === 'CLAIMED' ? 'COMPLETED' : 'AVAILABLE') : esc(stateVal.replaceAll('_', ' '))}</div>${action}</article>`;
}

function findWatchAdsReward(rewards = []) {
    return (Array.isArray(rewards) ? rewards : []).find(reward => {
        const key = String(reward?.metadata?.key || '').toLowerCase();
        const type = String(reward?.type || '').toUpperCase();
        const name = String(reward?.name || reward?.title || '').toLowerCase();
        return key === 'watch_ads' || key === 'watch_ad' || type === 'AD' || name.includes('watch ad');
    }) || null;
}

async function loadRewards() {
    if (!state.user) return null;
    try {
        const result = await api('/rewards/me') || {};
        state.rewards = result;
        const balanceVal = Number(result.balance ?? state.wallet?.promotionalCoins ?? state.wallet?.storyCoins ?? 0);

        const balEl = $('#rewards-balance');
        if (balEl) balEl.textContent = balanceVal.toLocaleString();

        const walletBalEl = $('#wallet-balance');
        if (walletBalEl) walletBalEl.textContent = Number(state.wallet?.storyCoins || 0).toLocaleString();

        const currentStreak = $('#reward-current-streak');
        if (currentStreak) currentStreak.textContent = Number(result.streak?.currentStreak || 0);

        const bestStreak = $('#reward-best-streak');
        if (bestStreak) bestStreak.textContent = Number(result.streak?.bestStreak || 0);

        const daily = result.daily;
        const rewards = result.rewards || [];
        const watchAdsReward = findWatchAdsReward(rewards);
        const adRewardState = String(watchAdsReward?.eligibility?.state || '').toUpperCase();
        const isAdRewardBlocked = Boolean(watchAdsReward && (adRewardState === 'CLAIMED' || adRewardState === 'EXPIRED' || adRewardState === 'LOCKED'));

        ['#wallet-watch-ad-btn', '#watch-ad-earn-coins-btn'].forEach(selector => {
            const button = $(selector);
            if (!button) return;
            if (watchAdsReward && !isAdRewardBlocked) {
                button.dataset.rewardId = watchAdsReward._id;
                button.dataset.purpose = 'PROMO_REWARD';
                button.dataset.targetId = watchAdsReward._id;
                button.disabled = false;
            } else if (!watchAdsReward) {
                button.dataset.purpose = 'PROMO_REWARD';
                button.disabled = false;
            } else {
                delete button.dataset.rewardId;
                button.disabled = true;
            }
        });

        refreshAdsBridge();

        const dailyCard = $('#daily-reward-card');
        if (dailyCard) {
            dailyCard.innerHTML = daily
                ? `<p class="eyebrow">DAILY CHECK-IN</p><h2>${daily.claimed ? 'Check-in complete' : 'Your daily reward is ready'}</h2><p class="muted">${esc(daily.description || 'Return each day to keep your streak alive.')}</p><div class="reward-meta">+${Number(daily.rewardAmount).toLocaleString()} coins</div>${daily.claimed ? '<div class="reward-state">Come back after the next calendar day.</div>' : `<button class="button button-accent reward-action" data-reward-id="${esc(daily._id)}" data-robins-rewarded>Claim today</button>`}`
                : '<p>Daily check-in is not available right now.</p>';
        }

        const social = rewards.filter(reward => reward.type === 'SOCIAL' || reward.category === 'social');
        const socialGrid = $('#social-rewards-grid');
        if (socialGrid) socialGrid.innerHTML = social.map(renderRewardCard).join('') || '<p>No active social missions right now.</p>';

        const standardGrid = $('#rewards-grid');
        if (standardGrid) standardGrid.innerHTML = rewards.filter(reward => !social.includes(reward) && (!daily || reward._id !== daily._id)).map(renderRewardCard).join('') || '<p>No active missions right now.</p>';

        const histContainer = $('#rewards-history');
        if (histContainer) {
            const successfulHistory = (result.history || []).filter(item => String(item.status || 'SUCCESS').toUpperCase() === 'SUCCESS');
            histContainer.innerHTML = successfulHistory.map(item => {
                const rawType = String(item.type || '').toUpperCase();
                const absVal = Math.abs(Number(item.amount || 0));
                const isAdUnlock = rawType === 'AD_UNLOCK' || (rawType.includes('UNLOCK') && absVal === 0);
                const isDebit = !isAdUnlock && (rawType === 'SPEND' || rawType === 'EPISODE_UNLOCK' || rawType === 'UNLOCK' || rawType === 'DEBIT' || Number(item.amount) < 0);
                const label = isAdUnlock
                    ? '0 Coins · Ad Verified'
                    : `${isDebit ? '-' : '+'}${absVal.toLocaleString()} Coins`;
                const cls = isAdUnlock ? '' : (isDebit ? '' : 'reward-positive');
                const styleAttr = isAdUnlock ? ' style="color:#ffd24c;"' : '';
                return `<div class="data-row"><div><strong>${esc(stripUrlsFromText(item.description) || 'Reward activity')}</strong><p>${esc(formatDateTime(item.createdAt))}</p></div><span class="data-value ${cls}"${styleAttr}>${label}</span></div>`;
            }).join('') || '<p>Your reward history will appear here.</p>';
        }
        return result;
    } catch (error) {
        toast(error.message, 'error');
        return null;
    }
}

async function loadFollowersList() {
    try {
        const root = $('#modal-root');
        if (!root) return;

        root.innerHTML = `<div class="modal"><div class="modal-header"><div><p class="eyebrow">YOUR COMMUNITY</p><h2>Followers</h2></div><button class="modal-close" data-action="close-modal">×</button></div><div id="followers-modal-list" class="data-list" style="max-height: 50vh; overflow-y: auto;"><p style="text-align:center; padding: 20px;">Loading...</p></div></div>`;
        root.classList.remove('hidden');

        const res = await api('/creators/me/followers');
        const followers = res.followers || [];
        const modalList = $('#followers-modal-list');

        if (modalList) {
            modalList.innerHTML = followers.map(f => {
                const avatar = f.profileImage
                    ? `<img src="${image(f.profileImage, { width: 96 })}" alt="${esc(f.displayName || f.username || 'Follower')}" loading="lazy" decoding="async" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`
                    : `<span style="font-weight:bold;color:#fff;font-size:18px;">${esc((f.displayName || f.username || 'U')[0].toUpperCase())}</span>`;

                const mutualBadge = f.isMutual
                    ? `<span style="font-size:11px; background:#333; color:#aaa; padding:2px 6px; border-radius:10px; margin-top:4px; display:inline-block;">Mutual</span>`
                    : '';

                let followAction = '';
                if (f.isMutual || f.isFollowing) {
                    followAction = `<button class="button button-quiet" style="padding: 4px 10px; font-size:11px;" disabled>Following</button>`;
                } else if (f.isCreator && f._id) {
                    followAction = `<button class="button button-accent" style="padding: 4px 10px; font-size:11px;" data-action="follow-creator" data-creator="${esc(f._id)}">Follow Back</button>`;
                } else {
                    followAction = `<button class="button button-accent" style="padding: 4px 10px; font-size:11px;" data-action="follow-user" data-user="${esc(f.userId)}">Follow Back</button>`;
                }

                return `<div class="data-row" style="display:flex; align-items:center; gap:12px; padding:12px 0; border-bottom:1px solid #222;">
                    <div style="width:40px; height:40px; border-radius:50%; background:#444; display:flex; align-items:center; justify-content:center; flex-shrink:0;">${avatar}</div>
                    <div style="flex:1; min-width:0; text-align:left;">
                        <strong style="display:block; font-size:15px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(f.displayName || f.username)}</strong>
                        <p style="margin:0; font-size:12px; color:#888;">@${esc(f.username)}</p>
                        ${mutualBadge}
                    </div>
                    <div>${followAction}</div>
                </div>`;
            }).join('') || '<p style="text-align:center; color:#888; padding: 20px;">You have no followers yet.</p>';
        }
    } catch (e) {
        toast(e.message, 'error');
        const root = $('#modal-root');
        if (root) root.classList.add('hidden');
    }
}
