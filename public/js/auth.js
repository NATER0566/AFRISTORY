const API = '/api';
const jsonHeaders = { 'Content-Type': 'application/json' };
const REMEMBER_STORAGE_KEY = 'afrostory_remember_login';

const $ = id => document.getElementById(id);
const $$ = selector => [...document.querySelectorAll(selector)];

const emailOk = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const codeOk = value => /^\d{6}$/.test(value);
const usernameOk = value => /^[a-zA-Z0-9_]{5,30}$/.test(value);
const passwordOk = value => value.length >= 8 && /[A-Z]/.test(value) && /[a-z]/.test(value) && /[0-9]/.test(value);

let currentAuthEmail = '';
const VISITOR_PREVIEW_SECONDS = 15;
const CARD_PREVIEW_SECONDS = 6;

const CONN = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;

function getDataController() {
    return window.AfriStoryDataController || null;
}

function getDataMode() {
    const dc = getDataController();
    if (dc && typeof dc.getMode === 'function') {
        return dc.getMode();
    }
    return 'ultra';
}

function isConstrainedNetwork() {
    if (getDataMode() === 'ultra') return true;
    if (!CONN) return false;
    if (CONN.saveData) return true;
    const type = String(CONN.effectiveType || '').toLowerCase();
    return type === 'slow-2g' || type === '2g';
}

function canAutoplayPreviews() {
    const dc = getDataController();
    if (dc && typeof dc.shouldAllowAutoplay === 'function') {
        return dc.shouldAllowAutoplay() && !isConstrainedNetwork();
    }
    return !isConstrainedNetwork();
}

function getMaxAllowedVideoHeight() {
    const dc = getDataController();
    if (dc && typeof dc.getMaxVideoHeight === 'function') {
        return dc.getMaxVideoHeight();
    }
    return 240;
}

function escHtml(val) {
    return String(val == null ? '' : val)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function resolveEpisodeVideoUrl(ep) {
    if (!ep || typeof ep !== 'object') return '';
    const dc = getDataController();
    if (dc && typeof dc.getPreferredVideoUrl === 'function') {
        const preferred = dc.getPreferredVideoUrl(ep);
        if (preferred) return preferred;
    }
    const mode = getDataMode();
    if (mode === 'ultra') {
        const lowDataUrl =
            ep.hlsUrl ||
            ep.video240pUrl ||
            ep.lowDataUrl ||
            ep.variants?.['240p'] ||
            ep.streams?.['240p'];
        if (lowDataUrl) return lowDataUrl;
    }
    return (
        ep.hlsUrl ||
        ep.mediaUrl ||
        ep.videoUrl ||
        ep.streamUrl ||
        ep.playbackUrl ||
        ep.previewUrl ||
        ep.trailerUrl ||
        ep.fileUrl ||
        (typeof ep.media === 'string' ? ep.media : ep.media?.url) ||
        (typeof ep.video === 'string' ? ep.video : ep.video?.url) ||
        ''
    );
}

function resolveEpisodePosterUrl(ep) {
    if (!ep || typeof ep !== 'object') return '';
    return (
        ep.thumbnailUrl ||
        ep.posterUrl ||
        ep.coverUrl ||
        ep.imageUrl ||
        ep.seriesId?.coverUrl ||
        ep.seriesId?.posterUrl ||
        ''
    );
}

// ==========================================
// UTILITY FUNCTIONS (DEDUPLICATED & CACHED)
// ==========================================
async function request(path, body = null, method = 'POST') {
    const upperMethod = String(method || 'POST').toUpperCase();
    const url = `${API}${path}`;
    const options = { method: upperMethod, headers: jsonHeaders, credentials: 'include' };
    if (body) options.body = JSON.stringify(body);

    const rm = window.AfriStoryRequestManager;
    const response = (rm && typeof rm.fetch === 'function')
        ? await rm.fetch(url, {
            ...options,
            dedupe: upperMethod === 'GET',
            dedupeKey: upperMethod === 'GET' ? `auth:${url}` : undefined,
            timeoutMs: 15000
        })
        : await fetch(url, options);

    const data = await response.json().catch(() => ({}));
    return { response, data };
}

async function fetchCachedPublicJson(url, cacheKey, ttlMs = 5 * 60 * 1000) {
    const cm = window.AfriStoryCacheManager;
    if (cm && typeof cm.get === 'function') {
        try {
            const cached = await cm.get(cacheKey);
            if (cached !== null && cached !== undefined) {
                return cached;
            }
        } catch (_) {}
    }

    const rm = window.AfriStoryRequestManager;
    const res = (rm && typeof rm.fetch === 'function')
        ? await rm.fetch(url, {
            method: 'GET',
            dedupe: true,
            dedupeKey: `public:${url}`,
            timeoutMs: 15000
        })
        : await fetch(url);

    if (!res || !res.ok) return null;
    const json = await res.json().catch(() => null);
    if (!json) return null;

    if (cm && typeof cm.set === 'function') {
        cm.set(cacheKey, json, { ttlMs }).catch(() => {});
    }
    return json;
}

function saveRememberedLogin(email, password, remember) {
    try {
        if (remember) {
            localStorage.setItem(REMEMBER_STORAGE_KEY, JSON.stringify({
                remember: true,
                email,
                password
            }));
        } else {
            localStorage.removeItem(REMEMBER_STORAGE_KEY);
        }
    } catch (e) {}
}

function restoreRememberedLogin() {
    try {
        const raw = localStorage.getItem(REMEMBER_STORAGE_KEY);
        const checkbox = $('remember-me');
        const emailInput = $('login-email');
        const passwordInput = $('login-password');
        if (!raw) {
            if (checkbox) checkbox.checked = false;
            return;
        }
        const saved = JSON.parse(raw);
        if (saved && saved.remember) {
            if (checkbox) checkbox.checked = true;
            if (emailInput && saved.email) emailInput.value = saved.email;
            if (passwordInput && saved.password) passwordInput.value = saved.password;
        } else {
            if (checkbox) checkbox.checked = false;
        }
    } catch (e) {}
}

function show(mode) {
    ['login', 'register', 'forgot', 'reset', 'verify', 'pin'].forEach(name => {
        const form = $(`${name}-form`);
        if (form) form.classList.toggle('hidden', name !== mode);
    });
    if (mode === 'login') {
        restoreRememberedLogin();
    }
}

function alertMessage(icon, title) {
    if (window.Swal) {
        Swal.fire({
            toast: true, position: 'center', showConfirmButton: false, timer: 4500, icon: icon, title: title,
            background: '#1B1B1B', color: '#F5F5F5', customClass: { popup: 'border border-gray-700 shadow-2xl', title: 'big-title' }
        });
    } else {
        alert(title);
    }
}

function redirect() { window.location.assign('/app.html'); }

async function checkSession() {
    try {
        const { response } = await request('/auth/me', null, 'GET');
        if (response.ok) {
            redirect();
            return;
        }
    } catch { /* Proceed to check remembered login */ }

    const justLoggedOutFromApp =
        (document.referrer && document.referrer.includes('/app.html')) ||
        new URLSearchParams(window.location.search).has('loggedOut');

    if (justLoggedOutFromApp) return;

    try {
        const raw = localStorage.getItem(REMEMBER_STORAGE_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw);
        if (saved && saved.remember && saved.email && saved.password) {
            const { response } = await request('/auth/login', {
                email: saved.email,
                password: saved.password,
                rememberMe: true,
                remember: true
            }, 'POST');
            if (response.ok) {
                redirect();
            }
        }
    } catch { /* Stay on public page if auto-login fails */ }
}

const safeImage = (value, width = 800) => {
    const targetWidth = getDataMode() === 'ultra' ? Math.min(width, 480) : width;
    const dc = getDataController();
    if (value && dc && typeof dc.getOptimizedImageUrl === 'function') {
        return dc.getOptimizedImageUrl(value, { width: targetWidth });
    }
    if (!value) {
        return `https://images.unsplash.com/photo-1539650116574-75c0c6d73f6e?auto=format&fit=crop&w=${targetWidth}&q=60`;
    }
    if (value.includes('unsplash.com')) {
        try {
            const u = new URL(value);
            u.searchParams.set('w', String(targetWidth));
            u.searchParams.set('q', '60');
            return u.toString();
        } catch (e) {}
    }
    if (value.includes('cloudinary.com')) {
        return value.replace('/upload/', `/upload/f_auto,q_auto:eco,w_${targetWidth}/`);
    }
    return value;
};

// ==========================================
// CRASH-PROOF SINGLE-DECODER MEDIA ENGINE (LOW-DATA GATED)
// ==========================================
const MUTE_ICON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>';
const UNMUTE_ICON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>';

function updateMuteIcon(slideEl, isUnmuted) {
    const btn = slideEl?.querySelector('.slide-sound-btn');
    if (!btn) return;
    btn.innerHTML = isUnmuted ? UNMUTE_ICON_SVG : MUTE_ICON_SVG;
    btn.classList.toggle('is-unmuted', Boolean(isUnmuted));
    btn.setAttribute('aria-label', isUnmuted ? 'Mute video' : 'Unmute video');
    btn.setAttribute('title', isUnmuted ? 'Mute' : 'Unmute');
}

function syncSlidePlayButton(slideEl, video) {
    if (!slideEl || !video) return;
    const isPlaying = !video.paused && !video.ended;
    slideEl.classList.toggle('video-playing', isPlaying);
    const playBtn = slideEl.querySelector('.play-pause-btn, .video-play-btn');
    if (playBtn) {
        playBtn.style.display = isPlaying ? 'none' : 'flex';
    }
}

/* Release video decoder & HLS buffers so mobile RAM & data never overload */
function unloadVideoElement(video, preserveFirstFrame = false) {
    if (!video) return;
    video._manualPlaying = false;
    try { video.pause(); } catch (e) {}
    video.muted = true;
    video.defaultMuted = true;

    const slide = video.closest('.video-showcase-slide');
    if (slide) {
        syncSlidePlayButton(slide, video);
        updateMuteIcon(slide, false);
    }
    const card = video.closest('.content-card');
    if (card) {
        card.classList.remove('is-card-playing');
    }

    if (video._hls) {
        try { video._hls.destroy(); } catch (e) {}
        video._hls = null;
    }

    if (!preserveFirstFrame && video.getAttribute('src')) {
        video.removeAttribute('src');
        try { video.load(); } catch (e) {}
    }
}

/* Enforce strictly ONE active playing video decoder across the entire page */
function claimSingleDecoder(activeVideo) {
    document.querySelectorAll('video').forEach(v => {
        if (v !== activeVideo) {
            const isEpisodeCard = Boolean(v.closest('.content-card'));
            unloadVideoElement(v, isEpisodeCard);
        }
    });
}

function loadStreamIntoVideo(video, mediaUrl, maxSeconds = 0) {
    if (!video || !mediaUrl) return;
    const cleanUrl = String(mediaUrl).split('#')[0];
    const hashMatch = String(mediaUrl).match(/#t=(\d+(?:\.\d+)?)/i);
    const hookStart = Number(video.dataset.hookStart || (hashMatch ? hashMatch[1] : 0)) || 0;
    video.dataset.hookStart = String(hookStart);

    if (video._hls) {
        try { video._hls.destroy(); } catch (e) {}
        video._hls = null;
    }

    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('disablepictureinpicture', '');

    if (cleanUrl.includes('.m3u8') && window.Hls && window.Hls.isSupported()) {
        const isUltra = getDataMode() === 'ultra';
        const maxHeight = getMaxAllowedVideoHeight();
        const hls = new window.Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startLevel: 0,
            capLevelToPlayerSize: true,
            maxBufferLength: isUltra ? 4 : 6,
            maxMaxBufferLength: isUltra ? 8 : 12,
            maxBufferSize: (isUltra ? 1.2 : 2) * 1000 * 1000,
            backBufferLength: 0
        });
        video._hls = hls;
        hls.on(window.Hls.Events.MANIFEST_PARSED, (_, data) => {
            if (Array.isArray(data?.levels) && data.levels.length > 0) {
                let cappedIndex = 0;
                data.levels.forEach((lvl, idx) => {
                    if (Number(lvl.height || 0) <= maxHeight) {
                        cappedIndex = idx;
                    }
                });
                hls.autoLevelCapping = cappedIndex;
                if (isUltra) {
                    hls.currentLevel = 0;
                }
            }
        });
        hls.loadSource(cleanUrl);
        hls.attachMedia(video);
        hls.on(window.Hls.Events.ERROR, (_, data) => {
            if (data && data.fatal) {
                unloadVideoElement(video, false);
            }
        });
    } else {
        const rangeUrl = maxSeconds > 0
            ? `${cleanUrl}#t=${hookStart},${hookStart + maxSeconds}`
            : cleanUrl;
        if (video.getAttribute('src') !== rangeUrl) {
            video.preload = 'metadata';
            video.src = rangeUrl;
            video.load();
        }
    }
}

/* Only prime a still opening frame when NOT in Ultra Data Saver / constrained mode */
function primeStillOpeningFrame(video, mediaUrl, onReady) {
    if (!video || !mediaUrl || !canAutoplayPreviews()) return;
    const cleanUrl = String(mediaUrl).split('#')[0];
    if (cleanUrl.includes('.m3u8') && window.Hls && window.Hls.isSupported()) {
        loadStreamIntoVideo(video, mediaUrl, 2);
        video.addEventListener('loadeddata', () => {
            if (!video._manualPlaying && !video._cardPlaying) {
                try { video.pause(); } catch (e) {}
                if (typeof onReady === 'function') onReady();
            }
        }, { once: true });
    } else {
        video.muted = true;
        video.preload = 'metadata';
        video.src = `${cleanUrl}#t=0.35`;
        video.load();
        video.addEventListener('loadeddata', () => {
            if (!video._manualPlaying && !video._cardPlaying) {
                video.play().then(() => {
                    setTimeout(() => {
                        if (!video._manualPlaying && !video._cardPlaying) {
                            try { video.pause(); } catch (e) {}
                            if (typeof onReady === 'function') onReady();
                        }
                    }, 80);
                }).catch(() => {});
            }
        }, { once: true });
    }
}

function mountSingleMuteButton(stageEl) {
    stageEl.querySelectorAll('.slide-sound-btn, .video-sound-pill').forEach(el => el.remove());
    const soundBtn = document.createElement('button');
    soundBtn.type = 'button';
    soundBtn.className = 'slide-sound-btn';
    soundBtn.innerHTML = MUTE_ICON_SVG;
    soundBtn.setAttribute('aria-label', 'Unmute video');
    soundBtn.setAttribute('title', 'Unmute');
    stageEl.appendChild(soundBtn);
    return soundBtn;
}

function attachTouchSwipe(wrapperId, prevBtnId, nextBtnId) {
    const wrapper = document.getElementById(wrapperId);
    const prevBtn = document.getElementById(prevBtnId);
    const nextBtn = document.getElementById(nextBtnId);
    if (!wrapper || !prevBtn || !nextBtn) return;

    let startX = 0;
    wrapper.addEventListener('touchstart', (e) => {
        startX = e.changedTouches[0].screenX;
    }, { passive: true });

    wrapper.addEventListener('touchend', (e) => {
        const deltaX = e.changedTouches[0].screenX - startX;
        if (Math.abs(deltaX) > 45) {
            if (deltaX < 0) nextBtn.click();
            else prevBtn.click();
        }
    }, { passive: true });
}

// ==========================================
// SECTION 1: WATCH NOW VIDEO CONTROLLER (15S PREVIEW, ZERO AUTO-DOWNLOAD IN ULTRA SAVER)
// ==========================================
function attachWatchNowVideo(slideEl, video, mediaUrl, isActive) {
    if (!video || !mediaUrl) return;
    const stageEl = slideEl.querySelector('.video-media-stage') || slideEl;
    const lockOverlay = stageEl.querySelector('.visitor-preview-lock');

    video.dataset.mediaUrl = mediaUrl;
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 1;
    video.loop = false;
    video.playsInline = true;
    video.preload = 'none';
    video.removeAttribute('autoplay');
    video.removeAttribute('controls');

    const getCutoff = () => (Number(video.dataset.hookStart || 0) || 0) + VISITOR_PREVIEW_SECONDS;

    const triggerPreviewLock = () => {
        video.dataset.previewEnded = 'true';
        try { video.pause(); } catch (e) {}
        video.muted = true;
        syncSlidePlayButton(slideEl, video);
        updateMuteIcon(slideEl, false);
        if (lockOverlay) {
            lockOverlay.classList.remove('hidden');
        }
    };

    ['play', 'playing', 'timeupdate', 'pause', 'ended', 'emptied'].forEach(evt => {
        video.addEventListener(evt, () => syncSlidePlayButton(slideEl, video));
    });

    video.addEventListener('playing', () => {
        if (!slideEl.classList.contains('active')) {
            unloadVideoElement(video, false);
            return;
        }
        claimSingleDecoder(video);
        syncSlidePlayButton(slideEl, video);
    });

    video.addEventListener('timeupdate', () => {
        if (video.currentTime >= getCutoff()) {
            triggerPreviewLock();
        }
    });

    video.addEventListener('ended', triggerPreviewLock);
    video.addEventListener('error', () => unloadVideoElement(video, false));

    const soundBtn = mountSingleMuteButton(stageEl);
    soundBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (video.paused) {
            delete video.dataset.previewEnded;
            if (lockOverlay) lockOverlay.classList.add('hidden');
            claimSingleDecoder(video);
            loadStreamIntoVideo(video, mediaUrl, VISITOR_PREVIEW_SECONDS);
            video.muted = false;
            video.defaultMuted = false;
            video.volume = 1;
            updateMuteIcon(slideEl, true);
            video.play().catch(() => {
                video.muted = true;
                updateMuteIcon(slideEl, false);
                video.play().catch(() => {});
            });
            return;
        }

        if (video.muted) {
            claimSingleDecoder(video);
            video.muted = false;
            video.defaultMuted = false;
            video.volume = 1;
            updateMuteIcon(slideEl, true);
        } else {
            video.muted = true;
            video.defaultMuted = true;
            updateMuteIcon(slideEl, false);
        }
    });

    if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) {
                    if (video.dataset.previewEnded !== 'true') {
                        unloadVideoElement(video, false);
                    }
                } else if (
                    slideEl.classList.contains('active') &&
                    video.paused &&
                    video.dataset.previewEnded !== 'true' &&
                    video.dataset.userPaused !== 'true' &&
                    canAutoplayPreviews()
                ) {
                    const announcementActive = [...document.querySelectorAll('#video-slides-track video')].some(v => !v.paused);
                    if (!announcementActive) {
                        claimSingleDecoder(video);
                        loadStreamIntoVideo(video, mediaUrl, VISITOR_PREVIEW_SECONDS);
                        video.muted = true;
                        updateMuteIcon(slideEl, false);
                        video.play().catch(() => {});
                    }
                }
            });
        }, { threshold: 0.35 });
        observer.observe(slideEl);
    }

    if (isActive && canAutoplayPreviews()) {
        claimSingleDecoder(video);
        loadStreamIntoVideo(video, mediaUrl, VISITOR_PREVIEW_SECONDS);
        video.play().catch(() => {});
    }
}

// ==========================================
// SECTION 3: FEATURED ANNOUNCEMENTS CONTROLLER (PLAY-GATED IN ULTRA SAVER)
// ==========================================
function attachAnnouncementVideo(slideEl, video, mediaUrl, isActive) {
    if (!video || !mediaUrl) return;
    const stageEl = slideEl.querySelector('.video-media-stage') || slideEl;

    video.dataset.mediaUrl = mediaUrl;
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 1;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'none';
    video._manualPlaying = false;
    video.removeAttribute('autoplay');
    video.removeAttribute('controls');

    if (isActive && canAutoplayPreviews()) {
        primeStillOpeningFrame(video, mediaUrl, () => syncSlidePlayButton(slideEl, video));
    }

    ['play', 'playing', 'timeupdate', 'pause', 'ended', 'emptied'].forEach(evt => {
        video.addEventListener(evt, () => syncSlidePlayButton(slideEl, video));
    });

    video.addEventListener('play', () => {
        if (!slideEl.classList.contains('active') || !video._manualPlaying) {
            return;
        }
        claimSingleDecoder(video);
        syncSlidePlayButton(slideEl, video);
    });

    video.addEventListener('error', () => unloadVideoElement(video, false));

    const soundBtn = mountSingleMuteButton(stageEl);
    soundBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (video.paused) {
            video._manualPlaying = true;
            claimSingleDecoder(video);
            loadStreamIntoVideo(video, mediaUrl, 0);
            video.muted = false;
            video.defaultMuted = false;
            video.volume = 1;
            updateMuteIcon(slideEl, true);
            video.play().then(() => syncSlidePlayButton(slideEl, video)).catch(() => {
                video.muted = true;
                updateMuteIcon(slideEl, false);
                video.play().then(() => syncSlidePlayButton(slideEl, video)).catch(() => {});
            });
            return;
        }

        if (video.muted) {
            claimSingleDecoder(video);
            video.muted = false;
            video.defaultMuted = false;
            video.volume = 1;
            updateMuteIcon(slideEl, true);
        } else {
            video.muted = true;
            video.defaultMuted = true;
            updateMuteIcon(slideEl, false);
        }
    });

    if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) {
                    unloadVideoElement(video, false);
                } else if (slideEl.classList.contains('active') && !video.getAttribute('src') && canAutoplayPreviews()) {
                    primeStillOpeningFrame(video, mediaUrl, () => syncSlidePlayButton(slideEl, video));
                }
            });
        }, { threshold: 0.35 });
        observer.observe(slideEl);
    }
}

// ==========================================
// DOM CONTENT LOADED - INITIALIZE ALL
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    window.AfriStoryDataController?.init?.();
    window.AfriStoryDataMonitor?.init?.();

    restoreRememberedLogin();

    if (window.location.pathname === '/' || window.location.pathname === '/index.html') {
        checkSession();
    }

    if (window.lucide && window.lucide.createIcons) {
        window.lucide.createIcons();
    }

    /* Pause all videos when browser tab or app goes into background */
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            claimSingleDecoder(null);
        }
    });

    // --- Header Scroll Effect ---
    window.addEventListener('scroll', () => {
        const header = $('main-header');
        if (header) {
            if (window.scrollY > 50) header.classList.add('scrolled');
            else header.classList.remove('scrolled');
        }
    }, { passive: true });

    // --- Auth Modal Triggers ---
    const authModal = $('auth-modal');
    document.addEventListener('click', (e) => {
        const openBtn = e.target.closest('[data-open-auth]');
        if (openBtn) {
            e.preventDefault();
            if (authModal) {
                claimSingleDecoder(null);
                authModal.classList.add('active');
                document.body.style.overflow = 'hidden';
                show(openBtn.dataset.openAuth || 'register');
            }
        }
    });

    $('close-modal-btn')?.addEventListener('click', () => {
        authModal?.classList.remove('active');
        document.body.style.overflow = '';
    });

    authModal?.addEventListener('click', (e) => {
        if (e.target === authModal) {
            authModal.classList.remove('active');
            document.body.style.overflow = '';
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && authModal && authModal.classList.contains('active')) {
            authModal.classList.remove('active');
            document.body.style.overflow = '';
        }
    });

    // --- Global Click Listeners for Auth Actions ---
    document.addEventListener('click', event => {
        const modeBtn = event.target.closest('[data-mode]');
        if (modeBtn) show(modeBtn.dataset.mode);

        const toggleBtn = event.target.closest('[data-password-toggle]');
        if (toggleBtn) {
            const input = $(toggleBtn.dataset.passwordToggle.replace('#', ''));
            if (input) {
                const visible = input.type === 'text';
                input.type = visible ? 'password' : 'text';
                toggleBtn.setAttribute('aria-label', visible ? 'Show password' : 'Hide password');
                toggleBtn.innerHTML = `<i data-lucide="${visible ? 'eye' : 'eye-off'}" width="18" height="18"></i>`;
                if (window.lucide) window.lucide.createIcons();
            }
        }

        const ssoBtn = event.target.closest('[data-sso]');
        if (ssoBtn) {
            const provider = ssoBtn.dataset.sso;
            const label = provider === 'google' ? 'Google' : provider === 'github' ? 'GitHub' : provider;
            ssoBtn.disabled = true;
            ssoBtn.textContent = `Connecting to ${label}...`;
            alertMessage('info', `Redirecting to ${label} sign-in...`);
            window.location.assign('/api/auth/' + provider);
        }
    });

    // --- Remember Me Checkbox Toggle ---
    $('remember-me')?.addEventListener('change', event => {
        if (!event.target.checked) {
            saveRememberedLogin('', '', false);
        }
    });

    // --- Form Submissions ---
    $('reg-password')?.addEventListener('input', event => {
        const value = event.target.value;
        const fb = $('password-feedback');
        if (!window.zxcvbn) return;
        const result = zxcvbn(value);
        const colors = ['#E74C3C', '#E74C3C', '#D4A017', '#2ECC71', '#2ECC71'];
        for (let index = 0; index < 4; index++) {
            const bar = $(`str-bar-${index + 1}`);
            if (bar) bar.style.background = value && index < result.score + 1 ? colors[result.score] : '#333';
        }
        if (fb) {
            if (!value) {
                fb.textContent = 'Use at least 8 characters with an uppercase letter, lowercase letter, and a number.';
            } else if (!passwordOk(value)) {
                fb.textContent = 'Include 8+ characters, 1 uppercase letter, 1 lowercase letter, and 1 number.';
            } else {
                fb.textContent = result.feedback.warning || 'Strong password ready.';
            }
        }
    });

    $('login-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const emailInput = $('login-email');
        const passwordInput = $('login-password');
        if (!emailInput || !passwordInput) return alertMessage('error', 'The sign-in form is incomplete.');
        const email = emailInput.value.trim().toLowerCase();
        const password = passwordInput.value;
        const rememberMe = Boolean($('remember-me')?.checked);

        if (!emailOk(email)) {
            alertMessage('error', 'Please enter a valid email address.');
            return;
        }
        if (!password) {
            alertMessage('error', 'Please enter your password.');
            return;
        }

        currentAuthEmail = email;
        const btn = event.target.querySelector('button[type="submit"]');
        const originalText = btn ? btn.innerHTML : 'Sign in';
        if (btn) { btn.disabled = true; btn.innerHTML = 'Signing in...'; }

        try {
            const { response, data } = await request('/auth/login', { email, password, rememberMe, remember: rememberMe }, 'POST');

            if (response.ok) {
                saveRememberedLogin(email, password, rememberMe);
                redirect();
            } else if (response.status === 403 && data.code === 'UNVERIFIED') {
                show('verify');
                alertMessage('info', 'Verification required');
            } else {
                alertMessage('error', data.message || 'Invalid credentials');
            }
        } catch (err) {
            alertMessage('error', 'Network error. Please check your connection.');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = originalText; }
        }
    });

    $('register-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const usernameInput = $('reg-username');
        const emailInput = $('reg-email');
        const passwordInput = $('reg-password');
        if (!usernameInput || !emailInput || !passwordInput) {
            return alertMessage('error', 'The registration form is incomplete.');
        }
        const username = usernameInput.value.trim();
        const email = emailInput.value.trim().toLowerCase();
        const password = passwordInput.value;
        const confirmPw = $('reg-confirm')?.value;
        const termsChecked = $('reg-terms')?.checked;

        if (!usernameOk(username)) {
            return alertMessage('error', 'Username must be 5–30 characters using only letters, numbers, or underscores.');
        }
        if (!emailOk(email)) {
            return alertMessage('error', 'Please enter a valid email address.');
        }
        if (!passwordOk(password)) {
            return alertMessage('error', 'Password must be at least 8 characters and include an uppercase letter, a lowercase letter, and a number.');
        }
        if (password !== confirmPw) {
            return alertMessage('error', 'Passwords do not match.');
        }
        if (!termsChecked) {
            return alertMessage('error', 'Please agree to the Terms of Service and Privacy Policy.');
        }

        currentAuthEmail = email;
        const btn = event.target.querySelector('button[type="submit"]');
        const originalText = btn ? btn.innerHTML : 'Create account';
        if (btn) { btn.disabled = true; btn.innerHTML = 'Creating account...'; }

        try {
            const { response, data } = await request('/auth/register', { username, email, password, acceptPolicies: Boolean(termsChecked) }, 'POST');

            if (response.ok) {
                show('verify');
                alertMessage('success', data.message || 'Account created. Enter your code');
            } else {
                alertMessage('error', data.message || 'Registration failed');
            }
        } catch (err) {
            alertMessage('error', 'Network error. Please try again.');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = originalText; }
        }
    });

    $('forgot-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const emailInput = $('forgot-email');
        if (!emailInput) return alertMessage('error', 'The reset form is incomplete.');
        const email = emailInput.value.trim().toLowerCase();
        if (!emailOk(email)) return alertMessage('error', 'Enter a valid email');

        const btn = event.target.querySelector('button[type="submit"]');
        const originalText = btn ? btn.innerHTML : 'Send reset code';
        if (btn) { btn.disabled = true; btn.innerHTML = 'Sending...'; }

        try {
            const { response, data } = await request('/auth/forgot-password', { email }, 'POST');

            if (response.ok) {
                currentAuthEmail = email;
                show('reset');
                alertMessage('success', data.message || 'Reset code sent');
            } else {
                alertMessage('error', data.message || 'Could not send reset code');
            }
        } catch (err) {
            alertMessage('error', 'Network error. Please try again.');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = originalText; }
        }
    });

    $('reset-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const codeInput = $('reset-code');
        const passwordInput = $('reset-password');
        if (!codeInput || !passwordInput) return alertMessage('error', 'The password reset form is incomplete.');
        const code = codeInput.value.trim();
        const newPassword = passwordInput.value;

        if (!codeOk(code)) return alertMessage('error', 'Enter the six-digit reset code.');
        if (!passwordOk(newPassword)) return alertMessage('error', 'New password must be at least 8 characters with an uppercase letter, lowercase letter, and a number.');

        const btn = event.target.querySelector('button[type="submit"]');
        const originalText = btn ? btn.innerHTML : 'Update password';
        if (btn) { btn.disabled = true; btn.innerHTML = 'Updating...'; }

        try {
            const { response, data } = await request('/auth/reset-password', { email: currentAuthEmail, code, newPassword }, 'POST');

            if (response.ok) {
                try {
                    const saved = JSON.parse(localStorage.getItem(REMEMBER_STORAGE_KEY) || 'null');
                    if (saved && saved.remember && saved.email === currentAuthEmail) {
                        saveRememberedLogin(currentAuthEmail, newPassword, true);
                    }
                } catch (e) {}
                show('login');
                alertMessage('success', data.message || 'Password updated');
            } else {
                alertMessage('error', data.message || 'Reset failed');
            }
        } catch (err) {
            alertMessage('error', 'Network error. Please try again.');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = originalText; }
        }
    });

    $('verify-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const codeInput = $('verify-code');
        if (!codeInput) return alertMessage('error', 'The verification form is incomplete.');
        const code = codeInput.value.trim();
        if (!codeOk(code)) return alertMessage('error', 'Enter the six-digit code');

        const btn = event.target.querySelector('button[type="submit"]');
        const originalText = btn ? btn.innerHTML : 'Verify account';
        if (btn) { btn.disabled = true; btn.innerHTML = 'Verifying...'; }

        try {
            const { response, data } = await request('/auth/verify-email', { email: currentAuthEmail, code }, 'POST');

            if (response.ok) {
                redirect();
            } else {
                alertMessage('error', data.message || 'Invalid or expired code');
            }
        } catch (err) {
            alertMessage('error', 'Network error. Please try again.');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = originalText; }
        }
    });

    $('resend-otp')?.addEventListener('click', async (event) => {
        if (!currentAuthEmail) return alertMessage('error', 'Email session lost');

        const btn = event.currentTarget;
        if (!btn) return;
        const originalText = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = 'Sending...';

        try {
            const { response, data } = await request('/auth/resend-otp', { email: currentAuthEmail }, 'POST');
            alertMessage(response.ok ? 'success' : 'error', data.message || (response.ok ? 'New code sent' : 'Could not resend code'));
        } catch (err) {
            alertMessage('error', 'Network error. Please try again.');
        } finally {
            btn.disabled = false;
            btn.innerHTML = originalText;
        }
    });

    const authError = new URLSearchParams(window.location.search).get('authError');
    if (authError) {
        window.history.replaceState({}, '', '/');
        if (authModal) {
            authModal.classList.add('active');
            document.body.style.overflow = 'hidden';
            show('login');
        }
        alertMessage('error', authError);
    }

    // ==========================================
    // SHARED TRENDING DATA + HOMEPAGE CAROUSELS (CACHED IN INDEXEDDB)
    // ==========================================
    let sharedTrendingPromise = null;
    function getTrendingEpisodesOnce() {
        if (!sharedTrendingPromise) {
            const mode = getDataMode();
            const url = `/api/episodes/feed?sort=trending&limit=6&mode=${encodeURIComponent(mode)}`;
            sharedTrendingPromise = fetchCachedPublicJson(url, `episodes:landing:trending:${mode}`, 5 * 60 * 1000)
                .then(data => data?.data?.episodes || data?.episodes || [])
                .catch(() => []);
        }
        return sharedTrendingPromise;
    }

    // 1. WATCH NOW VIDEO CAROUSEL (15-SECOND VIP PREVIEW, PLAY-GATED IN ULTRA SAVER)
    class TrendingVideoCarousel {
        constructor() {
            this.slides = [];
            this.currentIndex = 0;
            this.track = document.getElementById('trending-video-track');
            this.dotsContainer = document.getElementById('trend-vid-dots');

            document.getElementById('trend-vid-next')?.addEventListener('click', () => this.goToSlide(this.currentIndex + 1));
            document.getElementById('trend-vid-prev')?.addEventListener('click', () => this.goToSlide(this.currentIndex - 1));
            attachTouchSwipe('trending-video-slideshow', 'trend-vid-prev', 'trend-vid-next');
        }

        async init() {
            if (!this.track || !this.dotsContainer) return;
            const episodes = await getTrendingEpisodesOnce();
            this.slides = episodes.filter(ep => resolveEpisodeVideoUrl(ep)).slice(0, 5);
            if (this.slides.length > 0) {
                this.render();
            }
        }

        render() {
            if (!this.track || !this.dotsContainer) return;
            this.track.innerHTML = '';
            this.dotsContainer.innerHTML = '';

            this.slides.forEach((slide, idx) => {
                const slideEl = document.createElement('div');
                slideEl.className = `video-showcase-slide ${idx === 0 ? 'active' : ''}`;

                const mediaUrl = resolveEpisodeVideoUrl(slide);
                const posterUrl = resolveEpisodePosterUrl(slide);
                const posterAttr = posterUrl ? `poster="${escHtml(safeImage(posterUrl, 480))}"` : '';

                slideEl.innerHTML = `
                    <div class="video-media-stage">
                        <video muted playsinline preload="none" ${posterAttr}></video>
                        <button type="button" class="play-pause-btn" aria-label="Play preview"><i data-lucide="play" fill="currentColor"></i></button>
                        <div class="visitor-preview-lock hidden">
                            <span style="padding: 4px 11px; border-radius: 999px; background: rgba(245, 184, 46, 0.22); border: 1px solid rgba(245, 184, 46, 0.55); color: #FDE68A; font-size: 10.5px; font-weight: 900; letter-spacing: 0.12em; text-transform: uppercase;">15S EXCLUSIVE PREVIEW</span>
                            <h3 style="font-family: 'Space Grotesk', sans-serif; font-size: clamp(1.2rem, 3vw, 1.75rem); font-weight: 900; color: #fff; margin: 0;">Continue Watching the Full Episode</h3>
                            <p style="max-width: 420px; color: #E2E8F0; font-size: 13px; line-height: 1.45; margin: 0;">Join AfroStory to watch the complete episode and explore our full originals catalog.</p>
                            <div style="display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 4px;">
                                <button type="button" class="btn-solid" data-open-auth="register">Unlock Full Episode →</button>
                                <button type="button" class="btn-outline" data-open-auth="login">Sign In</button>
                                <button type="button" class="replay-preview-trigger" style="background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.26); color: #F1F5F9; border-radius: 10px; padding: 0 12px; min-height: 38px; font-size: 12px; font-weight: 700;">↻ Replay</button>
                            </div>
                        </div>
                    </div>
                    <div class="video-carousel-content">
                        <span class="badge">${escHtml(slide.genre ? slide.genre.toUpperCase() : 'TRENDING NOW')}</span>
                        <h3>${escHtml(slide.title || 'Featured Story')}</h3>
                        <p>${escHtml(slide.seriesId?.title || 'AfroStory Original')}</p>
                    </div>
                `;
                this.track.appendChild(slideEl);

                const video = slideEl.querySelector('video');
                const playBtn = slideEl.querySelector('.play-pause-btn');
                const lockOverlay = slideEl.querySelector('.visitor-preview-lock');
                const replayBtn = slideEl.querySelector('.replay-preview-trigger');

                attachWatchNowVideo(slideEl, video, mediaUrl, idx === 0);

                replayBtn?.addEventListener('click', (e) => {
                    e.stopPropagation();
                    lockOverlay?.classList.add('hidden');
                    delete video.dataset.previewEnded;
                    delete video.dataset.userPaused;
                    const hookStart = Number(video.dataset.hookStart || 0) || 0;
                    claimSingleDecoder(video);
                    loadStreamIntoVideo(video, mediaUrl, VISITOR_PREVIEW_SECONDS);
                    try { video.currentTime = hookStart; } catch (err) {}
                    video.play().catch(() => {});
                });

                const togglePlay = (e) => {
                    e.stopPropagation();
                    if (e.target.closest('.visitor-preview-lock')) return;
                    if (video.paused) {
                        delete video.dataset.userPaused;
                        delete video.dataset.previewEnded;
                        lockOverlay?.classList.add('hidden');
                        claimSingleDecoder(video);
                        loadStreamIntoVideo(video, mediaUrl, VISITOR_PREVIEW_SECONDS);
                        video.play().catch(() => {});
                    } else {
                        video.dataset.userPaused = 'true';
                        video.pause();
                    }
                };

                playBtn.addEventListener('click', togglePlay);
                video.addEventListener('click', togglePlay);

                const dot = document.createElement('div');
                dot.className = `carousel-dot ${idx === 0 ? 'active' : ''}`;
                dot.onclick = () => this.goToSlide(idx);
                this.dotsContainer.appendChild(dot);
            });
            if (window.lucide) window.lucide.createIcons();
        }

        goToSlide(idx) {
            if (this.slides.length === 0) return;

            const slideEls = this.track.querySelectorAll('.video-showcase-slide');
            const dotEls = this.dotsContainer.querySelectorAll('.carousel-dot');

            const currentSlide = slideEls[this.currentIndex];
            const currentLock = currentSlide?.querySelector('.visitor-preview-lock');
            const currentVideo = currentSlide?.querySelector('video');
            const keepSoundOn = Boolean(currentVideo && !currentVideo.muted);

            if (currentLock) currentLock.classList.add('hidden');
            if (currentVideo) {
                delete currentVideo.dataset.previewEnded;
                unloadVideoElement(currentVideo, false);
            }

            currentSlide?.classList.remove('active');
            dotEls[this.currentIndex]?.classList.remove('active');

            this.currentIndex = (idx + this.slides.length) % this.slides.length;

            const nextSlide = slideEls[this.currentIndex];
            const nextLock = nextSlide?.querySelector('.visitor-preview-lock');
            nextSlide?.classList.add('active');
            dotEls[this.currentIndex]?.classList.add('active');
            if (nextLock) nextLock.classList.add('hidden');

            const nextVideo = nextSlide?.querySelector('video');
            if (nextVideo) {
                delete nextVideo.dataset.previewEnded;
                delete nextVideo.dataset.userPaused;
                if (canAutoplayPreviews()) {
                    const mediaUrl = nextVideo.dataset.mediaUrl || '';
                    claimSingleDecoder(nextVideo);
                    loadStreamIntoVideo(nextVideo, mediaUrl, VISITOR_PREVIEW_SECONDS);
                    nextVideo.muted = !keepSoundOn;
                    nextVideo.defaultMuted = !keepSoundOn;
                    nextVideo.volume = 1;
                    updateMuteIcon(nextSlide, keepSoundOn);
                    nextVideo.play().catch(() => {
                        nextVideo.muted = true;
                        updateMuteIcon(nextSlide, false);
                        nextVideo.play().catch(() => {});
                    });
                } else {
                    syncSlidePlayButton(nextSlide, nextVideo);
                    updateMuteIcon(nextSlide, false);
                }
            }
        }
    }

    // 2. ADMIN IMAGE SLIDESHOW (DISCOVER AFROSTORY — CACHED & WIDTH-OPTIMIZED)
    class ImageCarousel {
        constructor() {
            this.slides = [];
            this.currentIndex = 0;
            this.interval = null;
            this.track = document.getElementById('image-slides-track');
            this.dotsContainer = document.getElementById('img-slide-dots');

            document.getElementById('img-slide-next')?.addEventListener('click', () => this.goToSlide(this.currentIndex + 1));
            document.getElementById('img-slide-prev')?.addEventListener('click', () => this.goToSlide(this.currentIndex - 1));
            attachTouchSwipe('promo-image-slideshow', 'img-slide-prev', 'img-slide-next');
        }

        async init() {
            if (!this.track || !this.dotsContainer) return;
            try {
                const data = await fetchCachedPublicJson('/api/admin/banners?type=IMAGE', 'discover:banners:image', 5 * 60 * 1000);
                if (!data) return;
                const payload = data.data || data;
                if (payload && payload.length > 0) {
                    this.slides = payload;
                    this.render();
                    this.start();
                }
            } catch (e) { console.error('Image carousel failed', e); }
        }

        render() {
            if (!this.track || !this.dotsContainer) return;
            this.track.innerHTML = '';
            this.dotsContainer.innerHTML = '';

            this.slides.forEach((slide, idx) => {
                const slideEl = document.createElement('div');
                slideEl.className = `carousel-slide ${idx === 0 ? 'active' : ''}`;
                const imgUrl = safeImage(slide.mediaUrl, 960);

                slideEl.innerHTML = `
                    <div class="carousel-img-stage">
                        <img class="carousel-stage-img" src="${imgUrl}" alt="${escHtml(slide.title || 'Discover AfroStory')}" loading="${idx === 0 ? 'eager' : 'lazy'}" decoding="async">
                    </div>
                    <div class="carousel-content text-left">
                        <h2>${escHtml(slide.title || '')}</h2>
                        <p>${escHtml(slide.description || '')}</p>
                        ${slide.targetUrl ? `<a href="${escHtml(slide.targetUrl)}" class="btn-solid inline-flex self-start" ${slide.targetUrl.startsWith('/') ? 'data-open-auth="register"' : ''}>${escHtml(slide.buttonText || 'Learn More')}</a>` : ''}
                    </div>
                `;
                this.track.appendChild(slideEl);

                const dot = document.createElement('div');
                dot.className = `carousel-dot ${idx === 0 ? 'active' : ''}`;
                dot.onclick = () => this.goToSlide(idx);
                this.dotsContainer.appendChild(dot);
            });
        }

        goToSlide(idx) {
            if (this.slides.length === 0) return;
            const slideEls = this.track.querySelectorAll('.carousel-slide');
            const dotEls = this.dotsContainer.querySelectorAll('.carousel-dot');

            slideEls[this.currentIndex]?.classList.remove('active');
            dotEls[this.currentIndex]?.classList.remove('active');

            this.currentIndex = (idx + this.slides.length) % this.slides.length;

            slideEls[this.currentIndex]?.classList.add('active');
            dotEls[this.currentIndex]?.classList.add('active');

            clearInterval(this.interval);
            this.start();
        }

        start() {
            this.interval = setInterval(() => this.goToSlide(this.currentIndex + 1), 6500);
        }
    }

    // 3. FEATURED ANNOUNCEMENTS VIDEO SHOWCASE (ZERO AUTO-DOWNLOAD IN ULTRA SAVER)
    class AdminVideoCarousel {
        constructor() {
            this.slides = [];
            this.currentIndex = 0;
            this.track = document.getElementById('video-slides-track');
            this.dotsContainer = document.getElementById('vid-slide-dots');

            document.getElementById('vid-slide-next')?.addEventListener('click', () => this.goToSlide(this.currentIndex + 1));
            document.getElementById('vid-slide-prev')?.addEventListener('click', () => this.goToSlide(this.currentIndex - 1));
            attachTouchSwipe('promo-video-slideshow', 'vid-slide-prev', 'vid-slide-next');
        }

        async init() {
            if (!this.track || !this.dotsContainer) return;
            try {
                const data = await fetchCachedPublicJson('/api/admin/banners?type=VIDEO', 'discover:banners:video', 5 * 60 * 1000);
                if (!data) return;
                const payload = data.data || data;
                if (payload && payload.length > 0) {
                    this.slides = payload;
                    this.render();
                }
            } catch (e) { console.error('Admin Video carousel failed', e); }
        }

        render() {
            if (!this.track || !this.dotsContainer) return;
            this.track.innerHTML = '';
            this.dotsContainer.innerHTML = '';

            this.slides.forEach((slide, idx) => {
                const slideEl = document.createElement('div');
                slideEl.className = `video-showcase-slide ${idx === 0 ? 'active' : ''}`;

                const mediaUrl = slide.mediaUrl || '';
                const posterUrl = slide.thumbnailUrl || slide.posterUrl || '';
                const posterAttr = posterUrl ? `poster="${escHtml(safeImage(posterUrl, 480))}"` : '';

                slideEl.innerHTML = `
                    <div class="video-media-stage">
                        <video muted playsinline loop preload="none" ${posterAttr}></video>
                        <button type="button" class="play-pause-btn" aria-label="Play announcement video"><i data-lucide="play" fill="currentColor"></i></button>
                    </div>
                    <div class="video-carousel-content">
                        <span class="badge">${escHtml(slide.badgeText || 'FEATURED')}</span>
                        <h3>${escHtml(slide.title || 'Promotional Video')}</h3>
                        <p>${escHtml(slide.description || '')}</p>
                    </div>
                `;
                this.track.appendChild(slideEl);

                const video = slideEl.querySelector('video');
                const playBtn = slideEl.querySelector('.play-pause-btn');

                attachAnnouncementVideo(slideEl, video, mediaUrl, idx === 0);

                const toggleAnnouncementPlay = (e) => {
                    e.stopPropagation();
                    if (video.paused) {
                        video._manualPlaying = true;
                        claimSingleDecoder(video);
                        loadStreamIntoVideo(video, mediaUrl, 0);
                        video.muted = false;
                        video.defaultMuted = false;
                        video.volume = 1;
                        updateMuteIcon(slideEl, true);
                        syncSlidePlayButton(slideEl, video);
                        video.play().then(() => {
                            syncSlidePlayButton(slideEl, video);
                        }).catch(() => {
                            video.muted = true;
                            updateMuteIcon(slideEl, false);
                            video.play().then(() => syncSlidePlayButton(slideEl, video)).catch(() => {});
                        });
                    } else {
                        video._manualPlaying = false;
                        video.pause();
                        syncSlidePlayButton(slideEl, video);
                    }
                };

                playBtn.addEventListener('click', toggleAnnouncementPlay);
                video.addEventListener('click', toggleAnnouncementPlay);

                const dot = document.createElement('div');
                dot.className = `carousel-dot ${idx === 0 ? 'active' : ''}`;
                dot.onclick = () => this.goToSlide(idx);
                this.dotsContainer.appendChild(dot);
            });
            if (window.lucide) window.lucide.createIcons();
        }

        goToSlide(idx) {
            if (this.slides.length === 0) return;
            const slideEls = this.track.querySelectorAll('.video-showcase-slide');
            const dotEls = this.dotsContainer.querySelectorAll('.carousel-dot');

            const currentSlide = slideEls[this.currentIndex];
            const currentVideo = currentSlide?.querySelector('video');

            if (currentVideo) {
                unloadVideoElement(currentVideo, false);
            }

            currentSlide?.classList.remove('active');
            dotEls[this.currentIndex]?.classList.remove('active');

            this.currentIndex = (idx + this.slides.length) % this.slides.length;

            const nextSlide = slideEls[this.currentIndex];
            nextSlide?.classList.add('active');
            dotEls[this.currentIndex]?.classList.add('active');

            const nextVideo = nextSlide?.querySelector('video');
            if (nextVideo) {
                unloadVideoElement(nextVideo, false);
                const mediaUrl = nextVideo.dataset.mediaUrl || '';
                if (mediaUrl && canAutoplayPreviews()) {
                    primeStillOpeningFrame(nextVideo, mediaUrl, () => syncSlidePlayButton(nextSlide, nextVideo));
                }
            }
        }
    }

    // 4. TRENDING EPISODES ROW (POSTER-FIRST IN ULTRA SAVER, ZERO VIDEO THUMBNAIL DOWNLOADS)
    const renderContentCard = (ep) => {
        const seriesTitle = escHtml(ep.seriesId?.title || 'AfroStory Original');
        const genreLabel = escHtml(ep.genre || ep.seriesId?.genre || 'DRAMA');
        const epTag = ep.episodeNumber ? `${genreLabel} • EP ${ep.episodeNumber}` : genreLabel;
        const safeTitle = escHtml(ep.title || 'Featured Episode');
        const rawMedia = resolveEpisodeVideoUrl(ep);
        const posterUrl = resolveEpisodePosterUrl(ep);
        const allowVideoPrime = Boolean(rawMedia && canAutoplayPreviews());

        let mediaHtml = '';
        if (allowVideoPrime) {
            const posterAttr = posterUrl ? `poster="${escHtml(safeImage(posterUrl, 360))}"` : '';
            mediaHtml = `<video muted playsinline preload="none" ${posterAttr}></video>`;
        } else if (posterUrl) {
            mediaHtml = `<img src="${escHtml(safeImage(posterUrl, 360))}" alt="${safeTitle}" loading="lazy" decoding="async" class="w-full h-full object-cover">`;
        } else {
            mediaHtml = `<div class="absolute inset-0 flex flex-col items-center justify-center p-4 text-center pointer-events-none select-none opacity-75">
                     <span class="text-[10px] font-black tracking-[0.2em] text-accent uppercase mb-1">AFROSTORY</span>
                     <span class="text-xs font-bold text-slate-200 line-clamp-2">${safeTitle}</span>
                   </div>`;
        }

        return `
          <button type="button" class="content-card text-left" data-open-auth="register" data-track-cta="trending-episode-card">
            <div class="card-media-box" ${allowVideoPrime ? `data-video-src="${escHtml(rawMedia)}"` : ''}>
              ${mediaHtml}
              <div class="card-play-btn"><i data-lucide="play" fill="currentColor"></i></div>
            </div>
            <div class="card-overlay">
                <span style="color: #F5B82E; font-size: 10.5px; font-weight: 900; letter-spacing: 1px; margin-bottom: 4px; display: block; text-transform: uppercase;">${epTag}</span>
                <h3 class="card-title">${safeTitle}</h3>
                <div class="card-meta">
                    <span class="truncate pr-2">${seriesTitle}</span>
                    <span class="text-accent font-extrabold shrink-0">Watch →</span>
                </div>
            </div>
          </button>
        `;
    };

    async function loadTrendingContent() {
        const feed = document.getElementById('trending-feed');
        const sectionEl = document.getElementById('trending-now');
        if (!feed) return;

        const episodes = await getTrendingEpisodesOnce();
        if (!Array.isArray(episodes) || episodes.length === 0) return;

        feed.innerHTML = episodes.slice(0, 6).map(renderContentCard).join('');
        if (window.lucide) window.lucide.createIcons();

        if (!('IntersectionObserver' in window) || !canAutoplayPreviews()) return;

        const cards = [...feed.querySelectorAll('.content-card')];

        /* Only decode opening scene frames when user explicitly opted out of Ultra Data Saver */
        cards.forEach((card, i) => {
            const mediaBox = card.querySelector('.card-media-box');
            const videoSrc = mediaBox?.dataset.videoSrc;
            const v = mediaBox?.querySelector('video');
            if (!videoSrc || !v) return;
            setTimeout(() => primeStillOpeningFrame(v, videoSrc), i * 220);
        });

        let isRowVisible = false;
        let activeCard = null;

        const stopCardPlayback = (card) => {
            if (!card) return;
            card.classList.remove('is-card-playing');
            const v = card.querySelector('video');
            if (v) {
                v._cardPlaying = false;
                try { v.pause(); } catch (e) {}
            }
        };

        const playCardVideo = (card) => {
            if (!card || !isRowVisible || !canAutoplayPreviews()) return;
            const mediaBox = card.querySelector('.card-media-box');
            const videoSrc = mediaBox?.dataset.videoSrc;
            const v = mediaBox?.querySelector('video');
            if (!videoSrc || !v) return;

            if (activeCard && activeCard !== card) {
                stopCardPlayback(activeCard);
            }
            activeCard = card;
            v._cardPlaying = true;

            v.onplaying = () => card.classList.add('is-card-playing');
            v.onpause = () => card.classList.remove('is-card-playing');
            v.ontimeupdate = () => {
                if (v.currentTime >= CARD_PREVIEW_SECONDS) {
                    try { v.currentTime = 0.25; } catch (e) {}
                }
            };

            claimSingleDecoder(v);
            loadStreamIntoVideo(v, videoSrc, CARD_PREVIEW_SECONDS);
            v.muted = true;
            v.loop = true;
            v.play().catch(() => {});
        };

        const rowObs = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                isRowVisible = entry.isIntersecting && entry.intersectionRatio >= 0.3;
                if (!isRowVisible && activeCard) {
                    stopCardPlayback(activeCard);
                    activeCard = null;
                }
            });
        }, { threshold: [0.1, 0.3] });

        if (sectionEl) rowObs.observe(sectionEl);

        const cardObs = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting && entry.intersectionRatio >= 0.65 && isRowVisible) {
                    playCardVideo(entry.target);
                } else if (activeCard === entry.target) {
                    stopCardPlayback(entry.target);
                    activeCard = null;
                }
            });
        }, { root: feed, threshold: [0.25, 0.65] });

        cards.forEach(card => cardObs.observe(card));
    }

    // Trigger Initializers
    if (document.getElementById('image-slides-track')) new ImageCarousel().init();
    if (document.getElementById('trending-video-track')) new TrendingVideoCarousel().init();
    if (document.getElementById('video-slides-track')) new AdminVideoCarousel().init();
    if (document.getElementById('trending-feed')) loadTrendingContent();
});
