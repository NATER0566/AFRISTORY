/* ==========================================================================
   AFRISTORY CENTRAL DATA CONTROL ENGINE
   File: public/js/core/data-controller.js
   • Profiles: ULTRA DATA SAVER (360p clear), BALANCED (480p default), HIGH (720p)
   • Respects navigator.connection.saveData & effectiveType + manual override
   • Strips poster flashes from Watch feed <video> so real video shows cleanly
   • Starts HLS directly at the crisp capped resolution (never blurry 240p)
   ========================================================================== */

(function (global) {
  'use strict';

  const PROFILE_STORAGE_KEY = 'af_data_profile';
  const MANUAL_OVERRIDE_KEY = 'af_data_profile_manual';
  const SW_PATH = '/sw.js';

  const PROFILES = Object.freeze({
    ultra: Object.freeze({
      id: 'ultra',
      label: 'Ultra Data Saver',
      shortLabel: 'Ultra Saver (360p)',
      maxVideoHeight: 360,
      maxVideoBitrate: 450000,
      thumbWidth: 160,
      cardImageWidth: 360,
      allowAutoplay: false,
      allowPrefetch: false,
      allowBackgroundRequests: false,
      allowPolling: false,
      allowBackgroundAi: false,
      cloudinaryQuality: 'q_auto:eco,f_auto'
    }),
    balanced: Object.freeze({
      id: 'balanced',
      label: 'Balanced',
      shortLabel: 'Balanced (480p)',
      maxVideoHeight: 480,
      maxVideoBitrate: 850000,
      thumbWidth: 360,
      cardImageWidth: 480,
      allowAutoplay: false,
      allowPrefetch: true,
      allowBackgroundRequests: false,
      allowPolling: true,
      allowBackgroundAi: false,
      cloudinaryQuality: 'q_auto:good,f_auto'
    }),
    high: Object.freeze({
      id: 'high',
      label: 'High Quality',
      shortLabel: 'High Quality (720p)',
      maxVideoHeight: 720,
      maxVideoBitrate: 1500000,
      thumbWidth: 360,
      cardImageWidth: 720,
      allowAutoplay: false,
      allowPrefetch: false,
      allowBackgroundRequests: true,
      allowPolling: true,
      allowBackgroundAi: false,
      cloudinaryQuality: 'q_auto,f_auto'
    })
  });

  const activeHlsInstances = new Set();
  const managedIntervals = new Map();
  let mediaObserver = null;
  let visibilityIntersectionObserver = null;
  let lastUserGestureAt = 0;

  ['pointerdown', 'touchstart', 'click', 'keydown'].forEach((evt) => {
    document.addEventListener(evt, () => {
      lastUserGestureAt = Date.now();
    }, { capture: true, passive: true });
  });

  function hasUserActivation() {
    if (navigator.userActivation && (navigator.userActivation.isActive || navigator.userActivation.hasBeenActive)) {
      return true;
    }
    return lastUserGestureAt > 0 && (Date.now() - lastUserGestureAt) < 15000;
  }

  /* ------------------------------------------------------------------------
     1. NETWORK & PROFILE DETECTION
     ------------------------------------------------------------------------ */
  function getConnectionInfo() {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!conn) {
      return { saveData: false, effectiveType: 'unknown', downlink: null };
    }
    return {
      saveData: Boolean(conn.saveData),
      effectiveType: String(conn.effectiveType || 'unknown').toLowerCase(),
      downlink: typeof conn.downlink === 'number' ? conn.downlink : null
    };
  }

  function detectRecommendedProfile() {
    const conn = getConnectionInfo();
    if (conn.saveData) return 'ultra';
    if (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g' || conn.effectiveType === '3g') {
      return 'ultra';
    }
    if (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 1.2) {
      return 'ultra';
    }
    return 'balanced';
  }

  function getActiveProfileId() {
    const isManual = localStorage.getItem(MANUAL_OVERRIDE_KEY) === '1';
    const saved = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (isManual && saved && PROFILES[saved]) {
      return saved;
    }
    if (saved && PROFILES[saved]) {
      const conn = getConnectionInfo();
      if (conn.saveData) return 'ultra';
      return saved;
    }
    return detectRecommendedProfile();
  }

  function getProfileConfig(profileId) {
    const id = profileId || getActiveProfileId();
    return PROFILES[id] || PROFILES.balanced;
  }

  function setProfile(profileId, { manual = true } = {}) {
    if (!PROFILES[profileId]) return getProfileConfig();
    localStorage.setItem(PROFILE_STORAGE_KEY, profileId);
    if (manual) {
      localStorage.setItem(MANUAL_OVERRIDE_KEY, '1');
    }

    document.documentElement.setAttribute('data-af-data-profile', profileId);

    const cfg = PROFILES[profileId];
    activeHlsInstances.forEach((hls) => {
      applyHlsQualityCap(hls, cfg);
    });

    syncManagedIntervals();

    const cacheMgr = global.AfristoryCacheManager || global.AfriStoryCacheManager;
    if (cacheMgr && typeof cacheMgr.setPreference === 'function') {
      cacheMgr.setPreference('dataProfile', {
        profileId,
        manual,
        updatedAt: Date.now()
      }).catch(() => {});
    }

    window.dispatchEvent(new CustomEvent('afristory:data-profile-changed', {
      detail: { profile: cfg, manual }
    }));
    window.dispatchEvent(new CustomEvent('afristory:data-mode-changed', {
      detail: { profile: cfg, manual }
    }));

    return cfg;
  }

  function resetToAutoProfile() {
    localStorage.removeItem(MANUAL_OVERRIDE_KEY);
    const recommended = detectRecommendedProfile();
    return setProfile(recommended, { manual: false });
  }

  /* ------------------------------------------------------------------------
     2. IMAGE RESOLUTION & RESPONSIVE SRCSET OPTIMIZER
     ------------------------------------------------------------------------ */
  function getTargetImageWidth(requestedWidth) {
    const cfg = getProfileConfig();
    const req = Number(requestedWidth) || cfg.cardImageWidth;
    return Math.min(req, cfg.cardImageWidth);
  }

  function stripCloudinaryTransformSegment(restPath) {
    const slashIdx = restPath.indexOf('/');
    if (slashIdx === -1) return restPath;
    const firstSeg = restPath.slice(0, slashIdx);
    if (/^v\d+$/.test(firstSeg)) return restPath;
    if (/(^|,)(c_|w_|h_|g_|q_|f_|ar_|dpr_|e_|so_|eo_|sp_|br_)/.test(firstSeg)) {
      return restPath.slice(slashIdx + 1);
    }
    return restPath;
  }

  function optimizeImageUrl(rawUrl, requestedWidth) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return rawUrl;

    const cfg = getProfileConfig();
    const targetW = getTargetImageWidth(requestedWidth);

    if (rawUrl.includes('res.cloudinary.com') && rawUrl.includes('/image/upload/')) {
      const parts = rawUrl.split('/image/upload/');
      if (parts.length === 2) {
        const cleanedRest = stripCloudinaryTransformSegment(parts[1]);
        return `${parts[0]}/image/upload/c_limit,w_${targetW},${cfg.cloudinaryQuality}/${cleanedRest}`;
      }
    }

    if (rawUrl.startsWith('/') && /\.(jpe?g|png|webp|avif)(\?|$)/i.test(rawUrl)) {
      const sep = rawUrl.includes('?') ? '&' : '?';
      if (!rawUrl.includes('w=')) {
        return `${rawUrl}${sep}w=${targetW}&profile=${cfg.id}`;
      }
    }

    return rawUrl;
  }

  function buildResponsiveSrcset(rawUrl) {
    if (!rawUrl || !rawUrl.includes('res.cloudinary.com') || !rawUrl.includes('/image/upload/')) {
      return '';
    }
    const cfg = getProfileConfig();
    const widths = [160, 360, 480, 720].filter((w) => w <= cfg.cardImageWidth);
    return widths
      .map((w) => `${optimizeImageUrl(rawUrl, w)} ${w}w`)
      .join(', ');
  }

  function optimizeImageElement(imgEl) {
    if (!imgEl || imgEl.dataset.afImgOptimized === '1') return;
    if (imgEl.hasAttribute('data-no-optimize')) return;

    if (!imgEl.hasAttribute('loading')) {
      imgEl.setAttribute('loading', 'lazy');
    }
    if (!imgEl.hasAttribute('decoding')) {
      imgEl.setAttribute('decoding', 'async');
    }

    const src = imgEl.getAttribute('src');
    if (src && !src.startsWith('data:') && !src.startsWith('blob:')) {
      const preferredW = Number(imgEl.getAttribute('data-target-width')) ||
        Number(imgEl.getAttribute('width')) ||
        getProfileConfig().cardImageWidth;
      const optimized = optimizeImageUrl(src, preferredW);
      if (optimized && optimized !== src) {
        imgEl.setAttribute('src', optimized);
      }
      if (!imgEl.hasAttribute('srcset')) {
        const srcset = buildResponsiveSrcset(src);
        if (srcset) {
          imgEl.setAttribute('srcset', srcset);
          if (!imgEl.hasAttribute('sizes')) {
            imgEl.setAttribute('sizes', '(max-width: 600px) 160px, (max-width: 900px) 360px, 480px');
          }
        }
      }
    }

    imgEl.dataset.afImgOptimized = '1';
  }

  /* ------------------------------------------------------------------------
     3. GLOBAL MEDIA GUARD: NO POSTER FLASH + CRISP HLS PLAYBACK
     ------------------------------------------------------------------------ */
  function isActiveWatchPlayer(mediaEl) {
    if (!mediaEl) return false;
    return Boolean(
      mediaEl.dataset.allowMetadata === '1' ||
      mediaEl.closest('#tiktok-feed, #watch-section, .feed-video-card, .watch-player')
    );
  }

  function enforceMediaElementRules(mediaEl) {
    if (!mediaEl || (mediaEl.tagName !== 'VIDEO' && mediaEl.tagName !== 'AUDIO')) return;

    const isWatchPlayer = isActiveWatchPlayer(mediaEl);
    const desiredPreload = isWatchPlayer ? 'metadata' : 'none';
    if (mediaEl.getAttribute('preload') !== desiredPreload) {
      mediaEl.setAttribute('preload', desiredPreload);
      mediaEl.preload = desiredPreload;
    }

    // Never flash a series cover poster inside the live video feed player
    if (isWatchPlayer && mediaEl.tagName === 'VIDEO') {
      if (mediaEl.hasAttribute('poster')) {
        mediaEl.removeAttribute('poster');
      }
      mediaEl.style.backgroundColor = '#040812';
    }

    if (!isWatchPlayer && mediaEl.hasAttribute('autoplay')) {
      mediaEl.removeAttribute('autoplay');
      mediaEl.autoplay = false;
    }

    if (!isWatchPlayer && !mediaEl.dataset.afUserInitiated && !hasUserActivation() && !mediaEl.paused) {
      try {
        mediaEl.pause();
      } catch (_) {}
    }

    if (!mediaEl.dataset.afGuardBound) {
      mediaEl.dataset.afGuardBound = '1';

      const markUserPlay = () => {
        mediaEl.dataset.afUserInitiated = '1';
      };
      mediaEl.addEventListener('pointerdown', markUserPlay, { passive: true });
      mediaEl.addEventListener('keydown', markUserPlay, { passive: true });
      mediaEl.addEventListener('play', () => {
        if (isWatchPlayer && mediaEl.hasAttribute('poster')) {
          mediaEl.removeAttribute('poster');
        }
        if (hasUserActivation() || isWatchPlayer) {
          mediaEl.dataset.afUserInitiated = '1';
        }
      }, { passive: true });

      mediaEl.addEventListener('ended', () => {
        delete mediaEl.dataset.afUserInitiated;
        if (mediaEl._afHls) {
          try {
            mediaEl._afHls.stopLoad();
          } catch (_) {}
        }
      });

      if (visibilityIntersectionObserver) {
        visibilityIntersectionObserver.observe(mediaEl);
      }
    }
  }

  function applyHlsQualityCap(hls, profileCfg) {
    if (!hls) return;
    const cfg = profileCfg || getProfileConfig();
    const maxH = cfg.maxVideoHeight;

    const applyCap = () => {
      const levels = Array.isArray(hls.levels) ? hls.levels : [];
      if (!levels.length) return;
      let bestAllowedIdx = 0;
      levels.forEach((lvl, idx) => {
        const h = Number(lvl.height) || 0;
        if (h > 0 && h <= maxH) {
          bestAllowedIdx = idx;
        }
      });
      hls.autoLevelCapping = bestAllowedIdx;
      hls.startLevel = bestAllowedIdx;
      hls.currentLevel = bestAllowedIdx;
      hls.loadLevel = bestAllowedIdx;
    };

    if (Array.isArray(hls.levels) && hls.levels.length > 0) {
      applyCap();
    } else if (global.Hls && global.Hls.Events) {
      hls.once(global.Hls.Events.MANIFEST_PARSED, applyCap);
    }
  }

  function attachManagedHlsPlayer(videoEl, masterUrl, options = {}) {
    if (!videoEl || !masterUrl) return null;
    const cfg = getProfileConfig();

    if (videoEl.hasAttribute('poster')) {
      videoEl.removeAttribute('poster');
    }

    enforceMediaElementRules(videoEl);
    videoEl.dataset.afUserInitiated = '1';

    destroyMediaResources(videoEl);

    if (global.Hls && global.Hls.isSupported()) {
      const hls = new global.Hls(Object.assign({
        autoStartLoad: false,
        startLevel: -1,
        capLevelToPlayerSize: false,
        maxBufferLength: cfg.id === 'ultra' ? 10 : 18,
        maxMaxBufferLength: cfg.id === 'ultra' ? 20 : 35,
        maxBufferSize: cfg.id === 'ultra' ? 8 * 1000 * 1000 : 18 * 1000 * 1000,
        enableWorker: true
      }, options.hlsConfig || {}));

      hls.on(global.Hls.Events.MANIFEST_PARSED, () => {
        applyHlsQualityCap(hls, cfg);
        if (options.autoPlayOnLoad) {
          hls.startLoad();
          videoEl.play().catch(() => {});
        }
      });

      hls.loadSource(masterUrl);
      hls.attachMedia(videoEl);
      videoEl._afHls = hls;
      activeHlsInstances.add(hls);
      return hls;
    }

    if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = masterUrl;
      if (options.autoPlayOnLoad) {
        videoEl.play().catch(() => {});
      }
    }
    return null;
  }

  function destroyMediaResources(mediaEl) {
    if (!mediaEl) return;
    try {
      mediaEl.pause();
    } catch (_) {}

    if (mediaEl._afHls) {
      try {
        mediaEl._afHls.stopLoad();
        mediaEl._afHls.detachMedia();
        mediaEl._afHls.destroy();
        activeHlsInstances.delete(mediaEl._afHls);
      } catch (_) {}
      mediaEl._afHls = null;
    }

    delete mediaEl.dataset.afUserInitiated;
    try {
      mediaEl.removeAttribute('src');
      mediaEl.removeAttribute('poster');
      mediaEl.preload = 'none';
      mediaEl.load();
    } catch (_) {}
  }

  function pauseAndReleaseAllHiddenMedia() {
    document.querySelectorAll('video, audio').forEach((el) => {
      const isHidden = document.hidden ||
        el.offsetParent === null ||
        el.closest('[hidden], .hidden, [style*="display: none"], [style*="display:none"]');
      if (isHidden && !el.paused) {
        try {
          el.pause();
        } catch (_) {}
        if (el._afHls) {
          try { el._afHls.stopLoad(); } catch (_) {}
        }
      }
    });
  }

  function scanAndProtectDom(root = document) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('video, audio').forEach(enforceMediaElementRules);
    root.querySelectorAll('img').forEach(optimizeImageElement);
  }

  function startDomObserver() {
    if (mediaObserver || typeof MutationObserver === 'undefined') return;

    if (typeof IntersectionObserver !== 'undefined') {
      visibilityIntersectionObserver = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          const el = entry.target;
          if (!entry.isIntersecting && !el.paused) {
            try { el.pause(); } catch (_) {}
            if (el._afHls) {
              try { el._afHls.stopLoad(); } catch (_) {}
            }
          }
        });
      }, { threshold: 0.05 });
    }

    scanAndProtectDom(document);

    mediaObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') {
            enforceMediaElementRules(node);
          } else if (node.tagName === 'IMG') {
            optimizeImageElement(node);
          } else if (node.querySelectorAll) {
            scanAndProtectDom(node);
          }
        }
      }
    });

    if (document.body) {
      mediaObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        scanAndProtectDom(document);
        mediaObserver.observe(document.body, { childList: true, subtree: true });
      }, { once: true });
    }
  }

  /* ------------------------------------------------------------------------
     4. VISIBILITY, POLLING & BACKGROUND TASK GOVERNANCE
     ------------------------------------------------------------------------ */
  function canRunBackgroundTask() {
    if (document.hidden) return false;
    return getProfileConfig().allowBackgroundRequests;
  }

  function registerManagedInterval(key, callback, intervalMs, { requireVisible = true, allowInUltra = false } = {}) {
    clearManagedInterval(key);
    const entry = {
      key,
      callback,
      intervalMs: Math.max(5000, Number(intervalMs) || 30000),
      requireVisible,
      allowInUltra,
      timerId: null
    };
    managedIntervals.set(key, entry);
    syncSingleInterval(entry);
    return key;
  }

  function syncSingleInterval(entry) {
    const cfg = getProfileConfig();
    const blockedByVisibility = entry.requireVisible && document.hidden;
    const blockedByProfile = !entry.allowInUltra && !cfg.allowPolling;

    if (blockedByVisibility || blockedByProfile) {
      if (entry.timerId) {
        clearInterval(entry.timerId);
        entry.timerId = null;
      }
      return;
    }

    if (!entry.timerId) {
      entry.timerId = setInterval(() => {
        if (entry.requireVisible && document.hidden) return;
        Promise.resolve(entry.callback()).catch(() => {});
      }, entry.intervalMs);
    }
  }

  function syncManagedIntervals() {
    managedIntervals.forEach(syncSingleInterval);
  }

  function clearManagedInterval(key) {
    const entry = managedIntervals.get(key);
    if (entry && entry.timerId) {
      clearInterval(entry.timerId);
    }
    managedIntervals.delete(key);
  }

  /* ------------------------------------------------------------------------
     5. SETTINGS UI RENDERER (FOR USER & CREATOR SETTINGS)
     ------------------------------------------------------------------------ */
  function renderProfileSelectorWidget(containerSelector) {
    const container = typeof containerSelector === 'string'
      ? document.querySelector(containerSelector)
      : containerSelector;
    if (!container) return;

    const current = getProfileConfig();
    const conn = getConnectionInfo();

    container.innerHTML = `
      <div class="af-data-profile-card" style="background:#0b1324;border:1px solid rgba(245,207,91,0.35);border-radius:14px;padding:16px;color:#f8fafc;font-family:Inter,system-ui,sans-serif;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
          <div>
            <strong style="font-size:0.98rem;color:#f5cf5b;">Data Usage &amp; Streaming Quality</strong>
            <p style="margin:2px 0 0;font-size:0.78rem;color:#94a3b8;">
              Network: ${conn.effectiveType.toUpperCase()}${conn.saveData ? ' • Device Data Saver ON' : ''}
            </p>
          </div>
          <button type="button" data-af-reset-profile style="background:transparent;color:#cbd5e1;border:1px solid rgba(148,163,184,0.35);border-radius:8px;padding:5px 10px;font-size:0.74rem;cursor:pointer;">
            Auto Detect
          </button>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;">
          ${Object.values(PROFILES).map((p) => {
            const active = p.id === current.id;
            return `
              <button type="button" data-af-select-profile="${p.id}" style="text-align:left;padding:12px;border-radius:10px;cursor:pointer;border:1.5px solid ${active ? '#f5cf5b' : 'rgba(148,163,184,0.22)'};background:${active ? 'rgba(245,207,91,0.12)' : 'rgba(15,23,42,0.75)'};color:#f8fafc;">
                <div style="font-weight:800;font-size:0.86rem;color:${active ? '#f5cf5b' : '#ffffff'};">${p.label}</div>
                <div style="font-size:0.74rem;color:#cbd5e1;margin-top:4px;">Max Video: <strong>${p.maxVideoHeight}p</strong></div>
                <div style="font-size:0.71rem;color:#94a3b8;margin-top:2px;">
                  ${p.id === 'ultra' ? '360p clear • Small thumbnails' : p.id === 'balanced' ? '480p clear • Moderate images' : '720p HD • Crisp full detail'}
                </div>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;

    container.querySelectorAll('[data-af-select-profile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = btn.getAttribute('data-af-select-profile');
        setProfile(chosen, { manual: true });
        renderProfileSelectorWidget(container);
      });
    });

    const resetBtn = container.querySelector('[data-af-reset-profile]');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        resetToAutoProfile();
        renderProfileSelectorWidget(container);
      });
    }
  }

  /* ------------------------------------------------------------------------
     6. SERVICE WORKER REGISTRATION & GLOBAL LISTENERS
     ------------------------------------------------------------------------ */
  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register(SW_PATH, { scope: '/' }).catch(() => {});
      }, { once: true });
    }
  }

  document.addEventListener('visibilitychange', () => {
    syncManagedIntervals();
    if (document.hidden) {
      pauseAndReleaseAllHiddenMedia();
      const reqMgr = global.AfristoryRequestManager || global.AfriStoryRequestManager;
      if (reqMgr && typeof reqMgr.cancelNonEssential === 'function') {
        reqMgr.cancelNonEssential();
      }
    }
  });

  ['pagehide', 'beforeunload'].forEach((evt) => {
    window.addEventListener(evt, () => {
      activeHlsInstances.forEach((hls) => {
        try { hls.destroy(); } catch (_) {}
      });
      activeHlsInstances.clear();
      managedIntervals.forEach((entry) => {
        if (entry.timerId) clearInterval(entry.timerId);
      });
      managedIntervals.clear();
    });
  });

  const connObj = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (connObj && typeof connObj.addEventListener === 'function') {
    connObj.addEventListener('change', () => {
      if (localStorage.getItem(MANUAL_OVERRIDE_KEY) !== '1') {
        setProfile(detectRecommendedProfile(), { manual: false });
      }
    });
  }

  const initialProfile = getActiveProfileId();
  document.documentElement.setAttribute('data-af-data-profile', initialProfile);
  startDomObserver();
  registerServiceWorker();

  const DataControllerAPI = {
    PROFILES,
    init: () => {
      startDomObserver();
      return DataControllerAPI;
    },
    getMode: () => {
      const id = getActiveProfileId();
      return id === 'ultra' ? 'ultra-saver' : id;
    },
    getProfile: getActiveProfileId,
    getProfileConfig,
    isUltraSaver: () => getActiveProfileId() === 'ultra',
    setProfile,
    resetToAutoProfile,
    getConnectionInfo,
    getMaxVideoHeight: () => getProfileConfig().maxVideoHeight,
    getMaxVideoBitrate: () => getProfileConfig().maxVideoBitrate,
    optimizeImageUrl,
    getOptimizedImageUrl: (rawUrl, options = {}) =>
      optimizeImageUrl(rawUrl, typeof options === 'number' ? options : options?.width),
    buildResponsiveSrcset,
    scanAndProtectDom,
    guardMediaElement: scanAndProtectDom,
    enforceMediaElementRules,
    attachManagedHlsPlayer,
    destroyMediaResources,
    pauseAndReleaseAllHiddenMedia,
    canRunBackgroundTask,
    registerManagedInterval,
    clearManagedInterval,
    renderProfileSelectorWidget
  };

  global.AfristoryDataController = DataControllerAPI;
  global.AfriStoryDataController = DataControllerAPI;
  global.AfristoryDataControl = DataControllerAPI;
  global.AfriStoryDataControl = DataControllerAPI;

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-data-profile-mount], #settings-data-profile').forEach((el) => {
      renderProfileSelectorWidget(el);
    });
  });
})(window);
