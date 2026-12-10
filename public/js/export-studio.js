/* ==========================================================================
   AFRISTORY CREATOR & ADMIN EXPORT STUDIO — FAST HARDWARE-SAFE MP4 ENGINE
   • Sequential forward video capture (eliminates frame-seek & flush deadlocks)
   • Safe-zone watermark placement (clears YouTube Shorts / TikTok top icons)
   • Brightened MP4 output & high-visibility post-export Share/Save panel
   • Series poster strictly isolated to top Series Details card
   ========================================================================== */

(function (global) {
  'use strict';

  const MP4_MUXER_CDN = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js';
  const HLS_JS_CDN = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
  const EXPORT_CSS_HREF = '/css/export-studio.css';

  const BRAND_NAME = 'AFRISTORY';
  const BRAND_TAGLINE = 'THE DIGITAL HOME OF AFRICAN STORYTELLING';
  const BRAND_CTA = 'WATCH MORE AFRICAN STORIES';
  const BRAND_DOMAIN = 'afristory.live';

  const INTRO_DURATION_SEC = 2.5;
  const OUTRO_DURATION_SEC = 5.5;
  const EPISODE_BADGE_SEC = 10.0;
  const TARGET_FPS = 24;
  const HISTORY_CACHE_TTL_MS = 60000;
  const HISTORY_STORAGE_KEY = 'af_export_history_meta_v1';

  const state = {
    isOpen: false,
    isProcessing: false,
    isPreviewLoaded: false,
    isPreviewPlaying: false,
    isLoadingPreview: false,
    previewSourceUrl: '',
    abortController: null,
    previewAbortController: null,
    previewHls: null,
    previewRafId: null,
    previewAnimStart: 0,
    currentEpisode: null,
    permissions: { role: 'creator', canToggleIntro: true },
    resolution: '720p',
    orientationMode: 'auto', // 'auto' | 'portrait' | 'landscape'
    includeIntro: true,
    includeOutro: true,
    keepWatermark: true,
    previewMode: 'branded', // 'branded' | 'original' | 'intro' | 'outro'
    aiHighlights: [],
    selectedHighlightIdx: -1,
    aiAnalysisJobs: new Map(),
    activeExportJobs: new Map(),
    currentJobStatus: null,
    outputBlob: null,
    outputUrl: null,
    outputFilename: '',
    activeSessionId: null,
    studioMode: 'creator', // 'creator' | 'admin'
    creatorProfile: null,
    creatorSeriesList: [],
    adminSeriesList: [],
    mountContainer: null,
    lastHistoryFetchAt: 0,
    inFlightRequests: new Map()
  };

  /* ------------------------------------------------------------------------
     0. LINK EXTERNAL STYLESHEET & INJECT STAGE / SAFE-ZONE / BRIGHT SHARE UI
     ------------------------------------------------------------------------ */
  function ensureStudioStyles() {
    const existingLink = document.querySelector(`link[href*="${EXPORT_CSS_HREF}"]`);
    if (existingLink) {
      if (!existingLink.href.includes('v=20261211a')) {
        existingLink.href = `${EXPORT_CSS_HREF}?v=20261211a`;
      }
    } else {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `${EXPORT_CSS_HREF}?v=20261211a`;
      document.head.appendChild(link);
    }

    if (!document.getElementById('afExportStudioPrecisionCSS')) {
      const style = document.createElement('style');
      style.id = 'afExportStudioPrecisionCSS';
      style.textContent = `
        #afExportStage {
          position: relative;
          width: 100%;
          aspect-ratio: var(--af-stage-ratio, 9 / 16);
          max-height: 62vh;
          margin: 0 auto;
          background: radial-gradient(circle at 50% 35%, #102142 0%, #050a14 75%, #03060d 100%);
          border-radius: 14px;
          overflow: hidden;
          border: 1px solid rgba(245, 207, 91, 0.28);
          display: flex;
          align-items: center;
          justify-content: center;
        }
        #afExportStage.is-portrait-stage {
          max-width: 340px;
        }
        #afExportStage:not(.is-portrait-stage) {
          max-width: 100%;
          max-height: 46vh;
        }
        #afExportPreviewVideo {
          width: 100%;
          height: 100%;
          object-fit: cover;
          object-position: center 20%;
          display: block;
          background: #040812;
          filter: brightness(1.06) contrast(1.03);
        }
        #afExportPreviewCanvas {
          width: 100%;
          height: 100%;
          display: block;
        }
        .af-live-brand-overlay {
          position: absolute;
          inset: 0;
          z-index: 3;
          pointer-events: none;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          padding: 12px;
        }
        /* Portrait safe-zone: lowered below YouTube Shorts / TikTok top-right header icons */
        #afExportStage.is-portrait-stage .af-live-wm-pill {
          margin-top: 16%;
          margin-right: 3%;
        }
        .af-live-wm-pill {
          align-self: flex-end;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          background: rgba(14, 26, 52, 0.88);
          border: 1.5px solid #ffe074;
          border-radius: 9px;
          padding: 4px 10px 4px 6px;
          color: #ffffff;
          font-weight: 800;
          font-size: 0.72rem;
          letter-spacing: 0.04em;
          box-shadow: 0 4px 14px rgba(0, 0, 0, 0.48);
        }
        .af-live-wm-emblem {
          width: 18px;
          height: 18px;
          border-radius: 50%;
          background: #0b1428;
          border: 1.5px solid #ffe074;
          color: #ffe074;
          font-weight: 900;
          font-size: 0.68rem;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        .af-live-ep-banner {
          align-self: center;
          width: 88%;
          max-width: 300px;
          margin-bottom: 26px;
          text-align: center;
          filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.65));
        }
        .af-live-ep-banner-top {
          background: rgba(7, 12, 23, 0.95);
          border: 1.5px solid #f5cf5b;
          border-radius: 6px 6px 2px 2px;
          padding: 5px 10px;
          color: #ffffff;
          font-weight: 900;
          font-size: 0.78rem;
          letter-spacing: 0.03em;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .af-live-ep-banner-sub {
          width: 74%;
          margin: 0 auto;
          background: linear-gradient(90deg, #f5cf5b, #ffe89e, #c69314);
          color: #060b16;
          font-weight: 900;
          font-size: 0.66rem;
          letter-spacing: 0.05em;
          padding: 2px 8px;
          border-radius: 0 0 6px 6px;
        }
        .af-stage-empty-cue {
          position: absolute;
          inset: 0;
          z-index: 2;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 8px;
          color: #cbd5e1;
          font-size: 0.78rem;
          font-weight: 600;
          text-align: center;
          padding: 16px;
          pointer-events: none;
        }
        /* Bright, luminous post-export delivery & share card */
        #afExportDeliveryBox.is-visible {
          background: linear-gradient(135deg, #10392b 0%, #154d39 55%, #1c5f47 100%) !important;
          border: 1.5px solid #4ade80 !important;
          box-shadow: 0 10px 28px rgba(34, 197, 94, 0.25) !important;
          padding: 16px !important;
          border-radius: 14px !important;
        }
        #afExportDeliveryBox strong {
          color: #ffffff !important;
          font-size: 0.96rem !important;
          letter-spacing: 0.02em;
        }
        #afExportSaveBtn {
          background: linear-gradient(135deg, #4ade80 0%, #22c55e 100%) !important;
          color: #04130a !important;
          font-weight: 900 !important;
          border: none !important;
          box-shadow: 0 6px 18px rgba(74, 222, 128, 0.35) !important;
        }
        #afExportShareBtn {
          background: linear-gradient(135deg, #ffe89e 0%, #f5cf5b 100%) !important;
          color: #060b16 !important;
          font-weight: 900 !important;
          border: none !important;
          box-shadow: 0 6px 18px rgba(245, 207, 91, 0.35) !important;
        }
        #afExportShareNote {
          color: #ecfdf5 !important;
          font-weight: 600 !important;
        }
        .af-export-candidates {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 10px;
          margin-top: 10px;
        }
        .af-export-candidates.is-portrait-cards {
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 8px;
        }
        @media (max-width: 420px) {
          .af-export-candidates.is-portrait-cards {
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 10px;
          }
        }
        .af-export-candidate-card {
          position: relative;
          width: 100%;
          aspect-ratio: 16 / 9;
          padding: 0 !important;
          margin: 0;
          overflow: hidden !important;
          border-radius: 10px;
          background: #050a14;
          border: 1.5px solid rgba(245, 207, 91, 0.25);
          cursor: pointer;
          display: block;
        }
        .af-export-candidates.is-portrait-cards .af-export-candidate-card {
          aspect-ratio: 9 / 16;
        }
        .af-export-candidate-card.is-selected {
          border-color: #f5cf5b;
          box-shadow: 0 0 0 2px rgba(245, 207, 91, 0.35);
        }
        .af-export-candidate-card img,
        .af-export-candidate-card video {
          position: absolute;
          inset: 0;
          width: 100% !important;
          height: 100% !important;
          max-width: none !important;
          max-height: none !important;
          object-fit: cover !important;
          object-position: center 20% !important;
          display: block;
          pointer-events: none;
        }
        .af-export-candidate-time {
          position: absolute;
          left: 6px;
          bottom: 6px;
          z-index: 2;
          background: rgba(6, 11, 22, 0.88);
          color: #f5cf5b;
          border: 1px solid rgba(245, 207, 91, 0.45);
          border-radius: 6px;
          padding: 2px 6px;
          font-size: 0.7rem;
          font-weight: 800;
        }
      `;
      document.head.appendChild(style);
    }
  }

  /* ------------------------------------------------------------------------
     1. DATA PROFILE, AUTH & DEDUPLICATED NETWORK HELPERS
     ------------------------------------------------------------------------ */
  function getDataProfile() {
    const dc = global.AfriStoryDataController || global.AfristoryDataController;
    if (dc) {
      if (typeof dc.getMode === 'function') return dc.getMode();
      if (typeof dc.getProfile === 'function') return dc.getProfile();
    }
    const saved = localStorage.getItem('af_data_mode') || localStorage.getItem('af_data_profile');
    if (saved === 'balanced' || saved === 'high' || saved === 'ultra') return saved;
    return 'ultra';
  }

  function getMaxAllowedPreviewHeight() {
    const profile = getDataProfile();
    if (profile === 'ultra') return 480;
    return 720;
  }

  function optimizeThumbnailUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
    const dc = global.AfriStoryDataController || global.AfristoryDataController;
    if (dc && typeof dc.optimizeImageUrl === 'function') {
      return dc.optimizeImageUrl(trimmed, 360);
    }
    if (trimmed.includes('res.cloudinary.com') && trimmed.includes('/upload/') && !trimmed.includes('/w_')) {
      return trimmed.replace('/upload/', '/upload/c_limit,w_360,q_auto:eco,f_auto/');
    }
    return trimmed;
  }

  function buildFallbackPosterDataUrl(title = 'AFRISTORY', epNum = '01') {
    const safeTitle = String(title || 'AFRISTORY ORIGINAL')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .slice(0, 26);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="440" viewBox="0 0 320 440">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#17233b"/>
          <stop offset="55%" stop-color="#0a101d"/>
          <stop offset="100%" stop-color="#050811"/>
        </linearGradient>
        <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#ffe89e"/>
          <stop offset="100%" stop-color="#d4a017"/>
        </linearGradient>
      </defs>
      <rect width="320" height="440" fill="url(#bg)"/>
      <rect x="12" y="12" width="296" height="416" rx="14" fill="none" stroke="url(#gold)" stroke-opacity="0.45" stroke-width="2"/>
      <circle cx="160" cy="155" r="44" fill="#070c17" stroke="url(#gold)" stroke-width="4"/>
      <text x="160" y="170" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-size="48" fill="url(#gold)">A</text>
      <text x="160" y="242" text-anchor="middle" font-family="Arial,sans-serif" font-weight="800" font-size="14" letter-spacing="2" fill="#f5cf5b">AFRISTORY</text>
      <text x="160" y="276" text-anchor="middle" font-family="Arial,sans-serif" font-weight="700" font-size="15" fill="#ffffff">${safeTitle}</text>
      <text x="160" y="306" text-anchor="middle" font-family="Arial,sans-serif" font-weight="700" font-size="12" fill="#94a3b8">EPISODE ${String(epNum).padStart(2, '0')}</text>
    </svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function resolveSeriesCardPosterUrl(episode) {
    if (!episode) return '';
    const seriesObj = episode.series || {};
    const seriesId = String(seriesObj._id || seriesObj.id || episode.seriesId || '');
    const catalogMatch = getActiveSeriesList().find((s) => String(s._id || s.id) === seriesId) || {};

    const candidates = [
      seriesObj.coverImage,
      seriesObj.coverUrl,
      seriesObj.thumbnailUrl,
      seriesObj.poster,
      seriesObj.posterUrl,
      catalogMatch.coverImage,
      catalogMatch.coverUrl,
      catalogMatch.thumbnailUrl,
      catalogMatch.poster,
      episode.thumbnailUrl,
      episode.posterUrl,
      episode.coverImage,
      episode.coverUrl,
      episode.poster
    ];

    for (const url of candidates) {
      if (typeof url === 'string' && url.trim()) {
        return optimizeThumbnailUrl(url.trim());
      }
    }
    return '';
  }

  function getAuthToken() {
    const keys = ['token', 'authToken', 'jwt', 'afristory_token', 'afrostory_token', 'adminToken'];
    for (const key of keys) {
      const val = localStorage.getItem(key) || sessionStorage.getItem(key);
      if (val && val !== 'null' && val !== 'undefined') return val;
    }
    return null;
  }

  function generateUniqueId(prefix = 'exp') {
    const rand = Math.random().toString(36).slice(2, 10);
    return `${prefix}_${Date.now().toString(36)}_${rand}`;
  }

  function buildExportIdempotencyKey(epId, opts) {
    return [
      'af_exp',
      String(epId || 'unknown'),
      opts.resolution || '720p',
      opts.orientationMode || 'auto',
      opts.includeIntro ? '1' : '0',
      opts.includeOutro ? '1' : '0',
      opts.keepWatermark ? '1' : '0'
    ].join(':');
  }

  function unwrapApiPayload(raw) {
    if (
      raw &&
      typeof raw === 'object' &&
      raw.data !== undefined &&
      !raw.episode &&
      !raw.logs &&
      !raw.series &&
      !raw.streamAccess &&
      !raw.creator &&
      !raw.highlights
    ) {
      return raw.data;
    }
    return raw;
  }

  async function apiRequest(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const dedupeKey = method === 'GET' ? `${method}:${url}` : null;

    if (dedupeKey && state.inFlightRequests.has(dedupeKey)) {
      return state.inFlightRequests.get(dedupeKey);
    }

    const execute = async () => {
      const token = getAuthToken();
      const headers = Object.assign(
        { 'Content-Type': 'application/json', 'X-Data-Profile': getDataProfile() },
        options.headers || {}
      );
      if (token && !headers.Authorization) {
        headers.Authorization = `Bearer ${token}`;
      }

      const controller = options.signal ? null : new AbortController();
      const timeoutId = controller ? setTimeout(() => controller.abort(), options.timeoutMs || 25000) : null;

      try {
        const res = await fetch(url, Object.assign({}, options, {
          headers,
          credentials: 'include',
          signal: options.signal || (controller ? controller.signal : undefined)
        }));

        let data = {};
        try {
          data = await res.json();
        } catch (_) {
          data = {};
        }

        if (!res.ok || data.success === false) {
          const err = new Error(data.message || data.error || `Request failed (${res.status})`);
          err.status = res.status;
          err.code = data.code || 'API_ERROR';
          throw err;
        }
        return unwrapApiPayload(data);
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    };

    const promise = execute().finally(() => {
      if (dedupeKey) state.inFlightRequests.delete(dedupeKey);
    });

    if (dedupeKey) {
      state.inFlightRequests.set(dedupeKey, promise);
    }
    return promise;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDuration(sec) {
    const total = Math.max(0, Math.floor(Number(sec) || 0));
    if (total === 0) return '00:00';
    const m = Math.floor(total / 60);
    const s = total % 60;
    if (m >= 10 && s === 0) return `~${m} mins`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function estimateExportTimeLabel(sec) {
    const total = Math.max(0, Number(sec) || 0);
    if (total <= 90) return '~ 10–25 secs';
    if (total <= 600) return '~ 25–60 secs';
    return '~ 1–2 mins';
  }

  function buildExportFilename(seriesTitle, episodeNumber) {
    const cleanSeries = String(seriesTitle || 'AFRISTORY-Series')
      .trim()
      .replace(/[^a-zA-Z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'AFRISTORY-Series';

    const epNum = String(episodeNumber ?? 1).padStart(2, '0');
    return `${cleanSeries}-Episode-${epNum}-AFRISTORY.mp4`;
  }

  function easeOutCubic(t) {
    const x = Math.min(1, Math.max(0, t));
    return 1 - Math.pow(1 - x, 3);
  }

  function easeInOutQuad(t) {
    const x = Math.min(1, Math.max(0, t));
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  }

  function yieldToBrowser() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function requestExportWakeLock() {
    try {
      if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
        return await navigator.wakeLock.request('screen');
      }
    } catch (_) {}
    return null;
  }

  /* ------------------------------------------------------------------------
     2. MEDIA LIFECYCLE & RESOURCE RELEASE
     ------------------------------------------------------------------------ */
  function releasePreviewMedia() {
    stopPreviewLoop();
    state.isPreviewLoaded = false;
    state.isPreviewPlaying = false;
    state.isLoadingPreview = false;
    state.previewSourceUrl = '';

    if (state.previewAbortController) {
      try { state.previewAbortController.abort(); } catch (_) {}
      state.previewAbortController = null;
    }

    if (state.previewHls) {
      try {
        state.previewHls.stopLoad();
        state.previewHls.detachMedia();
        state.previewHls.destroy();
      } catch (_) {}
      state.previewHls = null;
    }

    const videoEl = document.getElementById('afExportPreviewVideo');
    if (videoEl) {
      try {
        videoEl.pause();
        videoEl.removeAttribute('src');
        videoEl.removeAttribute('poster');
        videoEl.preload = 'none';
        videoEl.load();
      } catch (_) {}
    }

    const playBtn = document.getElementById('afExportPlayPreviewBtn');
    const releaseBtn = document.getElementById('afExportReleasePreviewBtn');
    if (playBtn) {
      playBtn.disabled = false;
      playBtn.style.display = state.currentEpisode ? 'inline-flex' : 'none';
      playBtn.textContent = '▶ PLAY';
    }
    if (releaseBtn) {
      releaseBtn.style.display = 'none';
    }
  }

  /* ------------------------------------------------------------------------
     3. CREATOR & ADMIN CATALOG LOADERS (METADATA ONLY)
     ------------------------------------------------------------------------ */
  async function fetchCreatorCatalog(forceRefresh = false) {
    if (!forceRefresh && state.creatorSeriesList.length > 0 && state.creatorProfile) {
      return { creator: state.creatorProfile, series: state.creatorSeriesList };
    }

    try {
      const catalogRes = await apiRequest('/api/export/creator/catalog');
      if (catalogRes && Array.isArray(catalogRes.series)) {
        state.creatorProfile = catalogRes.creator || state.creatorProfile;
        state.creatorSeriesList = catalogRes.series;
        return { creator: state.creatorProfile, series: state.creatorSeriesList };
      }
    } catch (_) {}

    const creatorProfile = await apiRequest('/api/creators/me/profile');
    const creator = creatorProfile?.creator || creatorProfile;
    if (!creator || !creator._id) {
      throw new Error('Creator profile not found. Complete creator onboarding to export episodes.');
    }

    state.creatorProfile = creator;

    const seriesRes = await apiRequest(`/api/creators/${encodeURIComponent(creator._id)}/series?limit=50`);
    const rawSeriesList = Array.isArray(seriesRes?.series) ? seriesRes.series : [];

    state.creatorSeriesList = rawSeriesList;
    return { creator, series: rawSeriesList };
  }

  /* ------------------------------------------------------------------------
     4. ON-DEMAND SCRIPT LOADERS (MP4-MUXER & HLS.JS)
     ------------------------------------------------------------------------ */
  function loadExternalScript(src, globalCheckFn, errMsg) {
    if (globalCheckFn()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', () => reject(new Error(errMsg)));
        return;
      }
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => {
        if (globalCheckFn()) resolve();
        else reject(new Error(errMsg));
      };
      script.onerror = () => reject(new Error(errMsg));
      document.head.appendChild(script);
    });
  }

  async function loadMp4Muxer() {
    await loadExternalScript(
      MP4_MUXER_CDN,
      () => Boolean(global.Mp4Muxer),
      'Failed to load MP4 encoder module.'
    );
    return global.Mp4Muxer;
  }

  async function loadHlsLibrary() {
    await loadExternalScript(
      HLS_JS_CDN,
      () => Boolean(global.Hls),
      'Failed to load HLS streaming module.'
    );
    return global.Hls;
  }

  async function detectEncoderSupport(width, height) {
    if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
      return {
        supported: false,
        reason: 'This browser/device does not support WebCodecs hardware MP4 encoding. Please use an updated Chrome, Edge, or Android Chrome browser.'
      };
    }

    const avcCodecs = ['avc1.42001f', 'avc1.4d0028', 'avc1.640028'];
    let selectedVideoCodec = null;
    const bitrate = width * height >= 1920 * 1080 ? 4_500_000 : 2_600_000;

    for (const codec of avcCodecs) {
      try {
        const support = await VideoEncoder.isConfigSupported({
          codec,
          width,
          height,
          bitrate,
          framerate: TARGET_FPS
        });
        if (support && support.supported) {
          selectedVideoCodec = codec;
          break;
        }
      } catch (_) {}
    }

    if (!selectedVideoCodec) {
      return {
        supported: false,
        reason: `H.264 MP4 encoding at ${width}x${height} is not supported on this device.`
      };
    }

    let audioSupported = false;
    try {
      const audioCheck = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 128000
      });
      audioSupported = Boolean(audioCheck && audioCheck.supported);
    } catch (_) {
      audioSupported = false;
    }

    return {
      supported: true,
      videoCodec: selectedVideoCodec,
      bitrate,
      audioSupported
    };
  }

  /* ------------------------------------------------------------------------
     5. RESOLUTION, ORIENTATION & FULL-FILL FRAMING CALCULATOR
     ------------------------------------------------------------------------ */
  function computeTargetDimensions(srcWidth, srcHeight, preset, orientationMode = 'auto') {
    const w = Number(srcWidth) || 1280;
    const h = Number(srcHeight) || 720;
    const shortSideTarget = preset === '1080p' ? 1080 : 720;

    let isPortrait = h > w;
    if (orientationMode === 'portrait') isPortrait = true;
    if (orientationMode === 'landscape') isPortrait = false;

    let outW, outH;
    if (orientationMode === 'portrait') {
      outW = shortSideTarget;
      outH = Math.round((shortSideTarget * 16) / 9);
    } else if (orientationMode === 'landscape') {
      outH = shortSideTarget;
      outW = Math.round((shortSideTarget * 16) / 9);
    } else if (isPortrait) {
      outW = shortSideTarget;
      outH = Math.round((shortSideTarget / w) * h);
    } else {
      outH = shortSideTarget;
      outW = Math.round((shortSideTarget / h) * w);
    }

    outW = outW % 2 === 0 ? outW : outW + 1;
    outH = outH % 2 === 0 ? outH : outH + 1;

    return { width: outW, height: outH, isPortrait };
  }

  function drawMediaCoverFilled(ctx, media, srcW, srcH, dstW, dstH) {
    if (!media || !srcW || !srcH) return;
    const coverScale = Math.max(dstW / srcW, dstH / srcH);
    const drawW = srcW * coverScale;
    const drawH = srcH * coverScale;
    const offsetX = (dstW - drawW) * 0.5;
    const offsetY = (dstH - drawH) * 0.35;
    ctx.drawImage(media, offsetX, offsetY, drawW, drawH);
  }

  /* ------------------------------------------------------------------------
     6. CINEMATIC AFRISTORY CANVAS RENDERERS (INTRO / OUTRO & MP4 ENCODER)
     ------------------------------------------------------------------------ */
  function drawGoldEmblemRing(ctx, cx, cy, radius, ringProgress = 1) {
    ctx.save();
    const grad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    grad.addColorStop(0, '#ffe89e');
    grad.addColorStop(0.5, '#f5cf5b');
    grad.addColorStop(1, '#c69314');

    const glow = ctx.createRadialGradient(cx, cy, radius * 0.5, cx, cy, radius * 1.7);
    glow.addColorStop(0, 'rgba(245, 207, 91, 0.36)');
    glow.addColorStop(1, 'rgba(245, 207, 91, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.7, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#070c17';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(
      cx,
      cy,
      radius,
      -Math.PI * 0.5,
      -Math.PI * 0.5 + Math.PI * 2 * Math.min(1, Math.max(0, ringProgress))
    );
    ctx.lineWidth = Math.max(2.5, radius * 0.14);
    ctx.strokeStyle = grad;
    ctx.stroke();

    ctx.fillStyle = grad;
    ctx.font = `900 ${Math.round(radius * 1.18)}px 'Space Grotesk', Inter, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('A', cx, cy + radius * 0.05);
    ctx.restore();
  }

  function drawGoldenWaveRibbons(ctx, w, h, p, variant = 'intro') {
    ctx.save();
    const shimmerShift = Math.sin(p * Math.PI) * (w * 0.04);

    const topGrad = ctx.createLinearGradient(w * 0.3, 0, w, h * 0.32);
    topGrad.addColorStop(0, 'rgba(245, 207, 91, 0)');
    topGrad.addColorStop(0.55, 'rgba(245, 207, 91, 0.6)');
    topGrad.addColorStop(1, 'rgba(255, 232, 158, 0.9)');

    ctx.strokeStyle = topGrad;
    ctx.lineWidth = Math.max(3, Math.min(w, h) * 0.013);
    ctx.shadowColor = 'rgba(245, 207, 91, 0.65)';
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.moveTo(w * 0.35 + shimmerShift, -10);
    ctx.quadraticCurveTo(w * 0.72, h * 0.12, w + 12, h * 0.06);
    ctx.stroke();

    const botGrad = ctx.createLinearGradient(0, h * 0.78, w, h);
    botGrad.addColorStop(0, 'rgba(255, 232, 158, 0.95)');
    botGrad.addColorStop(0.45, 'rgba(212, 160, 23, 0.72)');
    botGrad.addColorStop(1, 'rgba(245, 207, 91, 0.16)');

    ctx.strokeStyle = botGrad;
    ctx.lineWidth = Math.max(4, Math.min(w, h) * 0.019);
    ctx.beginPath();
    ctx.moveTo(-12, h * 0.84);
    ctx.bezierCurveTo(
      w * 0.28 + shimmerShift,
      h * 0.98,
      w * 0.68 - shimmerShift,
      h * (variant === 'intro' ? 0.86 : 0.96),
      w + 12,
      h * 0.88
    );
    ctx.stroke();

    ctx.lineWidth = Math.max(1.5, Math.min(w, h) * 0.0045);
    ctx.beginPath();
    ctx.moveTo(-12, h * 0.87);
    ctx.bezierCurveTo(w * 0.32, h * 1.0, w * 0.72, h * 0.89, w + 12, h * 0.91);
    ctx.stroke();

    ctx.shadowBlur = 0;
    const stars = [
      [0.18, 0.16, 1.8], [0.82, 0.19, 2.2], [0.24, 0.29, 1.4],
      [0.76, 0.31, 1.7], [0.15, 0.44, 1.5], [0.85, 0.42, 2.0],
      [0.32, 0.12, 1.6], [0.68, 0.14, 1.4]
    ];
    stars.forEach(([sx, sy, sr], i) => {
      const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(p * Math.PI * 2 + i));
      ctx.fillStyle = `rgba(255, 235, 165, ${twinkle.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(w * sx, h * sy, sr, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.restore();
  }

  function drawCitySkylineSilhouette(ctx, w, h) {
    ctx.save();
    const baseH = h * 0.88;
    const horizonGlow = ctx.createLinearGradient(0, h * 0.68, 0, h);
    horizonGlow.addColorStop(0, 'rgba(212, 160, 23, 0)');
    horizonGlow.addColorStop(0.65, 'rgba(212, 145, 35, 0.26)');
    horizonGlow.addColorStop(1, 'rgba(10, 14, 24, 0.94)');
    ctx.fillStyle = horizonGlow;
    ctx.fillRect(0, h * 0.68, w, h * 0.32);

    const towers = [
      [0.64, 0.05, 0.12],
      [0.70, 0.06, 0.18],
      [0.77, 0.045, 0.14],
      [0.83, 0.075, 0.24],
      [0.91, 0.06, 0.15]
    ];
    ctx.fillStyle = 'rgba(7, 12, 23, 0.9)';
    towers.forEach(([tx, tw, th]) => {
      const rx = w * tx;
      const rw = w * tw;
      const rh = h * th;
      const ry = baseH - rh;
      ctx.fillRect(rx, ry, rw, rh + h * 0.12);
      ctx.fillStyle = 'rgba(245, 207, 91, 0.45)';
      for (let wy = ry + 8; wy < baseH - 6; wy += 9) {
        for (let wx = rx + 4; wx < rx + rw - 4; wx += 7) {
          if ((Math.floor(wx + wy) % 3) === 0) {
            ctx.fillRect(wx, wy, 2.2, 3.5);
          }
        }
      }
      ctx.fillStyle = 'rgba(7, 12, 23, 0.9)';
    });
    ctx.restore();
  }

  function drawSavannahSunsetBackdrop(ctx, w, h) {
    ctx.save();
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#040812');
    sky.addColorStop(0.48, '#0b1933');
    sky.addColorStop(0.74, '#7c4514');
    sky.addColorStop(0.88, '#e08922');
    sky.addColorStop(1, '#140c06');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    const sunX = w * 0.5;
    const sunY = h * 0.85;
    const sunR = Math.min(w, h) * 0.065;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, sunR * 0.15, sunX, sunY, sunR * 4.2);
    sunGlow.addColorStop(0, 'rgba(255, 248, 214, 0.98)');
    sunGlow.addColorStop(0.28, 'rgba(255, 196, 74, 0.72)');
    sunGlow.addColorStop(1, 'rgba(224, 137, 34, 0)');
    ctx.fillStyle = sunGlow;
    ctx.beginPath();
    ctx.arc(sunX, sunY, sunR * 4.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#0d0906';
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, h * 0.84);
    ctx.quadraticCurveTo(w * 0.25, h * 0.81, w * 0.52, h * 0.85);
    ctx.quadraticCurveTo(w * 0.78, h * 0.82, w, h * 0.84);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    const treeX = h > w ? w * 0.24 : w * 0.82;
    const treeBaseY = h * 0.86;
    const scale = Math.min(w, h) * 0.0014;
    ctx.fillStyle = '#080604';
    ctx.fillRect(treeX - 3 * scale, treeBaseY - 46 * scale, 6 * scale, 48 * scale);
    ctx.beginPath();
    ctx.ellipse(treeX, treeBaseY - 48 * scale, 44 * scale, 11 * scale, 0, 0, Math.PI * 2);
    ctx.ellipse(treeX - 18 * scale, treeBaseY - 42 * scale, 24 * scale, 8 * scale, 0, 0, Math.PI * 2);
    ctx.ellipse(treeX + 20 * scale, treeBaseY - 43 * scale, 22 * scale, 8 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function renderBrandedIntroFrame(ctx, w, h, progress01) {
    ctx.save();
    const p = Math.min(1, Math.max(0, progress01));
    const isPortrait = h >= w;
    const unit = Math.min(w, h);

    const bg = ctx.createRadialGradient(w * 0.5, h * 0.38, unit * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
    bg.addColorStop(0, '#102142');
    bg.addColorStop(0.55, '#060c1a');
    bg.addColorStop(1, '#03060d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    drawCitySkylineSilhouette(ctx, w, h);
    drawGoldenWaveRibbons(ctx, w, h, p, 'intro');

    const pad = Math.round(unit * 0.022);
    ctx.strokeStyle = 'rgba(245, 207, 91, 0.56)';
    ctx.lineWidth = Math.max(1.5, Math.round(unit * 0.0028));
    ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

    const masterAlpha = p < 0.14
      ? easeOutCubic(p / 0.14)
      : p > 0.88
        ? Math.max(0, 1 - easeInOutQuad((p - 0.88) / 0.12))
        : 1;
    ctx.globalAlpha = masterAlpha;

    if (isPortrait) {
      const emblemEase = easeOutCubic(Math.min(1, p / 0.3));
      ctx.save();
      ctx.translate(w * 0.5, h * 0.25);
      ctx.scale(0.84 + 0.16 * emblemEase, 0.84 + 0.16 * emblemEase);
      drawGoldEmblemRing(ctx, 0, 0, unit * 0.125, Math.min(1, p / 0.36));
      ctx.restore();

      const goldGrad = ctx.createLinearGradient(w * 0.2, h * 0.38, w * 0.8, h * 0.44);
      goldGrad.addColorStop(0, '#ffe89e');
      goldGrad.addColorStop(0.5, '#f5cf5b');
      goldGrad.addColorStop(1, '#c69314');

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = goldGrad;
      ctx.font = `900 ${Math.round(unit * 0.108)}px 'Space Grotesk', Inter, Arial, sans-serif`;
      ctx.fillText(BRAND_NAME, w * 0.5, h * 0.42);

      ctx.fillStyle = '#f8e6a8';
      ctx.font = `700 ${Math.round(unit * 0.034)}px Inter, Arial, sans-serif`;
      ctx.fillText('THE DIGITAL HOME OF', w * 0.5, h * 0.49);
      ctx.fillText('AFRICAN STORYTELLING', w * 0.5, h * 0.525);

      const flareW = w * 0.58 * easeOutCubic(Math.min(1, Math.max(0, (p - 0.15) / 0.3)));
      const flareGrad = ctx.createLinearGradient(w * 0.5 - flareW * 0.5, h * 0.585, w * 0.5 + flareW * 0.5, h * 0.585);
      flareGrad.addColorStop(0, 'rgba(245, 207, 91, 0)');
      flareGrad.addColorStop(0.5, 'rgba(255, 240, 179, 0.95)');
      flareGrad.addColorStop(1, 'rgba(245, 207, 91, 0)');
      ctx.strokeStyle = flareGrad;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w * 0.5 - flareW * 0.5, h * 0.585);
      ctx.lineTo(w * 0.5 + flareW * 0.5, h * 0.585);
      ctx.stroke();

      const starGlow = ctx.createRadialGradient(w * 0.5, h * 0.585, 0, w * 0.5, h * 0.585, unit * 0.045);
      starGlow.addColorStop(0, 'rgba(255, 250, 224, 0.95)');
      starGlow.addColorStop(1, 'rgba(245, 207, 91, 0)');
      ctx.fillStyle = starGlow;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.585, unit * 0.045, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(unit * 0.033)}px Inter, Arial, sans-serif`;
      ctx.fillText('WATCH MORE', w * 0.5, h * 0.665);
      ctx.fillText('AFRICAN STORIES', w * 0.5, h * 0.70);

      const pillW = Math.round(unit * 0.54);
      const pillH = Math.round(unit * 0.09);
      const pillX = (w - pillW) * 0.5;
      const pillY = h * 0.755;

      const pillGrad = ctx.createLinearGradient(pillX, pillY, pillX, pillY + pillH);
      pillGrad.addColorStop(0, '#ffe89e');
      pillGrad.addColorStop(1, '#d4a017');
      ctx.fillStyle = pillGrad;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, pillH * 0.5);
      ctx.fill();

      ctx.fillStyle = '#060b16';
      ctx.font = `800 ${Math.round(unit * 0.043)}px 'Space Grotesk', Inter, Arial, sans-serif`;
      ctx.fillText(BRAND_DOMAIN, w * 0.5, pillY + pillH * 0.52);
    } else {
      const leftX = w * 0.29;
      drawGoldEmblemRing(ctx, leftX, h * 0.33, unit * 0.115, Math.min(1, p / 0.35));

      const goldGrad = ctx.createLinearGradient(leftX - w * 0.15, h * 0.48, leftX + w * 0.15, h * 0.58);
      goldGrad.addColorStop(0, '#ffe89e');
      goldGrad.addColorStop(0.5, '#f5cf5b');
      goldGrad.addColorStop(1, '#c69314');

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = goldGrad;
      ctx.font = `900 ${Math.round(unit * 0.095)}px 'Space Grotesk', Inter, Arial, sans-serif`;
      ctx.fillText(BRAND_NAME, leftX, h * 0.54);

      ctx.fillStyle = '#f8e6a8';
      ctx.font = `700 ${Math.round(unit * 0.029)}px Inter, Arial, sans-serif`;
      ctx.fillText('THE DIGITAL HOME OF', leftX, h * 0.645);
      ctx.fillText('AFRICAN STORYTELLING', leftX, h * 0.70);

      const divGrad = ctx.createLinearGradient(w * 0.54, h * 0.22, w * 0.54, h * 0.78);
      divGrad.addColorStop(0, 'rgba(245, 207, 91, 0)');
      divGrad.addColorStop(0.5, 'rgba(255, 232, 158, 0.9)');
      divGrad.addColorStop(1, 'rgba(245, 207, 91, 0)');
      ctx.strokeStyle = divGrad;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w * 0.54, h * 0.22);
      ctx.lineTo(w * 0.54, h * 0.78);
      ctx.stroke();

      const rightX = w * 0.74;
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(unit * 0.036)}px Inter, Arial, sans-serif`;
      ctx.fillText('WATCH MORE', rightX, h * 0.41);
      ctx.fillText('AFRICAN STORIES', rightX, h * 0.48);

      const pillW = Math.round(unit * 0.42);
      const pillH = Math.round(unit * 0.088);
      const pillX = rightX - pillW * 0.5;
      const pillY = h * 0.56;

      const pillGrad = ctx.createLinearGradient(pillX, pillY, pillX, pillY + pillH);
      pillGrad.addColorStop(0, '#ffe89e');
      pillGrad.addColorStop(1, '#d4a017');
      ctx.fillStyle = pillGrad;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, pillH * 0.5);
      ctx.fill();

      ctx.fillStyle = '#060b16';
      ctx.font = `800 ${Math.round(unit * 0.038)}px 'Space Grotesk', Inter, Arial, sans-serif`;
      ctx.fillText(BRAND_DOMAIN, rightX, pillY + pillH * 0.52);
    }

    ctx.restore();
  }

  function renderMainVideoOverlays(ctx, w, h, currentSec, episode) {
    ctx.save();
    const isPortrait = h >= w;
    const unit = Math.min(w, h);
    const margin = Math.max(14, Math.round(unit * 0.038));

    if (state.keepWatermark) {
      const wmFontSize = Math.max(12, Math.round(unit * 0.028));
      const pillH = Math.round(wmFontSize * 1.95);
      const pillW = Math.round(wmFontSize * 8.6);
      // On portrait (9:16), bring watermark down (~11.5% from top) & inset from right
      // so it sits cleanly below YouTube Shorts / TikTok top-right Search & Menu icons
      const rightInset = isPortrait ? Math.max(margin, Math.round(w * 0.055)) : margin;
      const topInset = isPortrait ? Math.round(h * 0.115) : margin;
      const pillX = w - rightInset - pillW;
      const pillY = topInset;

      ctx.globalAlpha = 0.97;
      ctx.fillStyle = 'rgba(14, 26, 52, 0.88)';
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 10);
      ctx.fill();

      ctx.strokeStyle = '#ffe074';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawGoldEmblemRing(ctx, pillX + pillH * 0.5, pillY + pillH * 0.5, pillH * 0.34, 1);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.font = `800 ${wmFontSize}px 'Space Grotesk', Inter, Arial, sans-serif`;
      ctx.fillText(BRAND_NAME, pillX + pillH * 0.95, pillY + pillH * 0.52);
    }

    if (episode && currentSec <= EPISODE_BADGE_SEC) {
      const enterT = Math.min(1, currentSec / 0.55);
      const exitT = currentSec > EPISODE_BADGE_SEC - 0.75
        ? Math.max(0, (EPISODE_BADGE_SEC - currentSec) / 0.75)
        : 1;
      const anim = currentSec < 0.55 ? easeOutCubic(enterT) : easeInOutQuad(exitT);

      ctx.globalAlpha = anim;

      const seriesTitle = ((episode.series && episode.series.title) || episode.title || 'AFRISTORY ORIGINAL').toUpperCase();
      const epNumberText = `EPISODE ${String(episode.episodeNumber || 1).padStart(2, '0')}`;

      if (isPortrait) {
        const bannerW = Math.round(w * 0.85);
        const bannerH = Math.round(unit * 0.15);
        const bannerX = (w - bannerW) * 0.5;
        const bannerY = h - Math.round(h * 0.08) - bannerH;
        const slant = Math.round(bannerH * 0.28);

        const wingGrad = ctx.createLinearGradient(bannerX, bannerY, bannerX + bannerW, bannerY + bannerH);
        wingGrad.addColorStop(0, '#f5cf5b');
        wingGrad.addColorStop(0.5, '#ffe89e');
        wingGrad.addColorStop(1, '#c69314');

        ctx.fillStyle = wingGrad;
        ctx.beginPath();
        ctx.moveTo(bannerX - slant * 0.6, bannerY + bannerH * 0.22);
        ctx.lineTo(bannerX + bannerW + slant * 0.6, bannerY + bannerH * 0.22);
        ctx.lineTo(bannerX + bannerW - slant * 0.2, bannerY + bannerH * 0.92);
        ctx.lineTo(bannerX + slant * 0.2, bannerY + bannerH * 0.92);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = 'rgba(7, 12, 23, 0.96)';
        ctx.beginPath();
        ctx.moveTo(bannerX + slant * 0.4, bannerY);
        ctx.lineTo(bannerX + bannerW - slant * 0.4, bannerY);
        ctx.lineTo(bannerX + bannerW, bannerY + bannerH * 0.66);
        ctx.lineTo(bannerX, bannerY + bannerH * 0.66);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#f5cf5b';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        const titleFontSize = Math.max(13, Math.round(unit * 0.041));
        ctx.font = `900 ${titleFontSize}px 'Space Grotesk', Inter, Arial, sans-serif`;
        const clippedTitle = seriesTitle.length > 28 ? `${seriesTitle.slice(0, 26)}…` : seriesTitle;
        ctx.fillText(clippedTitle, w * 0.5, bannerY + bannerH * 0.34);

        const subW = Math.round(bannerW * 0.72);
        const subH = Math.round(bannerH * 0.34);
        const subX = (w - subW) * 0.5;
        const subY = bannerY + bannerH * 0.66;

        ctx.fillStyle = wingGrad;
        ctx.beginPath();
        ctx.moveTo(subX, subY);
        ctx.lineTo(subX + subW, subY);
        ctx.lineTo(subX + subW - slant * 0.45, subY + subH);
        ctx.lineTo(subX + slant * 0.45, subY + subH);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#060b16';
        ctx.font = `900 ${Math.max(11, Math.round(unit * 0.033))}px 'Space Grotesk', Inter, Arial, sans-serif`;
        ctx.fillText(epNumberText, w * 0.5, subY + subH * 0.52);
      } else {
        const bannerW = Math.round(w * 0.45);
        const bannerH = Math.round(unit * 0.15);
        const bannerX = margin + (1 - anim) * -20;
        const bannerY = h - margin - bannerH;
        const slant = Math.round(bannerH * 0.26);

        const wingGrad = ctx.createLinearGradient(bannerX, bannerY, bannerX + bannerW, bannerY + bannerH);
        wingGrad.addColorStop(0, '#f5cf5b');
        wingGrad.addColorStop(0.5, '#ffe89e');
        wingGrad.addColorStop(1, '#c69314');

        ctx.fillStyle = wingGrad;
        ctx.beginPath();
        ctx.moveTo(bannerX, bannerY + bannerH * 0.2);
        ctx.lineTo(bannerX + bannerW + slant * 0.5, bannerY + bannerH * 0.2);
        ctx.lineTo(bannerX + bannerW, bannerY + bannerH * 0.92);
        ctx.lineTo(bannerX, bannerY + bannerH * 0.92);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = 'rgba(7, 12, 23, 0.96)';
        ctx.beginPath();
        ctx.moveTo(bannerX + slant * 0.35, bannerY);
        ctx.lineTo(bannerX + bannerW - slant * 0.35, bannerY);
        ctx.lineTo(bannerX + bannerW, bannerY + bannerH * 0.65);
        ctx.lineTo(bannerX, bannerY + bannerH * 0.65);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#f5cf5b';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        const titleFontSize = Math.max(12, Math.round(unit * 0.037));
        ctx.font = `900 ${titleFontSize}px 'Space Grotesk', Inter, Arial, sans-serif`;
        const clippedTitle = seriesTitle.length > 26 ? `${seriesTitle.slice(0, 24)}…` : seriesTitle;
        ctx.fillText(clippedTitle, bannerX + bannerW * 0.5, bannerY + bannerH * 0.34);

        const subW = Math.round(bannerW * 0.68);
        const subH = Math.round(bannerH * 0.35);
        const subX = bannerX + (bannerW - subW) * 0.5;
        const subY = bannerY + bannerH * 0.65;

        ctx.fillStyle = wingGrad;
        ctx.beginPath();
        ctx.moveTo(subX, subY);
        ctx.lineTo(subX + subW, subY);
        ctx.lineTo(subX + subW - slant * 0.4, subY + subH);
        ctx.lineTo(subX + slant * 0.4, subY + subH);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#060b16';
        ctx.font = `900 ${Math.max(10, Math.round(unit * 0.03))}px 'Space Grotesk', Inter, Arial, sans-serif`;
        ctx.fillText(epNumberText, bannerX + bannerW * 0.5, subY + subH * 0.52);
      }
    }

    ctx.restore();
  }

  function renderBrandedEndScreenFrame(ctx, w, h, progress01) {
    ctx.save();
    const p = Math.min(1, Math.max(0, progress01));
    const isPortrait = h >= w;
    const unit = Math.min(w, h);

    drawSavannahSunsetBackdrop(ctx, w, h);
    drawGoldenWaveRibbons(ctx, w, h, p, 'outro');

    const pad = Math.round(unit * 0.022);
    ctx.strokeStyle = 'rgba(245, 207, 91, 0.56)';
    ctx.lineWidth = Math.max(1.5, Math.round(unit * 0.0028));
    ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

    const masterAlpha = p < 0.14 ? easeOutCubic(p / 0.14) : 1;
    ctx.globalAlpha = masterAlpha;

    const emblemY = isPortrait ? h * 0.24 : h * 0.26;
    const emblemR = isPortrait ? unit * 0.125 : unit * 0.115;
    drawGoldEmblemRing(ctx, w * 0.5, emblemY, emblemR, Math.min(1, p / 0.3));

    const goldGrad = ctx.createLinearGradient(w * 0.25, h * 0.36, w * 0.75, h * 0.46);
    goldGrad.addColorStop(0, '#ffe89e');
    goldGrad.addColorStop(0.5, '#f5cf5b');
    goldGrad.addColorStop(1, '#c69314');

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = goldGrad;
    ctx.font = `900 ${Math.round(unit * (isPortrait ? 0.108 : 0.095))}px 'Space Grotesk', Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_NAME, w * 0.5, isPortrait ? h * 0.41 : h * 0.46);

    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(unit * (isPortrait ? 0.038 : 0.036))}px Inter, Arial, sans-serif`;
    if (isPortrait) {
      ctx.fillText('WATCH MORE', w * 0.5, h * 0.51);
      ctx.fillText('AFRICAN STORIES', w * 0.5, h * 0.55);
    } else {
      ctx.fillText(BRAND_CTA, w * 0.5, h * 0.57);
    }

    const pillW = Math.round(unit * (isPortrait ? 0.54 : 0.42));
    const pillH = Math.round(unit * (isPortrait ? 0.09 : 0.086));
    const pillX = (w - pillW) * 0.5;
    const pillY = isPortrait ? h * 0.62 : h * 0.65;

    if (isPortrait) {
      ctx.fillStyle = 'rgba(6, 11, 22, 0.88)';
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, pillH * 0.5);
      ctx.fill();
      ctx.strokeStyle = '#f5cf5b';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#f5cf5b';
      ctx.font = `800 ${Math.round(unit * 0.04)}px 'Space Grotesk', Inter, Arial, sans-serif`;
      ctx.fillText(BRAND_DOMAIN, w * 0.5, pillY + pillH * 0.52);
    } else {
      const pillGrad = ctx.createLinearGradient(pillX, pillY, pillX, pillY + pillH);
      pillGrad.addColorStop(0, '#ffe89e');
      pillGrad.addColorStop(1, '#d4a017');
      ctx.fillStyle = pillGrad;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, pillH * 0.5);
      ctx.fill();

      ctx.fillStyle = '#060b16';
      ctx.font = `800 ${Math.round(unit * 0.038)}px 'Space Grotesk', Inter, Arial, sans-serif`;
      ctx.fillText(BRAND_DOMAIN, w * 0.5, pillY + pillH * 0.52);
    }

    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     7. ACTUAL VIDEO PREVIEW LOADER (CUED FIRST FRAME ON SELECT + CLEAR PLAYBACK)
     ------------------------------------------------------------------------ */
  async function resolvePreviewStreamUrls(ep) {
    let hlsUrl =
      ep.hlsMasterUrl ||
      ep.hlsPreviewUrl ||
      ep.previewHlsUrl ||
      ep.hlsUrl ||
      (typeof ep.streamUrl === 'string' && /\.m3u8(\?|$)/i.test(ep.streamUrl) ? ep.streamUrl : '') ||
      '';

    let fallbackUrl =
      ep.previewUrl ||
      ep.mediaUrl ||
      ep.videoUrl ||
      ep.fileUrl ||
      ep.sourceUrl ||
      ep.streamUrl ||
      (ep.video && ep.video.url) ||
      '';

    if (!hlsUrl && !fallbackUrl) {
      const epId = ep.id || ep._id;
      if (epId) {
        try {
          const authRes = await apiRequest('/api/export/authorize', {
            method: 'POST',
            body: JSON.stringify({
              episodeId: epId,
              resolution: '720p',
              orientation: 'auto',
              previewOnly: true
            })
          });
          const sa = authRes?.streamAccess || {};
          const authorizedUrl = sa.previewUrl || sa.hlsUrl || sa.fallbackStreamUrl || sa.sourceUrl || '';
          if (authorizedUrl) {
            if (/\.m3u8(\?|$)/i.test(authorizedUrl)) {
              hlsUrl = authorizedUrl;
            } else {
              fallbackUrl = authorizedUrl;
            }
            ep.sourceUrl = sa.sourceUrl || authorizedUrl;
            ep.fallbackStreamUrl = sa.fallbackStreamUrl || authorizedUrl;
          }
        } catch (_) {}

        if (!hlsUrl && !fallbackUrl) {
          try {
            const streamRes = await apiRequest(`/api/episodes/${encodeURIComponent(epId)}/stream`);
            const candidate = streamRes?.hlsUrl || streamRes?.streamUrl || streamRes?.url || streamRes?.videoUrl || '';
            if (candidate) {
              if (/\.m3u8(\?|$)/i.test(candidate)) {
                hlsUrl = candidate;
              } else {
                fallbackUrl = candidate;
              }
            }
          } catch (_) {}
        }
      }
    }

    return { hlsUrl, fallbackUrl };
  }

  function loadVideoElementWithCorsFallback(videoEl, url) {
    const cleanUrl = String(url || '').split('#')[0];
    return new Promise((resolve, reject) => {
      let retriedWithoutCors = false;
      const timer = setTimeout(() => {
        videoEl.onloadedmetadata = null;
        videoEl.onerror = null;
        reject(new Error('Preview video metadata timed out.'));
      }, 15000);

      const attempt = (useAnonymousCors) => {
        if (useAnonymousCors) {
          videoEl.crossOrigin = 'anonymous';
        } else {
          videoEl.removeAttribute('crossorigin');
        }
        videoEl.src = cleanUrl;
        videoEl.load();

        videoEl.onloadedmetadata = () => {
          clearTimeout(timer);
          videoEl.onloadedmetadata = null;
          videoEl.onerror = null;
          resolve();
        };

        videoEl.onerror = () => {
          if (useAnonymousCors && !retriedWithoutCors) {
            retriedWithoutCors = true;
            attempt(false);
            return;
          }
          clearTimeout(timer);
          videoEl.onloadedmetadata = null;
          videoEl.onerror = null;
          reject(new Error('Preview video failed to load.'));
        };
      };

      attempt(true);
    });
  }

  async function ensurePreviewVideoInitialized({ autoPlay = false } = {}) {
    const ep = state.currentEpisode;
    const videoEl = document.getElementById('afExportPreviewVideo');
    const playBtn = document.getElementById('afExportPlayPreviewBtn');
    const releaseBtn = document.getElementById('afExportReleasePreviewBtn');
    const hint = document.getElementById('afExportPreviewHint');
    const emptyCue = document.getElementById('afStageEmptyCue');
    if (!ep || !videoEl) return false;

    const epKey = String(ep.id || ep._id || '');

    if (state.isPreviewLoaded && state.previewSourceUrl && videoEl.readyState >= 1) {
      if (autoPlay) {
        state.isPreviewPlaying = true;
        if (playBtn) playBtn.style.display = 'none';
        if (releaseBtn) releaseBtn.style.display = 'inline-flex';
        videoEl.muted = false;
        await videoEl.play().catch(() => {
          videoEl.muted = true;
          return videoEl.play().catch(() => {});
        });
        renderPreviewCanvas();
      }
      return true;
    }

    if (state.isLoadingPreview) return false;

    const maxHeight = getMaxAllowedPreviewHeight();
    state.isLoadingPreview = true;
    state.previewAbortController = new AbortController();

    if (emptyCue) {
      emptyCue.style.display = 'flex';
      emptyCue.textContent = 'Loading actual episode video frame...';
    }
    if (playBtn) {
      playBtn.disabled = true;
      playBtn.textContent = autoPlay ? 'Loading Video...' : '▶ PLAY';
    }

    try {
      const { hlsUrl, fallbackUrl } = await resolvePreviewStreamUrls(ep);
      if (String(state.currentEpisode?.id || state.currentEpisode?._id || '') !== epKey) {
        return false;
      }

      if (!hlsUrl && !fallbackUrl) {
        if (emptyCue) emptyCue.textContent = 'Video stream unavailable for this episode.';
        if (hint) hint.textContent = 'Preview stream unavailable for this episode.';
        return false;
      }

      videoEl.preload = 'metadata';
      videoEl.muted = true;

      if (hlsUrl && /\.m3u8(\?|$)/i.test(hlsUrl)) {
        const Hls = await loadHlsLibrary().catch(() => null);
        if (Hls && Hls.isSupported()) {
          const hls = new Hls({
            autoStartLoad: true,
            startLevel: -1,
            capLevelToPlayerSize: false,
            maxBufferLength: 10,
            maxMaxBufferLength: 18,
            enableWorker: true
          });

          state.previewHls = hls;

          await new Promise((resolve, reject) => {
            hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
              const levels = Array.isArray(data?.levels) ? data.levels : [];
              if (levels.length > 0) {
                let clearLevelIdx = levels.length - 1;
                for (let i = 0; i < levels.length; i++) {
                  const h = Number(levels[i].height) || 0;
                  if (h > 0 && h <= maxHeight) {
                    clearLevelIdx = i;
                  }
                }
                hls.autoLevelCapping = clearLevelIdx;
                hls.currentLevel = clearLevelIdx;
                hls.loadLevel = clearLevelIdx;
              }
              resolve();
            });

            hls.on(Hls.Events.ERROR, (_evt, data) => {
              if (data && data.fatal) {
                reject(new Error('HLS preview stream error.'));
              }
            });

            hls.loadSource(hlsUrl);
            hls.attachMedia(videoEl);
          });
          state.previewSourceUrl = hlsUrl;
        } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
          await loadVideoElementWithCorsFallback(videoEl, hlsUrl);
          state.previewSourceUrl = hlsUrl;
        } else if (fallbackUrl) {
          await loadVideoElementWithCorsFallback(videoEl, fallbackUrl);
          state.previewSourceUrl = fallbackUrl;
        }
      } else {
        await loadVideoElementWithCorsFallback(videoEl, fallbackUrl);
        state.previewSourceUrl = fallbackUrl;
      }

      state.isPreviewLoaded = true;
      syncPreviewStageLayout();

      if (autoPlay) {
        state.isPreviewPlaying = true;
        if (playBtn) {
          playBtn.disabled = false;
          playBtn.style.display = 'none';
        }
        if (releaseBtn) releaseBtn.style.display = 'inline-flex';
        videoEl.muted = false;
        await videoEl.play().catch(() => {
          videoEl.muted = true;
          return videoEl.play().catch(() => {});
        });
      } else {
        state.isPreviewPlaying = false;
        const cueTime = Math.min(0.25, Math.max(0.05, (Number(videoEl.duration) || 2) * 0.02));
        await seekVideoElement(videoEl, cueTime, 1500).catch(() => {});
        videoEl.pause();
        if (playBtn) {
          playBtn.disabled = false;
          playBtn.style.display = 'inline-flex';
          playBtn.textContent = '▶ PLAY';
        }
      }

      if (emptyCue) emptyCue.style.display = 'none';
      renderPreviewCanvas();
      return true;
    } catch (err) {
      if (emptyCue) {
        emptyCue.style.display = 'flex';
        emptyCue.textContent = 'Press PLAY to load actual episode video.';
      }
      if (playBtn) {
        playBtn.disabled = false;
        playBtn.style.display = 'inline-flex';
        playBtn.textContent = '▶ PLAY';
      }
      if (hint) {
        hint.textContent = err.message || 'Press PLAY to stream episode video.';
      }
      return false;
    } finally {
      state.isLoadingPreview = false;
    }
  }

  /* ------------------------------------------------------------------------
     8. EXPLICIT "ANALYZE" AI HOOK (EXACT VIDEO FILL + REAL VIDEO FRAMES)
     ------------------------------------------------------------------------ */
  function renderAiHookCandidates(topScenes) {
    const statusEl = document.getElementById('afExportAiStatus');
    const gridEl = document.getElementById('afExportAiCandidates');
    const videoEl = document.getElementById('afExportPreviewVideo');
    if (!Array.isArray(topScenes) || topScenes.length === 0) return;

    state.aiHighlights = topScenes;
    let bestOverallIdx = 0;
    topScenes.forEach((sc, idx) => {
      if ((sc.score || 0) > (topScenes[bestOverallIdx]?.score ?? -1)) {
        bestOverallIdx = idx;
      }
    });
    state.selectedHighlightIdx = bestOverallIdx;

    if (statusEl) {
      const best = topScenes[bestOverallIdx];
      statusEl.innerHTML = `<strong style="color:#f5cf5b;">AI Hook Detected at ${formatDuration(best.timeSec)}</strong> — Tap any scene below to inspect:`;
    }

    if (gridEl) {
      const hasVideoDims = videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0;
      const isPortrait = state.orientationMode === 'portrait' ||
        (state.orientationMode === 'auto' && hasVideoDims && videoEl.videoHeight > videoEl.videoWidth);

      gridEl.classList.toggle('is-portrait-cards', Boolean(isPortrait));

      const fallbackVideoUrl = (state.previewSourceUrl && !/\.m3u8(\?|$)/i.test(state.previewSourceUrl))
        ? state.previewSourceUrl
        : (state.currentEpisode?.previewUrl || state.currentEpisode?.videoUrl || state.currentEpisode?.sourceUrl || '');

      gridEl.innerHTML = topScenes.map((scene, idx) => {
        const frameImg = scene.imageUrl || scene.dataUrl || '';
        const mediaHtml = frameImg
          ? `<img src="${escapeHtml(frameImg)}" loading="lazy" alt="Scene ${formatDuration(scene.timeSec)}" />`
          : fallbackVideoUrl
            ? `<video src="${escapeHtml(fallbackVideoUrl)}#t=${Number(scene.timeSec || 1).toFixed(2)}" muted playsinline preload="metadata"></video>`
            : '';

        return `
          <button type="button" class="af-export-candidate-card ${idx === bestOverallIdx ? 'is-selected' : ''}" data-ai-scene-idx="${idx}" title="Jump to ${formatDuration(scene.timeSec)}">
            ${mediaHtml}
            <span class="af-export-candidate-time">${formatDuration(scene.timeSec)}</span>
          </button>
        `;
      }).join('');

      gridEl.querySelectorAll('[data-ai-scene-idx]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const idx = Number(btn.getAttribute('data-ai-scene-idx'));
          const chosen = state.aiHighlights[idx];
          if (!chosen) return;
          state.selectedHighlightIdx = idx;
          gridEl.querySelectorAll('.af-export-candidate-card').forEach((c) => c.classList.remove('is-selected'));
          btn.classList.add('is-selected');

          if (!state.isPreviewLoaded) {
            await ensurePreviewVideoInitialized({ autoPlay: false });
          }
          if (videoEl && videoEl.readyState >= 1) {
            await seekVideoElement(videoEl, chosen.timeSec, 1500).catch(() => {});
            renderPreviewCanvas();
          }
        });
      });
    }
  }

  async function runExplicitAiHookAnalysis() {
    const ep = state.currentEpisode;
    const statusEl = document.getElementById('afExportAiStatus');
    if (!ep) return;

    const epId = String(ep.id || ep._id || '');
    if (!epId) return;

    if (state.aiAnalysisJobs.has(epId)) {
      const existingJob = state.aiAnalysisJobs.get(epId);
      const result = typeof existingJob.then === 'function' ? await existingJob : existingJob;
      if (result && result.length > 0) {
        renderAiHookCandidates(result);
        return;
      }
    }

    const jobPromise = (async () => {
      if (statusEl) {
        statusEl.textContent = 'Analyzing episode scenes (checking server-side extracted frames first)...';
      }

      try {
        const serverRes = await apiRequest(`/api/export/episode/${encodeURIComponent(epId)}/ai-hook`, {
          method: 'POST',
          headers: { 'Idempotency-Key': `ai_hook_${epId}` },
          body: JSON.stringify({ episodeId: epId, maxFrames: 4 })
        });
        if (serverRes && Array.isArray(serverRes.highlights) && serverRes.highlights.length > 0) {
          return serverRes.highlights;
        }
      } catch (_) {}

      const videoEl = document.getElementById('afExportPreviewVideo');
      if (!state.isPreviewLoaded || !videoEl || videoEl.readyState < 1) {
        const ready = await ensurePreviewVideoInitialized({ autoPlay: false });
        if (!ready || !videoEl || videoEl.readyState < 1) {
          throw new Error('Could not load video stream for AI Hook analysis.');
        }
      }

      const duration = Number(videoEl.duration) || Number(ep.duration) || 12;
      const safeDuration = Math.max(4, duration);

      const srcW = videoEl.videoWidth || 720;
      const srcH = videoEl.videoHeight || 1280;
      const isPortraitVideo = srcH > srcW;
      const sampleW = isPortraitVideo ? 270 : 480;
      const sampleH = Math.max(150, Math.round((sampleW / srcW) * srcH));

      const sampleCanvas = document.createElement('canvas');
      sampleCanvas.width = sampleW;
      sampleCanvas.height = sampleH;
      const sCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

      const usableStart = Math.min(0.8, safeDuration * 0.08);
      const usableEnd = Math.max(usableStart + 1.0, safeDuration - 0.8);
      const span = usableEnd - usableStart;
      const zoneCount = 4;
      const wasPaused = videoEl.paused;
      videoEl.pause();

      const sampledScenes = [];
      let prevLuma = null;

      try {
        for (let z = 0; z < zoneCount; z++) {
          const t = Math.min(safeDuration - 0.25, usableStart + span * ((z + 0.5) / zoneCount));
          await seekVideoElement(videoEl, t, 1500).catch(() => {});

          let score = 70 + z * 6;
          let frameDataUrl = '';

          try {
            sCtx.drawImage(videoEl, 0, 0, sampleW, sampleH);
            const frame = sCtx.getImageData(0, 0, sampleW, sampleH).data;

            let lumaSum = 0;
            let lumaSqSum = 0;
            let motionSum = 0;
            const pixels = sampleW * sampleH;
            const curLuma = new Float32Array(pixels);

            for (let p = 0; p < frame.length; p += 4) {
              const idx = p >> 2;
              const luma = 0.299 * frame[p] + 0.587 * frame[p + 1] + 0.114 * frame[p + 2];
              curLuma[idx] = luma;
              lumaSum += luma;
              lumaSqSum += luma * luma;
              if (prevLuma) motionSum += Math.abs(luma - prevLuma[idx]);
            }
            prevLuma = curLuma;

            const mean = lumaSum / pixels;
            const contrast = Math.sqrt(Math.max(0, lumaSqSum / pixels - mean * mean));
            const motion = motionSum / pixels;
            score = Math.round(contrast * 1.15 + motion * 1.5);
            frameDataUrl = sampleCanvas.toDataURL('image/jpeg', 0.85);
          } catch (_) {}

          sampledScenes.push({
            timeSec: t,
            score,
            dataUrl: frameDataUrl
          });
        }
      } finally {
        sampleCanvas.width = 0;
        sampleCanvas.height = 0;
        if (!wasPaused) {
          videoEl.play().catch(() => {});
        }
      }

      return sampledScenes;
    })();

    state.aiAnalysisJobs.set(epId, jobPromise);

    try {
      const scenes = await jobPromise;
      state.aiAnalysisJobs.set(epId, scenes);
      renderAiHookCandidates(scenes);
    } catch (err) {
      state.aiAnalysisJobs.delete(epId);
      if (statusEl) {
        statusEl.textContent = err.message || 'AI Hook analysis failed. Click ANALYZE to retry.';
      }
    }
  }

  /* ------------------------------------------------------------------------
     9. AUTHORIZED SOURCE STREAM LOADER (WITH LIVE PROGRESS) & SEEK WATCHDOG
     ------------------------------------------------------------------------ */
  async function readResponseAsBlobWithProgress(res, signal, onDownloadProgress) {
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (!res.body || typeof res.body.getReader !== 'function') {
      return await res.blob();
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;

    while (true) {
      if (signal && signal.aborted) {
        try { await reader.cancel(); } catch (_) {}
        throw new DOMException('Cancelled', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (typeof onDownloadProgress === 'function' && contentLength > 0) {
          onDownloadProgress(Math.min(1, received / contentLength), received, contentLength);
        }
      }
    }

    return new Blob(chunks, { type: res.headers.get('content-type') || 'video/mp4' });
  }

  async function fetchAuthorizedSourceVideo(sourceUrl, fallbackStreamUrl, signal, onDownloadProgress) {
    const token = getAuthToken();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};

    try {
      const res = await fetch(sourceUrl, {
        headers: sourceUrl.startsWith('/') ? headers : {},
        credentials: sourceUrl.startsWith('/') ? 'include' : 'omit',
        mode: 'cors',
        signal
      });
      if (!res.ok) throw new Error(`Source fetch failed (${res.status})`);
      return await readResponseAsBlobWithProgress(res, signal, onDownloadProgress);
    } catch (err) {
      if (signal && signal.aborted) throw err;
      if (fallbackStreamUrl && fallbackStreamUrl !== sourceUrl) {
        const fallbackRes = await fetch(fallbackStreamUrl, {
          headers,
          credentials: 'include',
          signal
        });
        if (!fallbackRes.ok) {
          throw new Error('Source video unavailable from storage. Please retry.');
        }
        return await readResponseAsBlobWithProgress(fallbackRes, signal, onDownloadProgress);
      }
      throw new Error('Unable to access source video due to storage CORS or network error.');
    }
  }

  async function decodeSourceAudio(arrayBuffer) {
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx({ sampleRate: 48000 });
    try {
      return await ctx.decodeAudioData(arrayBuffer);
    } catch (_) {
      return null;
    } finally {
      if (ctx.state !== 'closed') {
        await ctx.close().catch(() => {});
      }
    }
  }

  function seekVideoElement(video, timeSec, timeoutMs = 1500) {
    return new Promise((resolve) => {
      const clamped = Math.min(Math.max(0, timeSec), Math.max(0, (video.duration || 0) - 0.01));
      if (Math.abs(video.currentTime - clamped) < 0.005) {
        resolve();
        return;
      }

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onError);
        resolve();
      };
      const onSeeked = () => done();
      const onError = () => done();
      const timer = setTimeout(() => done(), timeoutMs);

      video.addEventListener('seeked', onSeeked, { once: true });
      video.addEventListener('error', onError, { once: true });
      try {
        video.currentTime = clamped;
      } catch (_) {
        done();
      }
    });
  }

  /* ------------------------------------------------------------------------
     10. HARDWARE-SAFE SEQUENTIAL MP4 ENCODER (NO MID-STREAM FLUSH DEADLOCKS)
     ------------------------------------------------------------------------ */
  function waitForEncoderQueue(encoder, maxQueue = 6, signal = null) {
    if (!encoder || encoder.state !== 'configured' || encoder.encodeQueueSize <= maxQueue) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        encoder.removeEventListener('dequeue', onDequeue);
        if (err) reject(err);
        else resolve();
      };
      const onDequeue = () => {
        if (!encoder || encoder.state !== 'configured' || encoder.encodeQueueSize <= maxQueue) {
          finish();
        }
      };
      const timer = setTimeout(() => finish(), 1200);
      encoder.addEventListener('dequeue', onDequeue);
      if (signal) {
        if (signal.aborted) {
          finish(new DOMException('Cancelled', 'AbortError'));
          return;
        }
        signal.addEventListener('abort', () => finish(new DOMException('Cancelled', 'AbortError')), { once: true });
      }
    });
  }

  function waitForNextVideoStep(videoEl, targetEpSec, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException('Cancelled', 'AbortError'));
        return;
      }

      let settled = false;
      let vfcId = null;

      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(stallTimer);
        clearInterval(pollTimer);
        if (vfcId !== null && typeof videoEl.cancelVideoFrameCallback === 'function') {
          try { videoEl.cancelVideoFrameCallback(vfcId); } catch (_) {}
        }
        if (err) reject(err);
        else resolve();
      };

      const checkReady = () => {
        if (signal && signal.aborted) {
          finish(new DOMException('Cancelled', 'AbortError'));
          return true;
        }
        if (videoEl.ended || videoEl.currentTime >= targetEpSec - 0.008) {
          finish();
          return true;
        }
        return false;
      };

      if (checkReady()) return;

      if (typeof videoEl.requestVideoFrameCallback === 'function') {
        const onFrame = () => {
          if (!checkReady() && !settled) {
            vfcId = videoEl.requestVideoFrameCallback(onFrame);
          }
        };
        vfcId = videoEl.requestVideoFrameCallback(onFrame);
      }

      const pollTimer = setInterval(() => {
        checkReady();
      }, 16);

      const stallTimer = setTimeout(async () => {
        if (settled) return;
        await seekVideoElement(videoEl, targetEpSec, 900);
        finish();
      }, 1200);
    });
  }

  async function runBrandedMp4Export(episode, options, onProgress) {
    const signal = options.signal;
    const includeIntro = Boolean(options.includeIntro);
    const includeOutro = Boolean(options.includeOutro);
    const resolutionPreset = options.resolution || '720p';
    const orientationMode = options.orientationMode || 'auto';

    const wakeLock = await requestExportWakeLock();

    onProgress({ stage: 'prep', label: 'Preparing encoder...', percent: 2 });

    const Mp4Muxer = await loadMp4Muxer();
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

    onProgress({ stage: 'loading', label: 'Loading episode video (5%)...', percent: 5 });

    const videoBlob = await fetchAuthorizedSourceVideo(
      options.sourceUrl,
      options.fallbackStreamUrl,
      signal,
      (ratio) => {
        const pct = Math.min(20, Math.max(5, Math.round(5 + ratio * 15)));
        onProgress({ stage: 'loading', label: `Loading episode video (${pct}%)...`, percent: pct });
      }
    );
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

    onProgress({ stage: 'branding', label: 'Initializing video & audio...', percent: 22 });
    await yieldToBrowser();

    const localVideoUrl = URL.createObjectURL(videoBlob);
    const videoEl = document.createElement('video');
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';
    videoEl.src = localVideoUrl;

    const canvas = document.createElement('canvas');
    let videoEncoder = null;
    let audioEncoder = null;

    try {
      await new Promise((resolve, reject) => {
        const metaTimer = setTimeout(() => reject(new Error('Video metadata timed out.')), 15000);
        videoEl.onloadedmetadata = () => {
          clearTimeout(metaTimer);
          resolve();
        };
        videoEl.onerror = () => {
          clearTimeout(metaTimer);
          reject(new Error('Unsupported video format or corrupted source file.'));
        };
      });

      const srcDuration = Number(videoEl.duration);
      if (!Number.isFinite(srcDuration) || srcDuration <= 0) {
        throw new Error('Invalid source video duration.');
      }

      const dims = computeTargetDimensions(
        videoEl.videoWidth,
        videoEl.videoHeight,
        resolutionPreset,
        orientationMode
      );
      const support = await detectEncoderSupport(dims.width, dims.height);
      if (!support.supported) {
        throw new Error(support.reason);
      }

      let audioBuffer = null;
      if (support.audioSupported) {
        const rawBuf = await videoBlob.arrayBuffer();
        audioBuffer = await decodeSourceAudio(rawBuf);
      }

      const introSec = includeIntro ? INTRO_DURATION_SEC : 0;
      const outroSec = includeOutro ? OUTRO_DURATION_SEC : 0;
      const totalExportSec = introSec + srcDuration + outroSec;

      const introFrames = Math.round(introSec * TARGET_FPS);
      const mainFrames = Math.max(1, Math.ceil(srcDuration * TARGET_FPS));
      const outroFrames = Math.round(outroSec * TARGET_FPS);
      const totalFrames = introFrames + mainFrames + outroFrames;

      canvas.width = dims.width;
      canvas.height = dims.height;
      const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

      const muxerOptions = {
        target: new Mp4Muxer.ArrayBufferTarget(),
        video: {
          codec: 'avc',
          width: dims.width,
          height: dims.height
        },
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset'
      };

      if (audioBuffer && support.audioSupported) {
        muxerOptions.audio = {
          codec: 'aac',
          numberOfChannels: 2,
          sampleRate: 48000
        };
      }

      const muxer = new Mp4Muxer.Muxer(muxerOptions);
      let encoderFatalError = null;

      videoEncoder = new VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (err) => {
          encoderFatalError = err;
        }
      });

      videoEncoder.configure({
        codec: support.videoCodec,
        width: dims.width,
        height: dims.height,
        bitrate: support.bitrate,
        framerate: TARGET_FPS
      });

      if (muxerOptions.audio && audioBuffer) {
        onProgress({ stage: 'branding', label: 'Encoding audio track (24%)...', percent: 24 });
        await yieldToBrowser();

        audioEncoder = new AudioEncoder({
          output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          error: (err) => {
            encoderFatalError = err;
          }
        });
        audioEncoder.configure({
          codec: 'mp4a.40.2',
          numberOfChannels: 2,
          sampleRate: 48000,
          bitrate: 128000
        });

        const sampleRate = 48000;
        const totalSamples = Math.ceil(totalExportSec * sampleRate);
        const introSamples = Math.round(introSec * sampleRate);
        const srcL = audioBuffer.getChannelData(0);
        const srcR = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : srcL;

        const chunkFrames = 2048;
        let audioChunksSubmitted = 0;
        for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
          if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
          if (encoderFatalError) throw encoderFatalError;

          const count = Math.min(chunkFrames, totalSamples - offset);
          const planar = new Float32Array(count * 2);

          for (let i = 0; i < count; i++) {
            const globalSample = offset + i;
            const srcIdx = globalSample - introSamples;
            if (srcIdx >= 0 && srcIdx < srcL.length) {
              planar[i] = srcL[srcIdx];
              planar[count + i] = srcR[srcIdx];
            }
          }

          const audioData = new AudioData({
            format: 'f32-planar',
            sampleRate,
            numberOfFrames: count,
            numberOfChannels: 2,
            timestamp: Math.round((offset / sampleRate) * 1_000_000),
            data: planar
          });

          audioEncoder.encode(audioData);
          audioData.close();
          audioChunksSubmitted++;

          if (audioEncoder.encodeQueueSize > 16) {
            await waitForEncoderQueue(audioEncoder, 8, signal);
          }
          if (audioChunksSubmitted % 80 === 0) {
            await yieldToBrowser();
          }
        }
        await audioEncoder.flush();
        audioEncoder.close();
        audioEncoder = null;
        audioBuffer = null;
      }

      const frameDurationUs = Math.round(1_000_000 / TARGET_FPS);
      let globalFrameIdx = 0;
      let lastReportedPct = 25;

      const reportFrameProgress = () => {
        const ratio = globalFrameIdx / Math.max(1, totalFrames);
        const pct = Math.min(98, Math.max(25, Math.round(25 + ratio * 73)));
        if (pct !== lastReportedPct) {
          lastReportedPct = pct;
          onProgress({
            stage: 'encoding',
            label: `Encoding MP4 (${pct}%)`,
            percent: pct
          });
        }
      };

      onProgress({ stage: 'encoding', label: 'Encoding MP4 (25%)', percent: 25 });
      await yieldToBrowser();

      // 1. INTRO FRAMES
      for (let i = 0; i < introFrames; i++) {
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        if (encoderFatalError) throw encoderFatalError;

        renderBrandedIntroFrame(ctx, dims.width, dims.height, i / Math.max(1, introFrames));

        const videoFrame = new VideoFrame(canvas, {
          timestamp: globalFrameIdx * frameDurationUs,
          duration: frameDurationUs
        });
        videoEncoder.encode(videoFrame, { keyFrame: globalFrameIdx % (TARGET_FPS * 2) === 0 });
        videoFrame.close();

        globalFrameIdx++;
        if (videoEncoder.encodeQueueSize > 6) {
          await waitForEncoderQueue(videoEncoder, 3, signal);
        }
        if (i % 6 === 0) {
          reportFrameProgress();
          await yieldToBrowser();
        }
      }

      // 2. MAIN EPISODE FRAMES (continuous sequential playback + brightened picture)
      await seekVideoElement(videoEl, 0, 1500);
      videoEl.playbackRate = 1.5;
      let sequentialPlayActive = false;
      try {
        await videoEl.play();
        sequentialPlayActive = true;
      } catch (_) {
        sequentialPlayActive = false;
      }

      const supportsCanvasFilter = 'filter' in ctx;

      for (let m = 0; m < mainFrames; m++) {
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        if (encoderFatalError) throw encoderFatalError;

        const epSec = Math.min(srcDuration - 0.005, m / TARGET_FPS);

        if (sequentialPlayActive) {
          if (videoEl.currentTime - epSec > (5 / TARGET_FPS) && !videoEl.paused) {
            videoEl.pause();
          } else if (videoEl.paused && !videoEl.ended && videoEl.currentTime < epSec) {
            videoEl.play().catch(() => {});
          }

          if (!videoEl.ended && videoEl.currentTime < epSec - 0.008) {
            await waitForNextVideoStep(videoEl, epSec, signal);
          }
        } else {
          await seekVideoElement(videoEl, epSec, 1200);
        }

        if (videoEl.readyState >= 2) {
          if (supportsCanvasFilter) {
            ctx.filter = 'brightness(1.07) contrast(1.04) saturate(1.06)';
          }
          drawMediaCoverFilled(
            ctx,
            videoEl,
            videoEl.videoWidth,
            videoEl.videoHeight,
            dims.width,
            dims.height
          );
          if (supportsCanvasFilter) {
            ctx.filter = 'none';
          }
        }
        renderMainVideoOverlays(ctx, dims.width, dims.height, epSec, episode);

        const videoFrame = new VideoFrame(canvas, {
          timestamp: globalFrameIdx * frameDurationUs,
          duration: frameDurationUs
        });
        videoEncoder.encode(videoFrame, { keyFrame: globalFrameIdx % (TARGET_FPS * 2) === 0 });
        videoFrame.close();

        globalFrameIdx++;
        if (videoEncoder.encodeQueueSize > 6) {
          if (sequentialPlayActive && !videoEl.paused) videoEl.pause();
          await waitForEncoderQueue(videoEncoder, 3, signal);
          if (sequentialPlayActive && !videoEl.ended) videoEl.play().catch(() => {});
        }

        if (m % 4 === 0) {
          reportFrameProgress();
          await yieldToBrowser();
        }
      }

      videoEl.pause();

      // 3. OUTRO FRAMES
      for (let o = 0; o < outroFrames; o++) {
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        if (encoderFatalError) throw encoderFatalError;

        renderBrandedEndScreenFrame(ctx, dims.width, dims.height, o / Math.max(1, outroFrames));

        const videoFrame = new VideoFrame(canvas, {
          timestamp: globalFrameIdx * frameDurationUs,
          duration: frameDurationUs
        });
        videoEncoder.encode(videoFrame, { keyFrame: globalFrameIdx % (TARGET_FPS * 2) === 0 });
        videoFrame.close();

        globalFrameIdx++;
        if (videoEncoder.encodeQueueSize > 6) {
          await waitForEncoderQueue(videoEncoder, 3, signal);
        }
        if (o % 6 === 0) {
          reportFrameProgress();
          await yieldToBrowser();
        }
      }

      onProgress({ stage: 'finalizing', label: 'Finalizing MP4 (99%)...', percent: 99 });
      await yieldToBrowser();

      await Promise.race([
        videoEncoder.flush(),
        new Promise((resolve) => setTimeout(resolve, 12000))
      ]);

      videoEncoder.close();
      videoEncoder = null;
      muxer.finalize();

      const mp4Buffer = muxer.target.buffer;
      if (!mp4Buffer || mp4Buffer.byteLength < 1024) {
        throw new Error('Generated MP4 file failed container integrity check.');
      }

      const headerView = new Uint8Array(mp4Buffer, 4, 4);
      const boxType = String.fromCharCode(...headerView);
      if (boxType !== 'ftyp') {
        throw new Error('Output container verification failed: expected genuine MP4 header.');
      }

      return new Blob([mp4Buffer], { type: 'video/mp4' });
    } catch (err) {
      if (err instanceof RangeError || /memory|allocation/i.test(err.message || '')) {
        throw new Error('Insufficient device memory to finish encoding. Try closing background tabs or using 720p HD.');
      }
      throw err;
    } finally {
      if (wakeLock) {
        try { await wakeLock.release(); } catch (_) {}
      }
      if (videoEncoder && videoEncoder.state !== 'closed') {
        try { videoEncoder.close(); } catch (_) {}
      }
      if (audioEncoder && audioEncoder.state !== 'closed') {
        try { audioEncoder.close(); } catch (_) {}
      }
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
      canvas.width = 0;
      canvas.height = 0;
      URL.revokeObjectURL(localVideoUrl);
    }
  }

  /* ------------------------------------------------------------------------
     11. UI MARKUP BUILDER
     ------------------------------------------------------------------------ */
  function buildStudioMarkup({ isInline = false, showCatalogSelector = true, catalogMode = 'creator' } = {}) {
    const isAdmin = catalogMode === 'admin';
    const seriesLabel = isAdmin ? 'Select Published Series' : 'Select Your Series';
    const episodeLabel = isAdmin ? 'Select Published Episode' : 'Select Episode';
    const initialPoster = buildFallbackPosterDataUrl('AFRISTORY ORIGINAL', '01');

    return `
      <div class="${isInline ? 'af-export-studio-inline' : 'af-export-studio-shell'}" id="afExportStudioRoot">
        <!-- CINEMATIC HEADER BANNER -->
        <div class="af-export-header">
          <div class="af-export-brand-group">
            <div class="af-export-badge-icon">A</div>
            <div class="af-export-header-divider"></div>
            <div class="af-export-title-wrap">
              <div class="af-export-title-row">
                <h2>AFRISTORY</h2>
              </div>
              <p>THE DIGITAL HOME OF AFRICAN STORYTELLING</p>
            </div>
          </div>

          <div class="af-export-header-art" aria-hidden="true">
            <svg viewBox="0 0 190 102" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="afGoldArt" x1="0" y1="0" x2="190" y2="102" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#ffe89e"/>
                  <stop offset="50%" stop-color="#f5cf5b"/>
                  <stop offset="100%" stop-color="#b58918"/>
                </linearGradient>
              </defs>
              <rect x="36" y="45" width="68" height="46" rx="5" fill="#0d1526" stroke="url(#afGoldArt)" stroke-width="2.2"/>
              <line x1="36" y1="57" x2="104" y2="57" stroke="url(#afGoldArt)" stroke-width="1.6"/>
              <line x1="58" y1="57" x2="58" y2="91" stroke="url(#afGoldArt)" stroke-width="1.2" opacity="0.7"/>
              <line x1="82" y1="57" x2="82" y2="91" stroke="url(#afGoldArt)" stroke-width="1.2" opacity="0.7"/>
              <g transform="rotate(-18 36 45)">
                <rect x="36" y="31" width="68" height="13" rx="3" fill="#172033" stroke="url(#afGoldArt)" stroke-width="2"/>
                <path d="M46 31L52 44M62 31L68 44M78 31L84 44M94 31L100 44" stroke="url(#afGoldArt)" stroke-width="2.6"/>
              </g>
              <circle cx="128" cy="68" r="28" fill="#0b1324" stroke="url(#afGoldArt)" stroke-width="3.2"/>
              <circle cx="128" cy="68" r="6.5" fill="url(#afGoldArt)"/>
              <circle cx="128" cy="51" r="4.8" fill="#060b16" stroke="url(#afGoldArt)" stroke-width="1.5"/>
              <circle cx="128" cy="85" r="4.8" fill="#060b16" stroke="url(#afGoldArt)" stroke-width="1.5"/>
              <circle cx="111" cy="68" r="4.8" fill="#060b16" stroke="url(#afGoldArt)" stroke-width="1.5"/>
              <circle cx="145" cy="68" r="4.8" fill="#060b16" stroke="url(#afGoldArt)" stroke-width="1.5"/>
              <path d="M6 94Q98 81 186 98" stroke="url(#afGoldArt)" stroke-width="2.8" opacity="0.9"/>
            </svg>
          </div>

          <div class="af-export-header-actions">
            ${showCatalogSelector ? '<button type="button" class="af-export-sync-btn" id="afCatalogRefreshBtn" title="Sync Series">↻ Sync</button>' : ''}
            ${isInline ? '' : '<button type="button" class="af-export-close-btn" id="afExportCloseBtn" aria-label="Close Export Studio">&times;</button>'}
          </div>
        </div>

        ${showCatalogSelector ? `
        <div class="af-export-admin-selector" id="afExportCatalogSelector">
          <div class="af-export-field">
            <label for="afCatalogSeriesSelect">${seriesLabel}</label>
            <select id="afCatalogSeriesSelect" class="af-export-select">
              <option value="">Loading series...</option>
            </select>
          </div>
          <div class="af-export-field">
            <label for="afCatalogEpisodeSelect">${episodeLabel}</label>
            <select id="afCatalogEpisodeSelect" class="af-export-select" disabled>
              <option value="">Choose a series first</option>
            </select>
          </div>
        </div>
        ` : ''}

        <div class="af-export-grid">
          <!-- 1. SERIES DETAILS CARD -->
          <div class="af-export-ep-card">
            <div class="af-export-poster-wrap">
              <img id="afExportEpThumb" class="af-export-ep-thumb" decoding="async" width="160" height="220" src="${initialPoster}" alt="Series poster" />
              <span class="af-export-poster-brand">AFRISTORY</span>
              <span class="af-export-poster-ep-badge" id="afExportPosterBadge">EPISODE 01</span>
            </div>
            <div class="af-export-ep-meta">
              <span class="af-export-ep-series">SERIES DETAILS</span>
              <h3 class="af-export-ep-title" id="afExportSeriesTitle">Select an episode</h3>
              <div class="af-export-ep-divider"></div>
              <div class="af-export-ep-sub">
                <span class="af-export-meta-pill">
                  <span class="af-export-meta-icon">▶</span>
                  <span id="afExportEpNumber">Episode: 01</span>
                </span>
                <span class="af-export-meta-sep">|</span>
                <span class="af-export-meta-pill">
                  <span class="af-export-meta-icon">◫</span>
                  <span id="afExportDuration">Duration: 00:00</span>
                </span>
              </div>
              <p class="af-export-ep-synopsis" id="afExportEpSynopsis">
                Select a series and episode to preview your AFRISTORY branded video export.
              </p>
            </div>
          </div>

          <!-- 2. LIVE VIDEO PREVIEW -->
          <div class="af-export-panel">
            <div class="af-export-section-title">
              <span>Live Video Preview</span>
              <div class="af-export-preview-tabs">
                <button type="button" class="af-export-tab-btn is-active" data-preview-mode="branded">Episode Title</button>
                <button type="button" class="af-export-tab-btn" data-preview-mode="intro">Opening Animation</button>
                <button type="button" class="af-export-tab-btn" data-preview-mode="outro">Closing Screen</button>
                <button type="button" class="af-export-tab-btn" data-preview-mode="original">Original Video</button>
              </div>
            </div>

            <div class="af-export-stage is-portrait-stage" id="afExportStage">
              <video id="afExportPreviewVideo" muted loop playsinline preload="none"></video>
              <canvas id="afExportPreviewCanvas" width="960" height="540" style="display:none;"></canvas>

              <div class="af-live-brand-overlay" id="afExportLiveBrandOverlay">
                <div class="af-live-wm-pill" id="afLiveWmPill">
                  <span class="af-live-wm-emblem">A</span>
                  <span>AFRISTORY</span>
                </div>
                <div class="af-live-ep-banner" id="afLiveEpBanner">
                  <div class="af-live-ep-banner-top" id="afLiveBannerSeriesTitle">AFRISTORY ORIGINAL</div>
                  <div class="af-live-ep-banner-sub" id="afLiveBannerEpNum">EPISODE 01</div>
                </div>
              </div>

              <div class="af-stage-empty-cue" id="afStageEmptyCue">
                Select a series and episode to load video preview
              </div>

              <button
                type="button"
                id="afExportPlayPreviewBtn"
                style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);z-index:5;background:rgba(7,12,23,0.92);color:#f5cf5b;border:1.5px solid #f5cf5b;border-radius:999px;padding:10px 22px;font-weight:800;font-size:0.86rem;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,0.65);display:none;"
              >
                ▶ PLAY
              </button>
              <button
                type="button"
                id="afExportReleasePreviewBtn"
                title="Stop preview and release video stream"
                style="position:absolute;top:10px;left:10px;z-index:6;background:rgba(7,12,23,0.88);color:#f8fafc;border:1px solid rgba(245,207,91,0.55);border-radius:8px;padding:5px 10px;font-weight:700;font-size:0.74rem;cursor:pointer;display:none;"
              >
                ✕ Stop
              </button>
            </div>

            <div class="af-export-preview-caption">
              <span id="afExportPreviewHint">Actual video cued. Press PLAY to watch clearly with brand overlays.</span>
              <span id="afExportRoleBadge" style="color:#f5cf5b;font-weight:700;">CREATOR ACCESS</span>
            </div>

            <div class="af-export-ai-box">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                <div id="afExportAiStatus">AI Hook never scans automatically. Click ANALYZE to inspect key scenes.</div>
                <button
                  type="button"
                  id="afExportAnalyzeAiBtn"
                  style="background:rgba(245,207,91,0.16);color:#f5cf5b;border:1px solid rgba(245,207,91,0.55);border-radius:8px;padding:6px 12px;font-size:0.78rem;font-weight:800;letter-spacing:0.03em;cursor:pointer;"
                >
                  ANALYZE
                </button>
              </div>
              <div class="af-export-candidates" id="afExportAiCandidates"></div>
            </div>
          </div>

          <!-- 3. EXPORT OPTIONS CARD -->
          <div class="af-export-panel">
            <div class="af-export-options-header">
              <div class="af-export-options-title-group">
                <div class="af-export-options-gear" aria-hidden="true">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/>
                  </svg>
                </div>
                <div>
                  <h3>Export Options</h3>
                  <p>Changing settings uses 0 KB until you press EXPORT</p>
                </div>
              </div>

              <div class="af-export-recommended-pill">
                <span class="af-export-rec-check">✓</span>
                <span class="af-export-rec-text">
                  <strong>Branded Export</strong>
                  <small>(Recommended)</small>
                </span>
              </div>
            </div>

            <div class="af-export-toggle-list">
              <div class="af-export-toggle-row" id="afExportIntroRow">
                <div class="af-export-toggle-left">
                  <div class="af-export-opt-icon" aria-hidden="true">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4zm-8 11.5v-5l4.5 2.5-4.5 2.5z"/>
                    </svg>
                  </div>
                  <div class="af-export-toggle-info">
                    <strong>Add Opening Animation</strong>
                    <span>Show AFRISTORY brand intro (2.5s)</span>
                  </div>
                </div>
                <label class="af-export-switch" aria-label="Add Opening Animation">
                  <input type="checkbox" id="afExportIntroToggle" checked />
                  <span class="af-export-switch-slider"></span>
                </label>
              </div>

              <div class="af-export-toggle-row" id="afExportOutroRow">
                <div class="af-export-toggle-left">
                  <div class="af-export-opt-icon" aria-hidden="true">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/>
                    </svg>
                  </div>
                  <div class="af-export-toggle-info">
                    <strong>Add Closing Screen</strong>
                    <span>Encourage viewers to watch more (5.5s)</span>
                  </div>
                </div>
                <label class="af-export-switch" aria-label="Add Closing Screen">
                  <input type="checkbox" id="afExportOutroToggle" checked />
                  <span class="af-export-switch-slider"></span>
                </label>
              </div>

              <div class="af-export-toggle-row" id="afExportWatermarkRow">
                <div class="af-export-toggle-left">
                  <div class="af-export-opt-icon" aria-hidden="true">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z"/>
                    </svg>
                  </div>
                  <div class="af-export-toggle-info">
                    <strong>Keep Watermark</strong>
                    <span>AFRISTORY logo on video</span>
                  </div>
                </div>
                <label class="af-export-switch" aria-label="Keep Watermark">
                  <input type="checkbox" id="afExportWatermarkToggle" checked />
                  <span class="af-export-switch-slider"></span>
                </label>
              </div>
            </div>

            <div class="af-export-specs-grid">
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">Export Resolution</span>
                <select id="afExportResolutionSelect" class="af-export-select" style="height:34px;padding:4px 8px;margin-top:4px;font-size:0.8rem;">
                  <option value="720p" selected>720p HD (Fast)</option>
                  <option value="1080p">1080p Full HD</option>
                </select>
              </div>
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">Aspect Ratio</span>
                <select id="afExportOrientationSelect" class="af-export-select" style="height:34px;padding:4px 8px;margin-top:4px;font-size:0.8rem;">
                  <option value="auto" selected>Auto (9:16 / 16:9)</option>
                  <option value="portrait">9:16 Portrait</option>
                  <option value="landscape">16:9 Landscape</option>
                </select>
              </div>
            </div>
          </div>

          <!-- 4. EXPORT READY BAR -->
          <div class="af-export-ready-card">
            <div class="af-export-ready-left">
              <span class="af-export-ready-check">✓</span>
              <div class="af-export-ready-copy">
                <strong>Export Ready</strong>
                <span id="afExportReadySpecText">Full-resolution MP4 builds when you click EXPORT.</span>
              </div>
            </div>
            <div class="af-export-ready-divider"></div>
            <div class="af-export-ready-eta">
              <span class="af-export-ready-clock" aria-hidden="true">🕒</span>
              <div>
                <small>Estimated Time</small>
                <strong id="afExportEstimatedTime">~ 15–45 secs</strong>
              </div>
            </div>
          </div>

          <!-- PROCESSING STATUS & CANCELLATION -->
          <div class="af-export-progress-box" id="afExportProgressBox">
            <div class="af-export-status-line">
              <span id="afExportStatusLabel">Export preparation</span>
              <div style="display:flex;align-items:center;gap:10px;">
                <span id="afExportStatusPct"></span>
                <button type="button" class="af-export-retry-btn" id="afExportCancelBtn">Cancel Export</button>
              </div>
            </div>
            <div class="af-export-bar-track">
              <div class="af-export-bar-fill is-indeterminate" id="afExportBarFill"></div>
            </div>
            <div class="af-export-steps-list">
              <div class="af-export-step-item" data-step="prep">• Export preparation</div>
              <div class="af-export-step-item" data-step="loading">• Video loading</div>
              <div class="af-export-step-item" data-step="branding">• Branding application</div>
              <div class="af-export-step-item" data-step="encoding">• Encoding MP4</div>
              <div class="af-export-step-item" data-step="finalizing">• Finalizing MP4</div>
            </div>
          </div>

          <!-- ALERTS -->
          <div class="af-export-alert" id="afExportAlertBox">
            <span id="afExportAlertText"></span>
            <button type="button" class="af-export-retry-btn" id="afExportRetryBtn" style="display:none;">Retry Export</button>
          </div>

          <!-- EXPLICIT FINAL DOWNLOAD & SHARE ACTION (BRIGHT PANEL) -->
          <div class="af-export-delivery-box" id="afExportDeliveryBox">
            <strong>Genuine Branded MP4 Ready</strong>
            <div class="af-export-delivery-actions">
              <button type="button" class="af-export-action-btn is-save" id="afExportSaveBtn">
                Save Video to Device
              </button>
              <button type="button" class="af-export-action-btn is-share" id="afExportShareBtn">
                Share Video
              </button>
            </div>
            <p class="af-export-share-note" id="afExportShareNote">
              Upload directly to TikTok, YouTube Shorts, Instagram Reels, or Facebook Reels.
            </p>
          </div>

          <!-- 5. EXPLICIT EXPORT & CLOSE CTA BUTTONS -->
          <button type="button" class="af-export-primary-btn" id="afExportStartBtn" disabled>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M13.13 22.19L11.5 18.36C13.07 17.78 14.54 17 15.9 16.09L13.13 22.19M5.64 12.5L1.81 10.87L7.91 8.1C7 9.46 6.22 10.93 5.64 12.5M21.61 2.39C21.61 2.39 16.66 .269 11 5.93C8.81 8.12 7.5 10.53 6.65 12.64C6.37 13.39 6.56 14.21 7.11 14.77L9.24 16.89C9.79 17.45 10.61 17.63 11.36 17.35C13.5 16.53 15.88 15.19 18.07 13C23.73 7.34 21.61 2.39 21.61 2.39M14.54 9.46C13.76 8.68 13.76 7.41 14.54 6.63S16.59 5.85 17.37 6.63C18.14 7.41 18.15 8.68 17.37 9.46C16.59 10.24 15.32 10.24 14.54 9.46M8.88 16.53L7.47 15.12L8.88 16.53M6.24 22L9.88 18.36C9.54 18.27 9.21 18.12 8.91 17.91L4.83 22H6.24M2 22H3.41L8.18 17.24L6.76 15.83L2 20.59V22M2 19.17L6.09 15.09C5.88 14.79 5.73 14.47 5.64 14.12L2 17.76V19.17Z"/>
            </svg>
            <span>EXPORT</span>
          </button>

          ${isInline ? '' : `
          <button type="button" class="af-export-secondary-close-btn" id="afExportBottomCloseBtn">
            <span>←</span>
            <span>Close</span>
          </button>
          `}
        </div>

        <!-- EXPORT ACTIVITY HISTORY -->
        <div class="af-export-history-wrap">
          <div class="af-export-history-card">
            <div class="af-export-section-title">
              <span>Export Activity History</span>
              <button type="button" class="af-export-tab-btn" id="afExportRefreshHistoryBtn">Refresh</button>
            </div>
            <table class="af-export-table">
              <thead>
                <tr>
                  <th>Episode</th>
                  <th>User</th>
                  <th>Date</th>
                  <th>Status</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody id="afExportHistoryBody">
                <tr><td colspan="5" style="color:#94a3b8;">Loading export activity...</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function stopPreviewLoop() {
    if (state.previewRafId) {
      cancelAnimationFrame(state.previewRafId);
      state.previewRafId = null;
    }
  }

  function syncPreviewStageLayout() {
    const stage = document.getElementById('afExportStage');
    const canvas = document.getElementById('afExportPreviewCanvas');
    const video = document.getElementById('afExportPreviewVideo');
    if (!stage || !canvas) return;

    const mode = state.orientationMode;
    const hasVideoDims = video && video.videoWidth > 0 && video.videoHeight > 0;
    const isPortraitSource = hasVideoDims && video.videoHeight > video.videoWidth;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    let ratioW = 9;
    let ratioH = 16;
    let isPortraitStage = true;

    if (mode === 'portrait') {
      ratioW = 9;
      ratioH = 16;
      isPortraitStage = true;
      canvas.width = Math.round(405 * dpr);
      canvas.height = Math.round(720 * dpr);
    } else if (mode === 'landscape') {
      ratioW = 16;
      ratioH = 9;
      isPortraitStage = false;
      canvas.width = Math.round(640 * dpr);
      canvas.height = Math.round(360 * dpr);
    } else if (hasVideoDims) {
      ratioW = video.videoWidth;
      ratioH = video.videoHeight;
      isPortraitStage = isPortraitSource;
      if (isPortraitSource) {
        canvas.width = Math.round(405 * dpr);
        canvas.height = Math.round((405 / ratioW) * ratioH * dpr);
      } else {
        canvas.width = Math.round(640 * dpr);
        canvas.height = Math.round((640 / ratioW) * ratioH * dpr);
      }
    } else {
      canvas.width = Math.round(405 * dpr);
      canvas.height = Math.round(720 * dpr);
    }

    stage.style.setProperty('--af-stage-ratio', `${ratioW} / ${ratioH}`);
    stage.classList.toggle('is-portrait-stage', isPortraitStage);
  }

  function renderPreviewCanvas() {
    stopPreviewLoop();
    const canvas = document.getElementById('afExportPreviewCanvas');
    const video = document.getElementById('afExportPreviewVideo');
    const brandOverlay = document.getElementById('afExportLiveBrandOverlay');
    const wmPill = document.getElementById('afLiveWmPill');
    const epBanner = document.getElementById('afLiveEpBanner');
    const bannerTitle = document.getElementById('afLiveBannerSeriesTitle');
    const bannerEp = document.getElementById('afLiveBannerEpNum');
    const hint = document.getElementById('afExportPreviewHint');
    const playBtn = document.getElementById('afExportPlayPreviewBtn');
    const releaseBtn = document.getElementById('afExportReleasePreviewBtn');
    if (!canvas || !video) return;

    syncPreviewStageLayout();

    const ep = state.currentEpisode;
    const mode = state.previewMode;
    const isVideoMode = mode === 'branded' || mode === 'original';

    if (ep && bannerTitle && bannerEp) {
      const seriesTitle = ((ep.series && ep.series.title) || ep.title || 'AFRISTORY ORIGINAL').toUpperCase();
      bannerTitle.textContent = seriesTitle;
      bannerEp.textContent = `EPISODE ${String(ep.episodeNumber || 1).padStart(2, '0')}`;
    }

    if (playBtn) {
      const showPlay = Boolean(ep) && isVideoMode && !state.isPreviewPlaying;
      playBtn.style.display = showPlay ? 'inline-flex' : 'none';
      if (showPlay && !state.isLoadingPreview) {
        playBtn.textContent = '▶ PLAY';
      }
    }

    if (releaseBtn) {
      releaseBtn.style.display = isVideoMode && state.isPreviewPlaying ? 'inline-flex' : 'none';
    }

    if (isVideoMode) {
      canvas.style.display = 'none';
      video.style.display = 'block';
      video.controls = Boolean(state.isPreviewPlaying);

      if (brandOverlay) {
        brandOverlay.style.display = mode === 'branded' ? 'flex' : 'none';
      }
      if (wmPill) {
        wmPill.style.display = state.keepWatermark ? 'inline-flex' : 'none';
      }
      if (epBanner) {
        epBanner.style.display = ep ? 'block' : 'none';
      }

      if (hint) {
        if (!ep) {
          hint.textContent = 'Select a series and episode to preview your AFRISTORY video.';
        } else if (state.isPreviewPlaying) {
          hint.textContent = mode === 'branded'
            ? 'Playing clear video preview with safe-zone AFRISTORY watermark & title.'
            : 'Playing clear unbranded original episode video.';
        } else {
          hint.textContent = mode === 'branded'
            ? 'Actual video ready with safe-zone watermark & title. Tap PLAY to watch.'
            : 'Actual original video ready. Tap PLAY to watch.';
        }
      }
      return;
    }

    if (!video.paused) {
      video.pause();
    }
    state.isPreviewPlaying = false;
    video.style.display = 'none';
    if (brandOverlay) brandOverlay.style.display = 'none';
    canvas.style.display = 'block';

    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;

    if (mode === 'intro') {
      state.previewAnimStart = performance.now();
      const tickIntro = (now) => {
        if (!state.isOpen || state.previewMode !== 'intro') return;
        const elapsed = ((now - state.previewAnimStart) / 1000) % INTRO_DURATION_SEC;
        renderBrandedIntroFrame(ctx, w, h, elapsed / INTRO_DURATION_SEC);
        state.previewRafId = requestAnimationFrame(tickIntro);
      };
      state.previewRafId = requestAnimationFrame(tickIntro);
      if (hint) hint.textContent = '2.5s AFRISTORY opening animation.';
      return;
    }

    if (mode === 'outro') {
      state.previewAnimStart = performance.now();
      const tickOutro = (now) => {
        if (!state.isOpen || state.previewMode !== 'outro') return;
        const elapsed = ((now - state.previewAnimStart) / 1000) % OUTRO_DURATION_SEC;
        renderBrandedEndScreenFrame(ctx, w, h, elapsed / OUTRO_DURATION_SEC);
        state.previewRafId = requestAnimationFrame(tickOutro);
      };
      state.previewRafId = requestAnimationFrame(tickOutro);
      if (hint) hint.textContent = '5.5s AFRISTORY closing screen.';
    }
  }

  function populateEpisodeUI(episode, permissions) {
    releasePreviewMedia();

    state.aiHighlights = [];
    state.selectedHighlightIdx = -1;
    state.currentEpisode = episode;
    state.permissions = Object.assign({ role: 'creator', canToggleIntro: true }, permissions || {});

    const seriesTitleEl = document.getElementById('afExportSeriesTitle');
    const epNumEl = document.getElementById('afExportEpNumber');
    const posterBadgeEl = document.getElementById('afExportPosterBadge');
    const durationEl = document.getElementById('afExportDuration');
    const etaEl = document.getElementById('afExportEstimatedTime');
    const synopsisEl = document.getElementById('afExportEpSynopsis');
    const thumbEl = document.getElementById('afExportEpThumb');
    const roleBadge = document.getElementById('afExportRoleBadge');
    const startBtn = document.getElementById('afExportStartBtn');
    const aiStatusEl = document.getElementById('afExportAiStatus');
    const aiGridEl = document.getElementById('afExportAiCandidates');

    const seriesTitle = (episode.series && episode.series.title) || episode.title || 'AFRISTORY Original';
    const epNumPadded = String(episode.episodeNumber || 1).padStart(2, '0');
    const fallbackPoster = buildFallbackPosterDataUrl(seriesTitle, epNumPadded);

    if (seriesTitleEl) seriesTitleEl.textContent = seriesTitle;
    if (epNumEl) epNumEl.textContent = `Episode: ${epNumPadded}`;
    if (posterBadgeEl) posterBadgeEl.textContent = `EPISODE ${epNumPadded}`;
    if (durationEl) durationEl.textContent = `Duration: ${formatDuration(episode.duration)}`;
    if (etaEl) etaEl.textContent = estimateExportTimeLabel(episode.duration);
    if (synopsisEl) {
      synopsisEl.textContent = episode.description || episode.synopsis || episode.series?.description ||
        'Select a series and episode to preview your AFRISTORY branded video export.';
    }
    if (roleBadge) roleBadge.textContent = `${String(state.permissions.role || 'creator').toUpperCase()} ACCESS`;

    if (aiStatusEl) {
      aiStatusEl.textContent = 'AI Hook never scans automatically. Click ANALYZE to inspect key scenes.';
    }
    if (aiGridEl) {
      aiGridEl.innerHTML = '';
    }

    if (thumbEl) {
      thumbEl.onerror = () => {
        if (thumbEl.src !== fallbackPoster) {
          thumbEl.src = fallbackPoster;
        }
      };
      const resolvedThumb = resolveSeriesCardPosterUrl(episode);
      thumbEl.src = resolvedThumb || fallbackPoster;
    }

    if (startBtn) startBtn.disabled = false;
    resetExportFeedback();
    renderPreviewCanvas();

    ensurePreviewVideoInitialized({ autoPlay: false });
  }

  function resetExportFeedback() {
    cleanupOutputBlob();
    const progressBox = document.getElementById('afExportProgressBox');
    const alertBox = document.getElementById('afExportAlertBox');
    const deliveryBox = document.getElementById('afExportDeliveryBox');
    if (progressBox) progressBox.classList.remove('is-visible');
    if (alertBox) alertBox.classList.remove('is-visible');
    if (deliveryBox) deliveryBox.classList.remove('is-visible');
  }

  function cleanupOutputBlob() {
    if (state.outputUrl) {
      URL.revokeObjectURL(state.outputUrl);
      state.outputUrl = null;
    }
    state.outputBlob = null;
    state.outputFilename = '';
  }

  function showAlert(type, message, allowRetry) {
    const box = document.getElementById('afExportAlertBox');
    const text = document.getElementById('afExportAlertText');
    const retryBtn = document.getElementById('afExportRetryBtn');
    if (!box || !text) return;
    box.className = `af-export-alert is-visible ${type === 'success' ? 'is-success' : 'is-error'}`;
    text.textContent = message;
    if (retryBtn) retryBtn.style.display = allowRetry ? 'inline-block' : 'none';
  }

  function updateProgressUI({ stage, label, percent }) {
    const box = document.getElementById('afExportProgressBox');
    const labelEl = document.getElementById('afExportStatusLabel');
    const pctEl = document.getElementById('afExportStatusPct');
    const fillEl = document.getElementById('afExportBarFill');
    if (!box) return;

    box.classList.add('is-visible');
    if (labelEl) labelEl.textContent = label;

    if (typeof percent === 'number') {
      if (pctEl) pctEl.textContent = `${percent}%`;
      if (fillEl) {
        fillEl.classList.remove('is-indeterminate');
        fillEl.style.width = `${percent}%`;
      }
    } else {
      if (pctEl) pctEl.textContent = '';
      if (fillEl) {
        fillEl.style.width = '40%';
        fillEl.classList.add('is-indeterminate');
      }
    }

    const order = ['prep', 'loading', 'branding', 'encoding', 'finalizing'];
    const activeIdx = order.indexOf(stage);
    document.querySelectorAll('.af-export-step-item').forEach((el) => {
      const idx = order.indexOf(el.getAttribute('data-step'));
      el.classList.toggle('is-active', idx === activeIdx);
      el.classList.toggle('is-done', idx >= 0 && idx < activeIdx);
    });
  }

  /* ------------------------------------------------------------------------
     12. EXPLICIT EXPORT EXECUTION (IDEMPOTENT + DUPLICATE-JOB PREVENTION)
     ------------------------------------------------------------------------ */
  async function handleStartExport() {
    if (state.isProcessing || !state.currentEpisode) return;

    const ep = state.currentEpisode;
    const epId = ep.id || ep._id;
    const resSelect = document.getElementById('afExportResolutionSelect');
    const orientSelect = document.getElementById('afExportOrientationSelect');
    const introToggle = document.getElementById('afExportIntroToggle');
    const outroToggle = document.getElementById('afExportOutroToggle');
    const watermarkToggle = document.getElementById('afExportWatermarkToggle');
    const startBtn = document.getElementById('afExportStartBtn');

    state.resolution = resSelect ? resSelect.value : '720p';
    state.orientationMode = orientSelect ? orientSelect.value : 'auto';
    state.includeIntro = introToggle ? Boolean(introToggle.checked) : true;
    state.includeOutro = outroToggle ? Boolean(outroToggle.checked) : true;
    state.keepWatermark = watermarkToggle ? Boolean(watermarkToggle.checked) : true;

    const exportJobId = generateUniqueId('job');
    const idempotencyKey = buildExportIdempotencyKey(epId, state);

    if (state.activeExportJobs.has(idempotencyKey)) {
      return;
    }

    releasePreviewMedia();

    state.isProcessing = true;
    state.abortController = new AbortController();
    state.currentJobStatus = {
      jobId: exportJobId,
      idempotencyKey,
      episodeId: epId,
      status: 'preparing',
      startedAt: Date.now()
    };
    state.activeExportJobs.set(idempotencyKey, state.currentJobStatus);

    resetExportFeedback();
    if (startBtn) startBtn.disabled = true;
    updateProgressUI({ stage: 'prep', label: 'Export preparation', percent: 1 });

    let sessionId = null;
    const startedAt = Date.now();

    try {
      const authRes = await apiRequest('/api/export/authorize', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKey,
          'X-Export-Job-Id': exportJobId
        },
        body: JSON.stringify({
          exportJobId,
          idempotencyKey,
          episodeId: epId,
          resolution: state.resolution,
          orientation: state.orientationMode,
          includeIntro: state.includeIntro,
          includeOutro: state.includeOutro,
          keepWatermark: state.keepWatermark
        })
      });

      sessionId = authRes.exportSessionId || exportJobId;
      state.activeSessionId = sessionId;

      const sourceUrl = authRes.streamAccess && authRes.streamAccess.sourceUrl;
      const fallbackStreamUrl = authRes.streamAccess && authRes.streamAccess.fallbackStreamUrl;
      if (!sourceUrl) {
        throw new Error('Authorized source video stream was not provided.');
      }

      const mp4Blob = await runBrandedMp4Export(
        ep,
        {
          resolution: state.resolution,
          orientationMode: state.orientationMode,
          includeIntro: state.includeIntro,
          includeOutro: state.includeOutro,
          sourceUrl,
          fallbackStreamUrl,
          signal: state.abortController.signal
        },
        (progress) => {
          if (state.currentJobStatus) {
            state.currentJobStatus.status = progress.stage;
          }
          updateProgressUI(progress);
        }
      );

      await apiRequest('/api/export/complete', {
        method: 'POST',
        headers: { 'Idempotency-Key': `${idempotencyKey}:complete` },
        body: JSON.stringify({
          exportJobId,
          exportSessionId: sessionId,
          episodeId: epId,
          seriesId: ep.series && (ep.series.id || ep.series._id),
          status: 'completed',
          resolution: state.resolution,
          durationMs: Date.now() - startedAt
        })
      }).catch(() => {});

      state.outputBlob = mp4Blob;
      state.outputUrl = URL.createObjectURL(mp4Blob);
      state.outputFilename = buildExportFilename(ep.series && ep.series.title, ep.episodeNumber);
      if (state.currentJobStatus) state.currentJobStatus.status = 'completed';

      document.querySelectorAll('.af-export-step-item').forEach((el) => {
        el.classList.remove('is-active');
        el.classList.add('is-done');
      });
      const labelEl = document.getElementById('afExportStatusLabel');
      const pctEl = document.getElementById('afExportStatusPct');
      const fillEl = document.getElementById('afExportBarFill');
      if (labelEl) labelEl.textContent = 'Export completed';
      if (pctEl) pctEl.textContent = '100%';
      if (fillEl) {
        fillEl.classList.remove('is-indeterminate');
        fillEl.style.width = '100%';
      }

      const deliveryBox = document.getElementById('afExportDeliveryBox');
      if (deliveryBox) {
        deliveryBox.classList.add('is-visible');
        deliveryBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }

      loadExportHistory(true);
    } catch (err) {
      const isCancelled = err && err.name === 'AbortError';
      const msg = isCancelled
        ? 'Export was cancelled.'
        : (err && err.message) || 'Export failed due to an unexpected error.';

      if (state.currentJobStatus) {
        state.currentJobStatus.status = isCancelled ? 'cancelled' : 'failed';
      }

      if (sessionId) {
        await apiRequest('/api/export/complete', {
          method: 'POST',
          headers: { 'Idempotency-Key': `${idempotencyKey}:abort` },
          body: JSON.stringify({
            exportJobId,
            exportSessionId: sessionId,
            episodeId: epId,
            seriesId: ep.series && (ep.series.id || ep.series._id),
            status: isCancelled ? 'cancelled' : 'failed',
            failureReason: msg,
            resolution: state.resolution,
            durationMs: Date.now() - startedAt
          })
        }).catch(() => {});
      }

      const progressBox = document.getElementById('afExportProgressBox');
      if (progressBox) progressBox.classList.remove('is-visible');

      const nonRetryable = err && (err.status === 401 || err.status === 403 || err.status === 404);
      showAlert('error', msg, !nonRetryable);
      loadExportHistory(true);
    } finally {
      state.activeExportJobs.delete(idempotencyKey);
      state.isProcessing = false;
      state.activeSessionId = null;
      state.abortController = null;
      if (startBtn) startBtn.disabled = false;
      if (state.currentEpisode && !state.isPreviewLoaded) {
        ensurePreviewVideoInitialized({ autoPlay: false }).catch(() => {});
      }
    }
  }

  function handleSaveVideoToDevice() {
    if (!state.outputUrl || !state.outputFilename) return;
    const a = document.createElement('a');
    a.href = state.outputUrl;
    a.download = state.outputFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  async function handleShareVideo() {
    if (!state.outputBlob || !state.outputFilename) return;
    const shareNote = document.getElementById('afExportShareNote');

    try {
      const mp4File = new File([state.outputBlob], state.outputFilename, { type: 'video/mp4' });
      if (navigator.canShare && navigator.canShare({ files: [mp4File] })) {
        await navigator.share({
          files: [mp4File],
          title: state.outputFilename.replace('.mp4', ''),
          text: `${BRAND_NAME} — ${BRAND_TAGLINE} (${BRAND_DOMAIN})`
        });
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }

    if (shareNote) {
      shareNote.style.color = '#ffe89e';
      shareNote.textContent = 'Direct file sharing is not supported on this browser. Click "Save Video to Device" to download the MP4 and upload it directly to TikTok or YouTube Shorts.';
    }
  }

  /* ------------------------------------------------------------------------
     13. EXPORT HISTORY METADATA CACHING
     ------------------------------------------------------------------------ */
  function readCachedHistoryLogs() {
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.logs)) return null;
      if (Date.now() - (parsed.savedAt || 0) > HISTORY_CACHE_TTL_MS * 5) return null;
      return parsed.logs;
    } catch (_) {
      return null;
    }
  }

  function writeCachedHistoryLogs(logs) {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify({
        savedAt: Date.now(),
        logs: Array.isArray(logs) ? logs.slice(0, 30) : []
      }));
    } catch (_) {}
  }

  function renderHistoryTableRows(tbody, logs) {
    if (!Array.isArray(logs) || logs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="color:#94a3b8;">No export activity recorded yet.</td></tr>';
      return;
    }

    tbody.innerHTML = logs.map((item) => {
      const statusClass = item.status === 'completed'
        ? 'is-completed'
        : item.status === 'failed'
          ? 'is-failed'
          : 'is-started';
      const dateStr = item.createdAt ? new Date(item.createdAt).toLocaleString() : '—';
      const epLabel = item.episodeTitle
        ? `${escapeHtml(item.seriesTitle || '')} • Ep ${escapeHtml(item.episodeNumber || '')}: ${escapeHtml(item.episodeTitle)}`
        : escapeHtml(item.episodeId || '—');
      const userLabel = escapeHtml(item.userName || item.userRole || 'Creator');
      const details = escapeHtml(item.failureReason || `${item.resolution || '720p'} MP4`);

      return `
        <tr>
          <td>${epLabel}</td>
          <td>${userLabel}</td>
          <td>${escapeHtml(dateStr)}</td>
          <td><span class="af-export-pill ${statusClass}">${escapeHtml(item.status)}</span></td>
          <td style="color:#94a3b8;">${details}</td>
        </tr>
      `;
    }).join('');
  }

  async function loadExportHistory(force = false) {
    const tbody = document.getElementById('afExportHistoryBody');
    if (!tbody) return;

    const cachedLogs = readCachedHistoryLogs();
    if (cachedLogs) {
      renderHistoryTableRows(tbody, cachedLogs);
    }

    const now = Date.now();
    if (!force && state.lastHistoryFetchAt > 0 && (now - state.lastHistoryFetchAt) < HISTORY_CACHE_TTL_MS) {
      return;
    }

    try {
      const data = await apiRequest('/api/export/history');
      state.lastHistoryFetchAt = Date.now();
      const logs = Array.isArray(data.logs) ? data.logs : [];
      writeCachedHistoryLogs(logs);
      renderHistoryTableRows(tbody, logs);
    } catch (_) {
      if (!cachedLogs) {
        tbody.innerHTML = '<tr><td colspan="5" style="color:#94a3b8;">Unable to load export history.</td></tr>';
      }
    }
  }

  /* ------------------------------------------------------------------------
     14. CATALOG DROPDOWNS & EVENT BINDING
     ------------------------------------------------------------------------ */
  function getActiveSeriesList() {
    return state.studioMode === 'admin' ? state.adminSeriesList : state.creatorSeriesList;
  }

  function renderCatalogSeriesOptions(seriesArr, preselectSeriesId = null) {
    const seriesSelect = document.getElementById('afCatalogSeriesSelect');
    if (!seriesSelect) return;

    if (!seriesArr.length) {
      seriesSelect.innerHTML = state.studioMode === 'admin'
        ? '<option value="">No matching published series</option>'
        : '<option value="">No series found — create a series first</option>';
      return;
    }

    seriesSelect.innerHTML = '<option value="">-- Select Series --</option>' +
      seriesArr.map((s) => {
        const id = s._id || s.id;
        const epCount = Array.isArray(s.episodes) ? ` (${s.episodes.length} ep${s.episodes.length === 1 ? '' : 's'})` : '';
        return `<option value="${escapeHtml(id)}">${escapeHtml(s.title)}${epCount}</option>`;
      }).join('');

    if (preselectSeriesId && seriesArr.some((s) => String(s._id || s.id) === String(preselectSeriesId))) {
      seriesSelect.value = String(preselectSeriesId);
      seriesSelect.dispatchEvent(new Event('change'));
    }
  }

  function bindStudioEvents() {
    const closeBtn = document.getElementById('afExportCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', closeStudioModal);

    const bottomCloseBtn = document.getElementById('afExportBottomCloseBtn');
    if (bottomCloseBtn) bottomCloseBtn.addEventListener('click', closeStudioModal);

    const playPreviewBtn = document.getElementById('afExportPlayPreviewBtn');
    if (playPreviewBtn) {
      playPreviewBtn.addEventListener('click', () => {
        ensurePreviewVideoInitialized({ autoPlay: true });
      });
    }

    const previewVideoEl = document.getElementById('afExportPreviewVideo');
    if (previewVideoEl) {
      previewVideoEl.addEventListener('pause', () => {
        if (state.isPreviewPlaying) {
          state.isPreviewPlaying = false;
          renderPreviewCanvas();
        }
      });
      previewVideoEl.addEventListener('play', () => {
        if (!state.isPreviewPlaying) {
          state.isPreviewPlaying = true;
          renderPreviewCanvas();
        }
      });
    }

    const releasePreviewBtn = document.getElementById('afExportReleasePreviewBtn');
    if (releasePreviewBtn) {
      releasePreviewBtn.addEventListener('click', () => {
        const video = document.getElementById('afExportPreviewVideo');
        if (video) video.pause();
        state.isPreviewPlaying = false;
        renderPreviewCanvas();
      });
    }

    const analyzeAiBtn = document.getElementById('afExportAnalyzeAiBtn');
    if (analyzeAiBtn) {
      analyzeAiBtn.addEventListener('click', async () => {
        analyzeAiBtn.disabled = true;
        analyzeAiBtn.textContent = 'ANALYZING...';
        try {
          await runExplicitAiHookAnalysis();
        } finally {
          analyzeAiBtn.disabled = false;
          analyzeAiBtn.textContent = 'ANALYZE';
        }
      });
    }

    document.querySelectorAll('.af-export-tab-btn[data-preview-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.af-export-tab-btn[data-preview-mode]').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        state.previewMode = btn.getAttribute('data-preview-mode');
        renderPreviewCanvas();
      });
    });

    const introToggle = document.getElementById('afExportIntroToggle');
    if (introToggle) {
      introToggle.addEventListener('change', () => {
        state.includeIntro = Boolean(introToggle.checked);
      });
    }

    const outroToggle = document.getElementById('afExportOutroToggle');
    if (outroToggle) {
      outroToggle.addEventListener('change', () => {
        state.includeOutro = Boolean(outroToggle.checked);
      });
    }

    const watermarkToggle = document.getElementById('afExportWatermarkToggle');
    if (watermarkToggle) {
      watermarkToggle.addEventListener('change', () => {
        state.keepWatermark = Boolean(watermarkToggle.checked);
        renderPreviewCanvas();
      });
    }

    const orientSelect = document.getElementById('afExportOrientationSelect');
    if (orientSelect) {
      orientSelect.addEventListener('change', () => {
        state.orientationMode = orientSelect.value;
        renderPreviewCanvas();
      });
    }

    const startBtn = document.getElementById('afExportStartBtn');
    if (startBtn) startBtn.addEventListener('click', handleStartExport);

    const cancelBtn = document.getElementById('afExportCancelBtn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        if (state.abortController) {
          state.abortController.abort();
        }
      });
    }

    const retryBtn = document.getElementById('afExportRetryBtn');
    if (retryBtn) retryBtn.addEventListener('click', handleStartExport);

    const saveBtn = document.getElementById('afExportSaveBtn');
    if (saveBtn) saveBtn.addEventListener('click', handleSaveVideoToDevice);

    const shareBtn = document.getElementById('afExportShareBtn');
    if (shareBtn) shareBtn.addEventListener('click', handleShareVideo);

    const refreshHistoryBtn = document.getElementById('afExportRefreshHistoryBtn');
    if (refreshHistoryBtn) refreshHistoryBtn.addEventListener('click', () => loadExportHistory(true));

    const refreshCatalogBtn = document.getElementById('afCatalogRefreshBtn');
    if (refreshCatalogBtn) {
      refreshCatalogBtn.addEventListener('click', async () => {
        refreshCatalogBtn.disabled = true;
        refreshCatalogBtn.textContent = 'Syncing...';
        try {
          if (state.studioMode === 'admin') {
            const data = await apiRequest('/api/export/admin/catalog');
            state.adminSeriesList = Array.isArray(data.series) ? data.series : [];
            renderCatalogSeriesOptions(state.adminSeriesList);
          } else {
            const { series } = await fetchCreatorCatalog(true);
            renderCatalogSeriesOptions(series);
          }
        } catch (err) {
          showAlert('error', err.message || 'Could not refresh series catalog.', false);
        } finally {
          refreshCatalogBtn.disabled = false;
          refreshCatalogBtn.textContent = '↻ Sync';
        }
      });
    }

    const seriesSelect = document.getElementById('afCatalogSeriesSelect');
    const episodeSelect = document.getElementById('afCatalogEpisodeSelect');

    if (seriesSelect && episodeSelect) {
      seriesSelect.addEventListener('change', async () => {
        const seriesId = seriesSelect.value;
        const selectedSeries = getActiveSeriesList().find((s) => String(s._id || s.id) === String(seriesId));

        if (!seriesId || !selectedSeries) {
          releasePreviewMedia();
          episodeSelect.innerHTML = '<option value="">Choose a series first</option>';
          episodeSelect.disabled = true;
          return;
        }

        let episodes = Array.isArray(selectedSeries.episodes) ? selectedSeries.episodes : [];
        if (episodes.length === 0) {
          episodeSelect.disabled = true;
          episodeSelect.innerHTML = '<option value="">Loading episodes...</option>';
          try {
            const epRes = await apiRequest(`/api/series/${encodeURIComponent(seriesId)}/episodes?limit=50`);
            episodes = Array.isArray(epRes?.episodes) ? epRes.episodes : [];
            selectedSeries.episodes = episodes;
          } catch (_) {
            episodes = [];
          }
        }

        if (episodes.length === 0) {
          episodeSelect.innerHTML = '<option value="">No episodes found in this series</option>';
          episodeSelect.disabled = true;
          return;
        }

        const sortedEpisodes = [...episodes].sort((a, b) => (Number(a.episodeNumber) || 0) - (Number(b.episodeNumber) || 0));
        episodeSelect.disabled = false;
        episodeSelect.innerHTML = '<option value="">-- Select Episode --</option>' +
          sortedEpisodes.map((ep) => {
            const epId = ep._id || ep.id;
            const num = String(ep.episodeNumber || ep.number || 1).padStart(2, '0');
            return `<option value="${escapeHtml(epId)}">Episode ${escapeHtml(num)} — ${escapeHtml(ep.title)}</option>`;
          }).join('');

        const targetEpId = (state.currentEpisode && sortedEpisodes.some((e) => String(e._id || e.id) === String(state.currentEpisode.id || state.currentEpisode._id)))
          ? String(state.currentEpisode.id || state.currentEpisode._id)
          : String(sortedEpisodes[0]._id || sortedEpisodes[0].id);

        if (targetEpId) {
          episodeSelect.value = targetEpId;
          await loadEpisodeIntoStudio(targetEpId);
        }
      });

      episodeSelect.addEventListener('change', async () => {
        const epId = episodeSelect.value;
        if (!epId) return;
        await loadEpisodeIntoStudio(epId);
      });
    }
  }

  async function loadEpisodeIntoStudio(episodeId) {
    const cleanEpId = typeof episodeId === 'object' && episodeId !== null
      ? String(episodeId.episodeId || episodeId.id || episodeId._id || '')
      : String(episodeId || '');
    if (!cleanEpId) return;

    releasePreviewMedia();
    resetExportFeedback();
    const startBtn = document.getElementById('afExportStartBtn');
    if (startBtn) startBtn.disabled = true;

    try {
      const data = await apiRequest(`/api/export/episode/${encodeURIComponent(cleanEpId)}`);
      const episode = data.episode || data;
      const permissions = data.permissions || {
        role: state.studioMode === 'admin' ? 'admin' : 'creator',
        canToggleIntro: true
      };
      populateEpisodeUI(episode, permissions);
    } catch (err) {
      showAlert('error', err.message || 'Unable to load episode metadata for export.', false);
    }
  }

  function closeStudioModal() {
    releasePreviewMedia();
    if (state.abortController) {
      state.abortController.abort();
    }
    cleanupOutputBlob();
    const overlay = document.getElementById('afExportModalOverlay');
    if (overlay) overlay.classList.remove('is-open');
    state.isOpen = false;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.isPreviewPlaying) {
      const video = document.getElementById('afExportPreviewVideo');
      if (video) video.pause();
      state.isPreviewPlaying = false;
      if (state.isOpen) renderPreviewCanvas();
    }
  });

  ['resize', 'orientationchange'].forEach((evt) => {
    global.addEventListener(evt, () => {
      if (state.isOpen) {
        syncPreviewStageLayout();
      }
    });
  });

  ['pagehide', 'beforeunload'].forEach((evt) => {
    global.addEventListener(evt, () => {
      releasePreviewMedia();
      if (state.abortController) state.abortController.abort();
      cleanupOutputBlob();
    });
  });

  /* ------------------------------------------------------------------------
     15. PUBLIC API & AUTOMATIC INTEGRATION
     ------------------------------------------------------------------------ */
  const ExportStudioAPI = {
    async open(episodeIdOrOpts) {
      ensureStudioStyles();
      const isAdminPage = /admin/i.test(window.location.pathname || '');
      state.studioMode = isAdminPage ? 'admin' : 'creator';

      const episodeId = typeof episodeIdOrOpts === 'object' && episodeIdOrOpts !== null
        ? (episodeIdOrOpts.episodeId || episodeIdOrOpts.id || episodeIdOrOpts._id || '')
        : (episodeIdOrOpts || '');

      let overlay = document.getElementById('afExportModalOverlay');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'afExportModalOverlay';
        overlay.className = 'af-export-modal-overlay';
        overlay.innerHTML = buildStudioMarkup({
          isInline: false,
          showCatalogSelector: true,
          catalogMode: state.studioMode
        });
        overlay.addEventListener('click', (e) => {
          if (e.target === overlay) closeStudioModal();
        });
        document.body.appendChild(overlay);
        bindStudioEvents();
      }

      overlay.classList.add('is-open');
      state.isOpen = true;
      loadExportHistory(false);

      if (episodeId) {
        await loadEpisodeIntoStudio(episodeId);
      }

      try {
        if (state.studioMode === 'admin') {
          if (state.adminSeriesList.length === 0) {
            const data = await apiRequest('/api/export/admin/catalog');
            state.adminSeriesList = Array.isArray(data.series) ? data.series : [];
          }
          const preselectSeriesId = state.currentEpisode?.series?.id || state.currentEpisode?.series?._id || (state.adminSeriesList[0]?.id || null);
          renderCatalogSeriesOptions(state.adminSeriesList, preselectSeriesId);
        } else {
          const { series } = await fetchCreatorCatalog(false);
          const preselectSeriesId = state.currentEpisode?.series?.id || state.currentEpisode?.series?._id || (series[0]?._id || series[0]?.id || null);
          renderCatalogSeriesOptions(series, preselectSeriesId);
        }
      } catch (err) {
        if (!episodeId) {
          showAlert('error', err.message || 'Could not load series catalog.', false);
        }
      }
    },

    async openCreatorModal(episodeId) {
      return this.open(episodeId);
    },

    async mountCreatorStudio(containerSelector, preloadedSeriesList) {
      ensureStudioStyles();
      const container = typeof containerSelector === 'string'
        ? document.querySelector(containerSelector)
        : containerSelector;
      if (!container) return;

      state.studioMode = 'creator';
      state.mountContainer = container;
      state.isOpen = true;
      container.innerHTML = buildStudioMarkup({
        isInline: true,
        showCatalogSelector: true,
        catalogMode: 'creator'
      });
      bindStudioEvents();
      loadExportHistory(false);

      if (Array.isArray(preloadedSeriesList) && preloadedSeriesList.length > 0) {
        state.creatorSeriesList = preloadedSeriesList;
        renderCatalogSeriesOptions(preloadedSeriesList, preloadedSeriesList[0]._id || preloadedSeriesList[0].id);
      } else {
        try {
          const { series } = await fetchCreatorCatalog(false);
          renderCatalogSeriesOptions(series, series[0]?._id || series[0]?.id || null);
        } catch (err) {
          showAlert('error', err.message || 'Failed to load your creator series catalog.', false);
        }
      }
    },

    async mountAdminStudio(containerSelector, preloadedSeriesList) {
      ensureStudioStyles();
      const container = typeof containerSelector === 'string'
        ? document.querySelector(containerSelector)
        : containerSelector;
      if (!container) return;

      state.studioMode = 'admin';
      state.mountContainer = container;
      state.isOpen = true;
      container.innerHTML = buildStudioMarkup({
        isInline: true,
        showCatalogSelector: true,
        catalogMode: 'admin'
      });
      bindStudioEvents();
      loadExportHistory(false);

      if (Array.isArray(preloadedSeriesList) && preloadedSeriesList.length > 0) {
        state.adminSeriesList = preloadedSeriesList;
        renderCatalogSeriesOptions(preloadedSeriesList);
      } else {
        try {
          if (state.adminSeriesList.length === 0) {
            const data = await apiRequest('/api/export/admin/catalog');
            state.adminSeriesList = Array.isArray(data.series) ? data.series : [];
          }
          renderCatalogSeriesOptions(state.adminSeriesList);
        } catch (err) {
          showAlert('error', err.message || 'Failed to load published series catalog.', false);
        }
      }
    },

    getCreatorCatalog: fetchCreatorCatalog,
    releasePreviewMedia,
    close: closeStudioModal
  };

  global.AfristoryExportStudio = ExportStudioAPI;
  global.AfriStoryExportStudio = ExportStudioAPI;

  document.addEventListener('click', (event) => {
    const directEpTrigger = event.target.closest('[data-export-episode]');
    if (directEpTrigger) {
      event.preventDefault();
      const epId = directEpTrigger.getAttribute('data-export-episode');
      ExportStudioAPI.open(epId || undefined);
      return;
    }

    const studioTrigger = event.target.closest(
      '[data-action="open-export-studio"], [data-action="creator-export"], #open-export-studio-btn, #creator-export-studio-btn'
    );
    if (studioTrigger) {
      event.preventDefault();
      const epId = studioTrigger.getAttribute('data-episode-id') || undefined;
      ExportStudioAPI.open(epId);
    }
  });

  function autoMountCreatorExportContainer() {
    const inlineTarget = document.querySelector('#creator-export-studio, [data-creator-export-studio]');
    if (inlineTarget && !inlineTarget.dataset.afMounted) {
      inlineTarget.dataset.afMounted = 'true';
      ExportStudioAPI.mountCreatorStudio(inlineTarget);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoMountCreatorExportContainer);
  } else {
    autoMountCreatorExportContainer();
  }

  ['afristory:creator-updated', 'afrostory:creator-updated'].forEach((evtName) => {
    global.addEventListener(evtName, () => {
      fetchCreatorCatalog(true)
        .then(({ series }) => {
          if (state.studioMode === 'creator' && document.getElementById('afCatalogSeriesSelect')) {
            renderCatalogSeriesOptions(series);
          }
        })
        .catch(() => {});
    });
  });
})(window);
