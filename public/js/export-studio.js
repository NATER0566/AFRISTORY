/* ==========================================================================
   AFRISTORY CREATOR EXPORT STUDIO — BROWSER-SIDE BRANDED MP4 ENGINE
   Architecture: HTML5 Canvas + WebCodecs (H.264 + AAC) + mp4-muxer
   Zero Server Rendering • Zero Duplicate Storage • Mandatory AFRISTORY Branding
   ========================================================================== */

(function (global) {
  'use strict';

  const MP4_MUXER_CDN = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js';
  const BRAND_NAME = 'AFRISTORY';
  const BRAND_TAGLINE = 'THE DIGITAL HOME OF AFRICAN STORYTELLING';
  const BRAND_CTA = 'WATCH MORE AFRICAN STORIES';
  const BRAND_DOMAIN = 'afristory.live';

  const INTRO_DURATION_SEC = 2.5;
  const OUTRO_DURATION_SEC = 3.5;
  const EPISODE_BADGE_SEC = 5.5;
  const TARGET_FPS = 30;

  const state = {
    isOpen: false,
    isProcessing: false,
    abortController: null,
    currentEpisode: null,
    permissions: { role: 'creator', canToggleIntro: false },
    resolution: '720p',
    includeIntro: false,
    previewMode: 'branded', // 'original' | 'branded' | 'intro' | 'outro'
    outputBlob: null,
    outputUrl: null,
    outputFilename: '',
    activeSessionId: null,
    studioMode: 'creator', // 'creator' | 'admin'
    creatorProfile: null,
    creatorSeriesList: [],
    adminSeriesList: [],
    mountContainer: null
  };

  /* ------------------------------------------------------------------------
     0. SELF-CONTAINED STUDIO STYLES (SAFE IF EXTERNAL CSS IS NOT LINKED)
     ------------------------------------------------------------------------ */
  function ensureStudioStyles() {
    if (document.getElementById('af-export-studio-styles')) return;
    const style = document.createElement('style');
    style.id = 'af-export-studio-styles';
    style.textContent = `
      .af-export-modal-overlay {
        position: fixed;
        inset: 0;
        z-index: 9999;
        background: rgba(3, 6, 14, 0.86);
        backdrop-filter: blur(8px);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
        overflow-y: auto;
      }
      .af-export-modal-overlay.is-open {
        display: flex;
      }
      .af-export-studio-shell,
      .af-export-studio-inline {
        width: 100%;
        max-width: 1120px;
        background: linear-gradient(160deg, #0b1222 0%, #060912 100%);
        border: 1px solid rgba(212, 175, 55, 0.35);
        border-radius: 16px;
        color: #f8fafc;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.75);
        overflow: hidden;
        font-family: Inter, system-ui, -apple-system, sans-serif;
      }
      .af-export-studio-shell {
        max-height: 92vh;
        overflow-y: auto;
      }
      .af-export-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 16px 20px;
        background: rgba(15, 23, 42, 0.85);
        border-bottom: 1px solid rgba(212, 175, 55, 0.22);
      }
      .af-export-brand-group {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .af-export-badge-icon {
        width: 40px;
        height: 40px;
        border-radius: 10px;
        background: linear-gradient(135deg, #f3d066, #d4af37);
        color: #060912;
        font-weight: 900;
        font-size: 15px;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .af-export-title-wrap h2 {
        margin: 0;
        font-size: 1.05rem;
        font-weight: 800;
        color: #ffffff;
      }
      .af-export-title-wrap p {
        margin: 2px 0 0;
        font-size: 0.78rem;
        color: #d4af37;
      }
      .af-export-header-actions {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .af-export-close-btn {
        width: 36px;
        height: 36px;
        border-radius: 50%;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(255, 255, 255, 0.06);
        color: #f8fafc;
        font-size: 22px;
        line-height: 1;
        cursor: pointer;
      }
      .af-export-close-btn:hover {
        border-color: #d4af37;
        color: #f3d066;
      }
      .af-export-catalog-selector {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
        gap: 12px;
        padding: 14px 20px;
        background: rgba(212, 175, 55, 0.06);
        border-bottom: 1px solid rgba(212, 175, 55, 0.18);
      }
      .af-export-field {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .af-export-field label {
        font-size: 0.74rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: #cbd5e1;
      }
      .af-export-input,
      .af-export-select {
        width: 100%;
        padding: 9px 11px;
        border-radius: 8px;
        border: 1px solid rgba(148, 163, 184, 0.28);
        background: #070c17;
        color: #f8fafc;
        font-size: 0.86rem;
        box-sizing: border-box;
      }
      .af-export-input:focus,
      .af-export-select:focus {
        outline: none;
        border-color: #d4af37;
      }
      .af-export-grid {
        display: grid;
        grid-template-columns: 1.15fr 1fr;
        gap: 18px;
        padding: 18px 20px;
      }
      @media (max-width: 860px) {
        .af-export-grid {
          grid-template-columns: 1fr;
        }
      }
      .af-export-panel {
        background: rgba(15, 23, 42, 0.55);
        border: 1px solid rgba(148, 163, 184, 0.16);
        border-radius: 12px;
        padding: 15px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .af-export-section-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 0.82rem;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: #f3d066;
      }
      .af-export-preview-tabs {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
      .af-export-tab-btn {
        padding: 5px 10px;
        border-radius: 999px;
        border: 1px solid rgba(148, 163, 184, 0.25);
        background: rgba(15, 23, 42, 0.8);
        color: #cbd5e1;
        font-size: 0.74rem;
        font-weight: 600;
        cursor: pointer;
      }
      .af-export-tab-btn.is-active {
        background: #d4af37;
        border-color: #d4af37;
        color: #060912;
        font-weight: 800;
      }
      .af-export-stage {
        position: relative;
        width: 100%;
        min-height: 240px;
        max-height: 410px;
        background: #03050a;
        border-radius: 10px;
        border: 1px solid rgba(212, 175, 55, 0.2);
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
      }
      .af-export-stage canvas,
      .af-export-stage video {
        max-width: 100%;
        max-height: 400px;
        width: auto;
        height: auto;
        display: block;
      }
      .af-export-preview-caption {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 0.75rem;
        color: #94a3b8;
      }
      .af-export-ep-card {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 10px;
        border-radius: 10px;
        background: rgba(6, 10, 18, 0.75);
        border: 1px solid rgba(148, 163, 184, 0.16);
      }
      .af-export-ep-thumb {
        width: 72px;
        height: 72px;
        border-radius: 8px;
        object-fit: cover;
        background: #111827;
        flex-shrink: 0;
      }
      .af-export-ep-meta {
        min-width: 0;
        flex: 1;
      }
      .af-export-ep-series {
        font-size: 0.73rem;
        font-weight: 700;
        color: #d4af37;
        text-transform: uppercase;
      }
      .af-export-ep-title {
        font-size: 0.96rem;
        font-weight: 800;
        color: #ffffff;
        margin: 2px 0 4px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .af-export-ep-sub {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        font-size: 0.76rem;
        color: #94a3b8;
      }
      .af-export-specs-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      @media (max-width: 520px) {
        .af-export-specs-grid {
          grid-template-columns: 1fr;
        }
      }
      .af-export-spec-item {
        padding: 9px 11px;
        border-radius: 8px;
        background: rgba(6, 10, 18, 0.72);
        border: 1px solid rgba(148, 163, 184, 0.14);
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .af-export-spec-label {
        font-size: 0.7rem;
        color: #94a3b8;
        text-transform: uppercase;
      }
      .af-export-spec-val {
        font-size: 0.82rem;
        font-weight: 700;
        color: #f1f5f9;
      }
      .af-export-spec-val.is-gold {
        color: #f3d066;
      }
      .af-export-toggle-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 12px;
        border-radius: 8px;
        background: rgba(212, 175, 55, 0.08);
        border: 1px solid rgba(212, 175, 55, 0.25);
      }
      .af-export-toggle-info strong {
        display: block;
        font-size: 0.82rem;
        color: #f8fafc;
      }
      .af-export-toggle-info span {
        font-size: 0.74rem;
        color: #cbd5e1;
      }
      .af-export-primary-btn {
        width: 100%;
        padding: 13px 16px;
        border: none;
        border-radius: 10px;
        background: linear-gradient(135deg, #f3d066 0%, #d4af37 100%);
        color: #060912;
        font-size: 0.92rem;
        font-weight: 900;
        letter-spacing: 0.04em;
        cursor: pointer;
      }
      .af-export-primary-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .af-export-progress-box,
      .af-export-alert,
      .af-export-delivery-box {
        display: none;
        padding: 12px;
        border-radius: 10px;
      }
      .af-export-progress-box.is-visible,
      .af-export-alert.is-visible,
      .af-export-delivery-box.is-visible {
        display: block;
      }
      .af-export-progress-box {
        background: rgba(6, 10, 18, 0.85);
        border: 1px solid rgba(212, 175, 55, 0.3);
      }
      .af-export-status-line {
        display: flex;
        justify-content: space-between;
        font-size: 0.82rem;
        font-weight: 700;
        color: #f3d066;
        margin-bottom: 8px;
      }
      .af-export-bar-track {
        width: 100%;
        height: 7px;
        background: #1e293b;
        border-radius: 999px;
        overflow: hidden;
        margin-bottom: 10px;
      }
      .af-export-bar-fill {
        height: 100%;
        width: 0%;
        background: linear-gradient(90deg, #d4af37, #f3d066);
        transition: width 0.2s ease;
      }
      .af-export-bar-fill.is-indeterminate {
        animation: afExportPulseBar 1.2s infinite ease-in-out;
      }
      @keyframes afExportPulseBar {
        0% { transform: translateX(-60%); }
        100% { transform: translateX(180%); }
      }
      .af-export-steps-list {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
        gap: 4px 10px;
        font-size: 0.74rem;
        color: #64748b;
      }
      .af-export-step-item.is-active {
        color: #f3d066;
        font-weight: 700;
      }
      .af-export-step-item.is-done {
        color: #34d399;
      }
      .af-export-alert.is-error {
        background: rgba(239, 68, 68, 0.14);
        border: 1px solid rgba(239, 68, 68, 0.45);
        color: #fecaca;
        font-size: 0.82rem;
      }
      .af-export-alert.is-success {
        background: rgba(16, 185, 129, 0.14);
        border: 1px solid rgba(16, 185, 129, 0.45);
        color: #a7f3d0;
        font-size: 0.82rem;
      }
      .af-export-retry-btn {
        margin-top: 8px;
        padding: 6px 12px;
        border-radius: 6px;
        border: 1px solid #f87171;
        background: rgba(239, 68, 68, 0.2);
        color: #fff;
        font-size: 0.76rem;
        font-weight: 700;
        cursor: pointer;
      }
      .af-export-delivery-box {
        background: rgba(16, 185, 129, 0.12);
        border: 1px solid rgba(16, 185, 129, 0.4);
      }
      .af-export-delivery-actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        margin: 10px 0 6px;
      }
      .af-export-action-btn {
        flex: 1;
        min-width: 140px;
        padding: 10px 12px;
        border-radius: 8px;
        font-size: 0.82rem;
        font-weight: 800;
        cursor: pointer;
        border: none;
      }
      .af-export-action-btn.is-save {
        background: #10b981;
        color: #04130d;
      }
      .af-export-action-btn.is-share {
        background: #d4af37;
        color: #060912;
      }
      .af-export-share-note {
        margin: 4px 0 0;
        font-size: 0.74rem;
        color: #cbd5e1;
      }
      .af-export-history-wrap {
        padding: 0 20px 20px;
      }
      .af-export-history-card {
        background: rgba(15, 23, 42, 0.55);
        border: 1px solid rgba(148, 163, 184, 0.16);
        border-radius: 12px;
        padding: 14px;
        overflow-x: auto;
      }
      .af-export-table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 10px;
        font-size: 0.8rem;
      }
      .af-export-table th,
      .af-export-table td {
        padding: 9px 10px;
        text-align: left;
        border-bottom: 1px solid rgba(148, 163, 184, 0.12);
      }
      .af-export-table th {
        color: #94a3b8;
        font-weight: 700;
        text-transform: uppercase;
        font-size: 0.72rem;
      }
      .af-export-pill {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 0.7rem;
        font-weight: 700;
        text-transform: uppercase;
      }
      .af-export-pill.is-completed {
        background: rgba(16, 185, 129, 0.18);
        color: #34d399;
      }
      .af-export-pill.is-failed {
        background: rgba(239, 68, 68, 0.18);
        color: #f87171;
      }
      .af-export-pill.is-started {
        background: rgba(212, 175, 55, 0.18);
        color: #f3d066;
      }
    `;
    document.head.appendChild(style);
  }

  /* ------------------------------------------------------------------------
     1. AUTH & NETWORK HELPERS
     ------------------------------------------------------------------------ */
  function getAuthToken() {
    const keys = ['token', 'authToken', 'jwt', 'afristory_token', 'afrostory_token', 'adminToken'];
    for (const key of keys) {
      const val = localStorage.getItem(key) || sessionStorage.getItem(key);
      if (val && val !== 'null' && val !== 'undefined') return val;
    }
    return null;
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
      !raw.creator
    ) {
      return raw.data;
    }
    return raw;
  }

  async function apiRequest(url, options = {}) {
    const token = getAuthToken();
    const headers = Object.assign(
      { 'Content-Type': 'application/json' },
      options.headers || {}
    );
    if (token && !headers.Authorization) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(url, Object.assign({}, options, {
      headers,
      credentials: 'include'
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
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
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

  /* ------------------------------------------------------------------------
     2. CREATOR & ADMIN CATALOG LOADERS
     ------------------------------------------------------------------------ */
  async function fetchCreatorCatalog(forceRefresh = false) {
    if (!forceRefresh && state.creatorSeriesList.length > 0 && state.creatorProfile) {
      return { creator: state.creatorProfile, series: state.creatorSeriesList };
    }

    // Attempt dedicated creator export catalog endpoint first if available
    try {
      const catalogRes = await apiRequest('/api/export/creator/catalog');
      if (catalogRes && Array.isArray(catalogRes.series)) {
        state.creatorProfile = catalogRes.creator || state.creatorProfile;
        state.creatorSeriesList = catalogRes.series;
        return { creator: state.creatorProfile, series: state.creatorSeriesList };
      }
    } catch (_) {
      // Fall back to standard creator profile + series + episodes endpoints
    }

    const creatorProfile = await apiRequest('/api/creators/me/profile');
    const creator = creatorProfile?.creator || creatorProfile;
    if (!creator || !creator._id) {
      throw new Error('Creator profile not found. Complete creator onboarding to export episodes.');
    }

    state.creatorProfile = creator;

    const seriesRes = await apiRequest(`/api/creators/${encodeURIComponent(creator._id)}/series?limit=100`);
    const rawSeriesList = Array.isArray(seriesRes?.series) ? seriesRes.series : [];

    // Hydrate episodes for each creator series in parallel
    const hydratedSeries = await Promise.all(
      rawSeriesList.map(async (s) => {
        if (Array.isArray(s.episodes) && s.episodes.length > 0) return s;
        try {
          const epRes = await apiRequest(`/api/series/${encodeURIComponent(s._id || s.id)}/episodes?limit=100`);
          const eps = Array.isArray(epRes?.episodes) ? epRes.episodes : [];
          return Object.assign({}, s, { episodes: eps });
        } catch (_) {
          return Object.assign({}, s, { episodes: [] });
        }
      })
    );

    state.creatorSeriesList = hydratedSeries;
    return { creator, series: hydratedSeries };
  }

  /* ------------------------------------------------------------------------
     3. MP4 MUXER LOADER & DEVICE CAPABILITY DETECTION
     ------------------------------------------------------------------------ */
  function loadMp4Muxer() {
    if (global.Mp4Muxer) return Promise.resolve(global.Mp4Muxer);
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${MP4_MUXER_CDN}"]`);
      if (existing) {
        existing.addEventListener('load', () => resolve(global.Mp4Muxer));
        existing.addEventListener('error', () => reject(new Error('Failed to load MP4 muxer module.')));
        return;
      }
      const script = document.createElement('script');
      script.src = MP4_MUXER_CDN;
      script.async = true;
      script.onload = () => {
        if (global.Mp4Muxer) resolve(global.Mp4Muxer);
        else reject(new Error('MP4 muxer module unavailable after load.'));
      };
      script.onerror = () => reject(new Error('Network error loading MP4 encoder library.'));
      document.head.appendChild(script);
    });
  }

  async function detectEncoderSupport(width, height) {
    if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
      return {
        supported: false,
        reason: 'This browser/device does not support WebCodecs hardware MP4 encoding. Please use an updated Chrome, Edge, or Android Chrome browser.'
      };
    }

    const avcCodecs = ['avc1.640028', 'avc1.4d0028', 'avc1.42001f'];
    let selectedVideoCodec = null;

    for (const codec of avcCodecs) {
      try {
        const support = await VideoEncoder.isConfigSupported({
          codec,
          width,
          height,
          bitrate: width * height >= 1920 * 1080 ? 5_000_000 : 2_800_000,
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
      audioSupported
    };
  }

  /* ------------------------------------------------------------------------
     4. RESOLUTION & ASPECT RATIO CALCULATOR (ZERO STRETCHING)
     ------------------------------------------------------------------------ */
  function computeTargetDimensions(srcWidth, srcHeight, preset) {
    const w = Number(srcWidth) || 1280;
    const h = Number(srcHeight) || 720;
    const isPortrait = h > w;
    const shortSideTarget = preset === '1080p' ? 1080 : 720;

    let outW, outH;
    if (isPortrait) {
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

  /* ------------------------------------------------------------------------
     5. AFRISTORY CANVAS BRANDING COMPOSITOR
     ------------------------------------------------------------------------ */
  function drawAfristoryEmblem(ctx, cx, cy, radius) {
    ctx.save();
    const grad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    grad.addColorStop(0, '#f3d066');
    grad.addColorStop(0.5, '#d4af37');
    grad.addColorStop(1, '#9c7a1c');

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#060a12';
    ctx.fill();
    ctx.lineWidth = Math.max(2, radius * 0.12);
    ctx.strokeStyle = grad;
    ctx.stroke();

    ctx.fillStyle = grad;
    ctx.font = `900 ${Math.round(radius * 1.15)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('A', cx, cy + radius * 0.05);
    ctx.restore();
  }

  function renderBrandedIntroFrame(ctx, w, h, progress01, episode) {
    ctx.save();
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
    bg.addColorStop(0, '#111c36');
    bg.addColorStop(0.6, '#070c17');
    bg.addColorStop(1, '#03050a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const pad = Math.round(Math.min(w, h) * 0.045);
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.32)';
    ctx.lineWidth = Math.max(2, Math.round(Math.min(w, h) * 0.003));
    ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

    const alpha = progress01 < 0.2
      ? progress01 / 0.2
      : progress01 > 0.85
        ? Math.max(0, (1 - progress01) / 0.15)
        : 1;
    ctx.globalAlpha = alpha;

    const unit = Math.min(w, h);
    drawAfristoryEmblem(ctx, w * 0.5, h * 0.39, unit * 0.085);

    ctx.fillStyle = '#f8fafc';
    ctx.font = `900 ${Math.round(unit * 0.072)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(BRAND_NAME, w * 0.5, h * 0.54);

    ctx.fillStyle = '#d4af37';
    ctx.font = `700 ${Math.round(unit * 0.025)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_TAGLINE, w * 0.5, h * 0.61);

    if (episode && episode.series && episode.series.title) {
      ctx.fillStyle = 'rgba(248, 250, 252, 0.78)';
      ctx.font = `600 ${Math.round(unit * 0.023)}px Inter, Arial, sans-serif`;
      const epLine = `${episode.series.title.toUpperCase()}  •  EPISODE ${String(episode.episodeNumber || 1).padStart(2, '0')}`;
      ctx.fillText(epLine, w * 0.5, h * 0.71);
    }

    ctx.restore();
  }

  function renderMainVideoOverlays(ctx, w, h, currentSec, episode) {
    ctx.save();
    const unit = Math.min(w, h);
    const margin = Math.round(unit * 0.036);

    // A. Permanent Top-Right AFRISTORY Watermark (Always visible, subtle, non-removable)
    const wmFontSize = Math.max(13, Math.round(unit * 0.026));
    const subFontSize = Math.max(10, Math.round(unit * 0.017));
    const pillH = wmFontSize + subFontSize + 14;
    const pillW = Math.round(wmFontSize * 7.6);
    const pillX = w - margin - pillW;
    const pillY = margin;

    ctx.fillStyle = 'rgba(6, 10, 18, 0.52)';
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 8);
    ctx.fill();

    ctx.strokeStyle = 'rgba(212, 175, 55, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    drawAfristoryEmblem(ctx, pillX + pillH * 0.46, pillY + pillH * 0.5, pillH * 0.32);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(248, 250, 252, 0.92)';
    ctx.font = `800 ${wmFontSize}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_NAME, pillX + pillH * 0.88, pillY + 6);

    ctx.fillStyle = 'rgba(243, 208, 102, 0.92)';
    ctx.font = `600 ${subFontSize}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_DOMAIN, pillX + pillH * 0.88, pillY + 6 + wmFontSize + 2);

    // B. Cinematic Episode Identification Lower-Third (First 5.5 seconds)
    if (episode && currentSec <= EPISODE_BADGE_SEC) {
      const fade = currentSec < 0.5
        ? currentSec / 0.5
        : currentSec > EPISODE_BADGE_SEC - 0.7
          ? Math.max(0, (EPISODE_BADGE_SEC - currentSec) / 0.7)
          : 1;

      ctx.globalAlpha = fade;
      const boxH = Math.round(unit * 0.115);
      const boxW = Math.min(w - margin * 2, Math.round(w * 0.78));
      const boxX = margin;
      const boxY = h - margin - boxH;

      const cardGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY);
      cardGrad.addColorStop(0, 'rgba(6, 10, 18, 0.88)');
      cardGrad.addColorStop(0.85, 'rgba(12, 19, 34, 0.72)');
      cardGrad.addColorStop(1, 'rgba(12, 19, 34, 0)');

      ctx.fillStyle = cardGrad;
      ctx.fillRect(boxX, boxY, boxW, boxH);

      ctx.fillStyle = '#d4af37';
      ctx.fillRect(boxX, boxY, Math.max(4, Math.round(unit * 0.007)), boxH);

      const seriesLabel = (episode.series && episode.series.title ? episode.series.title : 'AFRISTORY ORIGINAL').toUpperCase();
      const epTitle = `EPISODE ${String(episode.episodeNumber || 1).padStart(2, '0')} — ${episode.title || 'Featured Episode'}`;

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f3d066';
      ctx.font = `700 ${Math.max(11, Math.round(unit * 0.022))}px Inter, Arial, sans-serif`;
      ctx.fillText(seriesLabel, boxX + 16, boxY + boxH * 0.34);

      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.max(13, Math.round(unit * 0.028))}px Inter, Arial, sans-serif`;
      ctx.fillText(epTitle, boxX + 16, boxY + boxH * 0.68);
    }

    ctx.restore();
  }

  function renderBrandedEndScreenFrame(ctx, w, h, progress01) {
    ctx.save();
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, w * 0.04, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    bg.addColorStop(0, '#13203d');
    bg.addColorStop(0.58, '#070c17');
    bg.addColorStop(1, '#03050a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const pad = Math.round(Math.min(w, h) * 0.045);
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.38)';
    ctx.lineWidth = Math.max(2, Math.round(Math.min(w, h) * 0.0035));
    ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

    const alpha = progress01 < 0.15 ? progress01 / 0.15 : 1;
    ctx.globalAlpha = alpha;

    const unit = Math.min(w, h);
    drawAfristoryEmblem(ctx, w * 0.5, h * 0.31, unit * 0.088);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#ffffff';
    ctx.font = `900 ${Math.round(unit * 0.072)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_NAME, w * 0.5, h * 0.46);

    ctx.fillStyle = '#d4af37';
    ctx.font = `700 ${Math.round(unit * 0.024)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_TAGLINE, w * 0.5, h * 0.53);

    ctx.strokeStyle = 'rgba(212, 175, 55, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w * 0.35, h * 0.59);
    ctx.lineTo(w * 0.65, h * 0.59);
    ctx.stroke();

    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 ${Math.round(unit * 0.025)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_CTA, w * 0.5, h * 0.65);

    const pillW = Math.round(unit * 0.38);
    const pillH = Math.round(unit * 0.068);
    const pillX = (w - pillW) * 0.5;
    const pillY = h * 0.71;

    ctx.fillStyle = '#d4af37';
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, pillH * 0.5);
    ctx.fill();

    ctx.fillStyle = '#05070d';
    ctx.font = `800 ${Math.round(unit * 0.03)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_DOMAIN, w * 0.5, pillY + pillH * 0.52);

    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     6. SOURCE VIDEO LOADER & AUDIO EXTRACTOR
     ------------------------------------------------------------------------ */
  async function fetchAuthorizedVideoBlob(sourceUrl, fallbackStreamUrl, signal) {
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
      return await res.blob();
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
        return await fallbackRes.blob();
      }
      throw new Error('Unable to access source video due to storage CORS or network error.');
    }
  }

  async function decodeSourceAudio(arrayBuffer) {
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx({ sampleRate: 48000 });
    try {
      const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      return decoded;
    } catch (_) {
      return null;
    } finally {
      if (ctx.state !== 'closed') {
        await ctx.close().catch(() => {});
      }
    }
  }

  function seekVideoElement(video, timeSec) {
    return new Promise((resolve, reject) => {
      const clamped = Math.min(Math.max(0, timeSec), Math.max(0, (video.duration || 0) - 0.01));
      if (Math.abs(video.currentTime - clamped) < 0.002) {
        resolve();
        return;
      }
      const onSeeked = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('Video frame seek failed during processing.'));
      };
      const cleanup = () => {
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onError);
      };
      video.addEventListener('seeked', onSeeked, { once: true });
      video.addEventListener('error', onError, { once: true });
      video.currentTime = clamped;
    });
  }

  /* ------------------------------------------------------------------------
     7. CORE MP4 ENCODING PIPELINE
     ------------------------------------------------------------------------ */
  async function runBrandedMp4Export(episode, options, onProgress) {
    const signal = options.signal;
    const includeIntro = Boolean(options.includeIntro);
    const resolutionPreset = options.resolution || '720p';

    onProgress({ stage: 'prep', label: 'Export preparation', percent: null });

    const Mp4Muxer = await loadMp4Muxer();
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

    onProgress({ stage: 'loading', label: 'Video loading', percent: null });
    const videoBlob = await fetchAuthorizedVideoBlob(
      options.sourceUrl,
      options.fallbackStreamUrl,
      signal
    );
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

    const localVideoUrl = URL.createObjectURL(videoBlob);
    const videoEl = document.createElement('video');
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';
    videoEl.src = localVideoUrl;

    try {
      await new Promise((resolve, reject) => {
        videoEl.onloadedmetadata = () => resolve();
        videoEl.onerror = () => reject(new Error('Unsupported video format or corrupted source file.'));
      });

      const srcDuration = Number(videoEl.duration);
      if (!Number.isFinite(srcDuration) || srcDuration <= 0) {
        throw new Error('Invalid source video duration.');
      }

      const dims = computeTargetDimensions(videoEl.videoWidth, videoEl.videoHeight, resolutionPreset);
      const support = await detectEncoderSupport(dims.width, dims.height);
      if (!support.supported) {
        throw new Error(support.reason);
      }

      onProgress({ stage: 'branding', label: 'Branding application', percent: null });

      let audioBuffer = null;
      if (support.audioSupported) {
        const rawBuf = await videoBlob.arrayBuffer();
        audioBuffer = await decodeSourceAudio(rawBuf);
      }

      const introSec = includeIntro ? INTRO_DURATION_SEC : 0;
      const outroSec = OUTRO_DURATION_SEC;
      const totalExportSec = introSec + srcDuration + outroSec;
      const totalFrames = Math.ceil(totalExportSec * TARGET_FPS);

      const canvas = document.createElement('canvas');
      canvas.width = dims.width;
      canvas.height = dims.height;
      const ctx = canvas.getContext('2d', { alpha: false });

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

      const videoEncoder = new VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (err) => {
          encoderFatalError = err;
        }
      });

      videoEncoder.configure({
        codec: support.videoCodec,
        width: dims.width,
        height: dims.height,
        bitrate: dims.width * dims.height >= 1920 * 1080 ? 5_000_000 : 2_800_000,
        framerate: TARGET_FPS
      });

      let audioEncoder = null;
      if (muxerOptions.audio) {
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
      }

      // Encode Audio Track (with exact intro silence offset so episode audio stays lip-synced)
      if (audioEncoder && audioBuffer) {
        const sampleRate = 48000;
        const totalSamples = Math.ceil(totalExportSec * sampleRate);
        const introSamples = Math.round(introSec * sampleRate);
        const srcL = audioBuffer.getChannelData(0);
        const srcR = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : srcL;

        const chunkFrames = 1024;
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
            } else {
              planar[i] = 0;
              planar[count + i] = 0;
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

          if (audioEncoder.encodeQueueSize > 20) {
            await audioEncoder.flush();
          }
        }
        await audioEncoder.flush();
        audioEncoder.close();
      }

      // Encode Video Frames with Permanent AFRISTORY Branding
      const frameDurationUs = Math.round(1_000_000 / TARGET_FPS);

      for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        if (encoderFatalError) throw encoderFatalError;

        const tSec = frameIdx / TARGET_FPS;
        const timestampUs = frameIdx * frameDurationUs;

        if (includeIntro && tSec < introSec) {
          renderBrandedIntroFrame(ctx, dims.width, dims.height, tSec / introSec, episode);
        } else if (tSec < introSec + srcDuration) {
          const epSec = tSec - introSec;
          await seekVideoElement(videoEl, epSec);
          ctx.drawImage(videoEl, 0, 0, dims.width, dims.height);
          renderMainVideoOverlays(ctx, dims.width, dims.height, epSec, episode);
        } else {
          const outroProgress = (tSec - (introSec + srcDuration)) / outroSec;
          renderBrandedEndScreenFrame(ctx, dims.width, dims.height, Math.min(1, outroProgress));
        }

        const videoFrame = new VideoFrame(canvas, {
          timestamp: timestampUs,
          duration: frameDurationUs
        });

        const keyFrame = frameIdx % (TARGET_FPS * 2) === 0;
        videoEncoder.encode(videoFrame, { keyFrame });
        videoFrame.close();

        if (videoEncoder.encodeQueueSize > 12) {
          await videoEncoder.flush();
        }

        if (frameIdx % 6 === 0 || frameIdx === totalFrames - 1) {
          const pct = Math.min(99, Math.round(((frameIdx + 1) / totalFrames) * 100));
          onProgress({
            stage: 'encoding',
            label: `Encoding MP4 (${pct}%)`,
            percent: pct
          });
        }
      }

      onProgress({ stage: 'finalizing', label: 'Finalizing MP4', percent: 99 });

      await videoEncoder.flush();
      videoEncoder.close();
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
        throw new Error('Insufficient device memory to finish encoding. Try closing background tabs or using 720p resolution.');
      }
      throw err;
    } finally {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
      URL.revokeObjectURL(localVideoUrl);
    }
  }

  /* ------------------------------------------------------------------------
     8. UI RENDERING & INTERACTIVE PREVIEW
     ------------------------------------------------------------------------ */
  function buildStudioMarkup({ isInline = false, showCatalogSelector = true, catalogMode = 'creator' } = {}) {
    const isAdmin = catalogMode === 'admin';
    const seriesLabel = isAdmin ? 'Select Published Series' : 'Select Your Series';
    const episodeLabel = isAdmin ? 'Select Published Episode' : 'Select Episode to Export';

    return `
      <div class="${isInline ? 'af-export-studio-inline' : 'af-export-studio-shell'}" id="afExportStudioRoot">
        <div class="af-export-header">
          <div class="af-export-brand-group">
            <div class="af-export-badge-icon">AF</div>
            <div class="af-export-title-wrap">
              <h2>AFRISTORY Creator Export Studio</h2>
              <p>Branded MP4 Export System • afristory.live</p>
            </div>
          </div>
          <div class="af-export-header-actions">
            ${showCatalogSelector ? '<button type="button" class="af-export-tab-btn" id="afCatalogRefreshBtn">Sync Series</button>' : ''}
            ${isInline ? '' : '<button type="button" class="af-export-close-btn" id="afExportCloseBtn" aria-label="Close Export Studio">&times;</button>'}
          </div>
        </div>

        ${showCatalogSelector ? `
        <div class="af-export-catalog-selector" id="afExportCatalogSelector">
          <div class="af-export-field">
            <label for="afCatalogSeriesSearch">Search Series</label>
            <input type="search" id="afCatalogSeriesSearch" class="af-export-input" placeholder="Type series title..." />
          </div>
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
          <!-- LEFT COLUMN: BRANDED PREVIEW -->
          <div class="af-export-panel">
            <div class="af-export-section-title">
              <span>Branded Export Preview</span>
              <div class="af-export-preview-tabs">
                <button type="button" class="af-export-tab-btn is-active" data-preview-mode="branded">Branded Overlay</button>
                <button type="button" class="af-export-tab-btn" data-preview-mode="original">Original Video</button>
                <button type="button" class="af-export-tab-btn" data-preview-mode="intro">Opening Card</button>
                <button type="button" class="af-export-tab-btn" data-preview-mode="outro">End Screen</button>
              </div>
            </div>

            <div class="af-export-stage" id="afExportStage">
              <video id="afExportPreviewVideo" controls playsinline crossorigin="anonymous" style="display:none;"></video>
              <canvas id="afExportPreviewCanvas" width="960" height="540"></canvas>
            </div>

            <div class="af-export-preview-caption">
              <span id="afExportPreviewHint">Live preview showing permanent AFRISTORY watermark &amp; episode card.</span>
              <span>No temporary files stored</span>
            </div>
          </div>

          <!-- RIGHT COLUMN: EPISODE INFO, CONFIG & EXPORT -->
          <div class="af-export-panel">
            <div class="af-export-section-title">
              <span>Episode Information</span>
              <span id="afExportRoleBadge" style="font-size:0.72rem;color:#94a3b8;">CREATOR ACCESS</span>
            </div>

            <div class="af-export-ep-card">
              <img id="afExportEpThumb" class="af-export-ep-thumb" crossorigin="anonymous" src="" alt="Episode thumbnail" />
              <div class="af-export-ep-meta">
                <div class="af-export-ep-series" id="afExportSeriesTitle">Select an episode</div>
                <div class="af-export-ep-title" id="afExportEpisodeTitle">—</div>
                <div class="af-export-ep-sub">
                  <span id="afExportEpNumber">Episode —</span>
                  <span id="afExportCreatorName">Creator: —</span>
                  <span id="afExportDuration">Duration: 00:00</span>
                </div>
              </div>
            </div>

            <div class="af-export-section-title">
              <span>Export Configuration</span>
            </div>

            <div class="af-export-specs-grid">
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">Format &amp; Codecs</span>
                <span class="af-export-spec-val">MP4 (H.264 + AAC)</span>
              </div>
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">Aspect Ratio</span>
                <span class="af-export-spec-val">Original (9:16 / 16:9 Preserved)</span>
              </div>
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">Export Resolution</span>
                <select id="afExportResolutionSelect" class="af-export-select" style="padding:5px 8px;margin-top:3px;font-size:0.82rem;">
                  <option value="720p" selected>720p HD (Default)</option>
                  <option value="1080p">1080p Full HD</option>
                </select>
              </div>
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">AFRISTORY Branding</span>
                <span class="af-export-spec-val is-gold">Mandatory • afristory.live</span>
              </div>
            </div>

            <div class="af-export-toggle-row" id="afExportIntroRow" style="display:none;">
              <div class="af-export-toggle-info">
                <strong>Branded AFRISTORY Opening (2.5s)</strong>
                <span>Administrator control: prepend official AFRISTORY title intro</span>
              </div>
              <input type="checkbox" id="afExportIntroToggle" style="width:18px;height:18px;accent-color:#d4af37;cursor:pointer;" />
            </div>

            <button type="button" class="af-export-primary-btn" id="afExportStartBtn" disabled>
              EXPORT EPISODE
            </button>

            <!-- PROCESSING STATUS -->
            <div class="af-export-progress-box" id="afExportProgressBox">
              <div class="af-export-status-line">
                <span id="afExportStatusLabel">Export preparation</span>
                <span id="afExportStatusPct"></span>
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

            <!-- OPTION A & OPTION B DELIVERY -->
            <div class="af-export-delivery-box" id="afExportDeliveryBox">
              <strong style="font-size:0.86rem;color:#a7f3d0;">Genuine Branded MP4 Ready</strong>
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
          </div>
        </div>

        <!-- EXPORT ACTIVITY MANAGEMENT -->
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

  function renderPreviewCanvas() {
    const canvas = document.getElementById('afExportPreviewCanvas');
    const video = document.getElementById('afExportPreviewVideo');
    const hint = document.getElementById('afExportPreviewHint');
    if (!canvas || !video) return;

    const ep = state.currentEpisode;
    const mode = state.previewMode;

    if (mode === 'original') {
      canvas.style.display = 'none';
      video.style.display = 'block';
      if (hint) hint.textContent = 'Original source episode preview (unbranded).';
      return;
    }

    video.pause();
    video.style.display = 'none';
    canvas.style.display = 'block';

    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;

    if (mode === 'intro') {
      renderBrandedIntroFrame(ctx, w, h, 0.5, ep);
      if (hint) hint.textContent = 'Optional 2.5s AFRISTORY branded opening card.';
      return;
    }

    if (mode === 'outro') {
      renderBrandedEndScreenFrame(ctx, w, h, 1);
      if (hint) hint.textContent = 'Mandatory 3.5s AFRISTORY branded end screen included on all exports.';
      return;
    }

    ctx.fillStyle = '#050811';
    ctx.fillRect(0, 0, w, h);

    const imgEl = document.getElementById('afExportEpThumb');
    try {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        ctx.drawImage(video, 0, 0, w, h);
      } else if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
        ctx.drawImage(imgEl, 0, 0, w, h);
      }
    } catch (_) {
      // Fallback safely if remote thumbnail lacks CORS headers
    }

    renderMainVideoOverlays(ctx, w, h, 1.5, ep);
    if (hint) hint.textContent = 'Live preview showing permanent AFRISTORY watermark & episode card.';
  }

  function populateEpisodeUI(episode, permissions) {
    state.currentEpisode = episode;
    state.permissions = permissions || { role: 'creator', canToggleIntro: false };

    const seriesTitleEl = document.getElementById('afExportSeriesTitle');
    const epTitleEl = document.getElementById('afExportEpisodeTitle');
    const epNumEl = document.getElementById('afExportEpNumber');
    const creatorEl = document.getElementById('afExportCreatorName');
    const durationEl = document.getElementById('afExportDuration');
    const thumbEl = document.getElementById('afExportEpThumb');
    const roleBadge = document.getElementById('afExportRoleBadge');
    const introRow = document.getElementById('afExportIntroRow');
    const startBtn = document.getElementById('afExportStartBtn');
    const videoEl = document.getElementById('afExportPreviewVideo');

    const fallbackCreatorName = state.creatorProfile?.brandName || 'Authorized Creator';
    const seriesTitle = (episode.series && episode.series.title) || 'AFRISTORY Series';
    const creatorName = (episode.creator && episode.creator.name) || fallbackCreatorName;

    if (seriesTitleEl) seriesTitleEl.textContent = seriesTitle;
    if (epTitleEl) epTitleEl.textContent = episode.title || 'Untitled Episode';
    if (epNumEl) epNumEl.textContent = `Episode ${String(episode.episodeNumber || 1).padStart(2, '0')}`;
    if (creatorEl) creatorEl.textContent = `Creator: ${creatorName}`;
    if (durationEl) durationEl.textContent = `Duration: ${formatDuration(episode.duration)}`;
    if (roleBadge) roleBadge.textContent = `${String(state.permissions.role || 'creator').toUpperCase()} ACCESS`;

    if (thumbEl) {
      thumbEl.onload = () => renderPreviewCanvas();
      thumbEl.onerror = () => {
        thumbEl.removeAttribute('src');
        renderPreviewCanvas();
      };
      const thumbSrc = episode.thumbnailUrl || episode.series?.coverImage || '';
      if (thumbSrc) thumbEl.src = thumbSrc;
    }

    if (introRow) {
      introRow.style.display = state.permissions.canToggleIntro ? 'flex' : 'none';
    }

    const previewMediaUrl = episode.previewUrl || episode.mediaUrl || episode.videoUrl || '';
    if (videoEl && previewMediaUrl) {
      videoEl.src = previewMediaUrl.split('#')[0];
      videoEl.onloadeddata = () => {
        if (videoEl.videoHeight > videoEl.videoWidth) {
          const canvas = document.getElementById('afExportPreviewCanvas');
          if (canvas) {
            canvas.width = 405;
            canvas.height = 720;
          }
        }
        renderPreviewCanvas();
      };
    }

    if (startBtn) startBtn.disabled = false;
    resetExportFeedback();
    renderPreviewCanvas();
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
     9. EXPORT EXECUTION & DELIVERY HANDLERS
     ------------------------------------------------------------------------ */
  async function handleStartExport() {
    if (state.isProcessing || !state.currentEpisode) return;

    const ep = state.currentEpisode;
    const epId = ep.id || ep._id;
    const resSelect = document.getElementById('afExportResolutionSelect');
    const introToggle = document.getElementById('afExportIntroToggle');
    const startBtn = document.getElementById('afExportStartBtn');

    state.resolution = resSelect ? resSelect.value : '720p';
    state.includeIntro = Boolean(state.permissions.canToggleIntro && introToggle && introToggle.checked);
    state.isProcessing = true;
    state.abortController = new AbortController();

    resetExportFeedback();
    if (startBtn) startBtn.disabled = true;
    updateProgressUI({ stage: 'prep', label: 'Export preparation', percent: null });

    let sessionId = null;
    const startedAt = Date.now();

    try {
      const authRes = await apiRequest('/api/export/authorize', {
        method: 'POST',
        body: JSON.stringify({
          episodeId: epId,
          resolution: state.resolution,
          includeIntro: state.includeIntro
        })
      });

      sessionId = authRes.exportSessionId;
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
          includeIntro: state.includeIntro,
          sourceUrl,
          fallbackStreamUrl,
          signal: state.abortController.signal
        },
        updateProgressUI
      );

      await apiRequest('/api/export/complete', {
        method: 'POST',
        body: JSON.stringify({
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

      document.querySelectorAll('.af-export-step-item').forEach((el) => {
        el.classList.remove('is-active');
        el.classList.add('is-done');
      });
      const labelEl = document.getElementById('afExportStatusLabel');
      const pctEl = document.getElementById('afExportStatusPct');
      if (labelEl) labelEl.textContent = 'Export completed';
      if (pctEl) pctEl.textContent = '100%';

      const deliveryBox = document.getElementById('afExportDeliveryBox');
      if (deliveryBox) deliveryBox.classList.add('is-visible');

      loadExportHistory();
    } catch (err) {
      const isCancelled = err && err.name === 'AbortError';
      const msg = isCancelled
        ? 'Export was cancelled.'
        : (err && err.message) || 'Export failed due to an unexpected error.';

      if (sessionId) {
        await apiRequest('/api/export/complete', {
          method: 'POST',
          body: JSON.stringify({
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
      loadExportHistory();
    } finally {
      state.isProcessing = false;
      state.activeSessionId = null;
      state.abortController = null;
      if (startBtn) startBtn.disabled = false;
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
      shareNote.style.color = '#f3d066';
      shareNote.textContent = 'Direct file sharing is not supported on this browser. Click "Save Video to Device" to download the MP4 and upload it directly to TikTok or YouTube Shorts.';
    }
  }

  /* ------------------------------------------------------------------------
     10. EXPORT ACTIVITY HISTORY
     ------------------------------------------------------------------------ */
  async function loadExportHistory() {
    const tbody = document.getElementById('afExportHistoryBody');
    if (!tbody) return;

    try {
      const data = await apiRequest('/api/export/history');
      const logs = Array.isArray(data.logs) ? data.logs : [];
      if (logs.length === 0) {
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
    } catch (_) {
      tbody.innerHTML = '<tr><td colspan="5" style="color:#94a3b8;">Unable to load export history.</td></tr>';
    }
  }

  /* ------------------------------------------------------------------------
     11. CATALOG DROPDOWNS & EVENT BINDING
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
    if (closeBtn) {
      closeBtn.addEventListener('click', closeStudioModal);
    }

    document.querySelectorAll('.af-export-tab-btn[data-preview-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.af-export-tab-btn[data-preview-mode]').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        state.previewMode = btn.getAttribute('data-preview-mode');
        renderPreviewCanvas();
      });
    });

    const startBtn = document.getElementById('afExportStartBtn');
    if (startBtn) startBtn.addEventListener('click', handleStartExport);

    const retryBtn = document.getElementById('afExportRetryBtn');
    if (retryBtn) retryBtn.addEventListener('click', handleStartExport);

    const saveBtn = document.getElementById('afExportSaveBtn');
    if (saveBtn) saveBtn.addEventListener('click', handleSaveVideoToDevice);

    const shareBtn = document.getElementById('afExportShareBtn');
    if (shareBtn) shareBtn.addEventListener('click', handleShareVideo);

    const refreshHistoryBtn = document.getElementById('afExportRefreshHistoryBtn');
    if (refreshHistoryBtn) refreshHistoryBtn.addEventListener('click', loadExportHistory);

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
          refreshCatalogBtn.textContent = 'Sync Series';
        }
      });
    }

    const searchInput = document.getElementById('afCatalogSeriesSearch');
    const seriesSelect = document.getElementById('afCatalogSeriesSelect');
    const episodeSelect = document.getElementById('afCatalogEpisodeSelect');

    if (searchInput && seriesSelect) {
      searchInput.addEventListener('input', () => {
        const q = searchInput.value.trim().toLowerCase();
        const filtered = getActiveSeriesList().filter((s) =>
          String(s.title || '').toLowerCase().includes(q)
        );
        renderCatalogSeriesOptions(filtered);
      });
    }

    if (seriesSelect && episodeSelect) {
      seriesSelect.addEventListener('change', async () => {
        const seriesId = seriesSelect.value;
        const selectedSeries = getActiveSeriesList().find((s) => String(s._id || s.id) === String(seriesId));

        if (!seriesId || !selectedSeries) {
          episodeSelect.innerHTML = '<option value="">Choose a series first</option>';
          episodeSelect.disabled = true;
          return;
        }

        let episodes = Array.isArray(selectedSeries.episodes) ? selectedSeries.episodes : [];
        if (episodes.length === 0) {
          episodeSelect.disabled = true;
          episodeSelect.innerHTML = '<option value="">Loading episodes...</option>';
          try {
            const epRes = await apiRequest(`/api/series/${encodeURIComponent(seriesId)}/episodes?limit=100`);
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

        // Auto-select first episode when only one exists or when user switches series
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
    resetExportFeedback();
    const startBtn = document.getElementById('afExportStartBtn');
    if (startBtn) startBtn.disabled = true;

    try {
      const data = await apiRequest(`/api/export/episode/${encodeURIComponent(episodeId)}`);
      const episode = data.episode || data;
      const permissions = data.permissions || {
        role: state.studioMode === 'admin' ? 'admin' : 'creator',
        canToggleIntro: state.studioMode === 'admin'
      };
      populateEpisodeUI(episode, permissions);
    } catch (err) {
      showAlert('error', err.message || 'Unable to load episode for export.', false);
    }
  }

  function closeStudioModal() {
    if (state.abortController) {
      state.abortController.abort();
    }
    cleanupOutputBlob();
    const overlay = document.getElementById('afExportModalOverlay');
    if (overlay) overlay.classList.remove('is-open');
    state.isOpen = false;
  }

  global.addEventListener('beforeunload', () => {
    if (state.abortController) state.abortController.abort();
    cleanupOutputBlob();
  });

  /* ------------------------------------------------------------------------
     12. PUBLIC API & AUTOMATIC app.html INTEGRATION
     ------------------------------------------------------------------------ */
  const ExportStudioAPI = {
    async open(episodeId) {
      ensureStudioStyles();
      state.studioMode = 'creator';

      let overlay = document.getElementById('afExportModalOverlay');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'afExportModalOverlay';
        overlay.className = 'af-export-modal-overlay';
        overlay.innerHTML = buildStudioMarkup({
          isInline: false,
          showCatalogSelector: true,
          catalogMode: 'creator'
        });
        overlay.addEventListener('click', (e) => {
          if (e.target === overlay) closeStudioModal();
        });
        document.body.appendChild(overlay);
        bindStudioEvents();
      }

      overlay.classList.add('is-open');
      state.isOpen = true;
      loadExportHistory();

      if (episodeId) {
        await loadEpisodeIntoStudio(episodeId);
      }

      // Populate creator series & episode selector in the modal
      try {
        const { series } = await fetchCreatorCatalog();
        const preselectSeriesId = state.currentEpisode?.series?.id || state.currentEpisode?.series?._id || (series[0]?._id || series[0]?.id || null);
        renderCatalogSeriesOptions(series, preselectSeriesId);
      } catch (err) {
        if (!episodeId) {
          showAlert('error', err.message || 'Could not load your creator series.', false);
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
      container.innerHTML = buildStudioMarkup({
        isInline: true,
        showCatalogSelector: true,
        catalogMode: 'creator'
      });
      bindStudioEvents();
      loadExportHistory();

      if (Array.isArray(preloadedSeriesList) && preloadedSeriesList.length > 0) {
        state.creatorSeriesList = preloadedSeriesList;
        renderCatalogSeriesOptions(preloadedSeriesList, preloadedSeriesList[0]._id || preloadedSeriesList[0].id);
      } else {
        try {
          const { series } = await fetchCreatorCatalog();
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
      container.innerHTML = buildStudioMarkup({
        isInline: true,
        showCatalogSelector: true,
        catalogMode: 'admin'
      });
      bindStudioEvents();
      loadExportHistory();

      if (Array.isArray(preloadedSeriesList) && preloadedSeriesList.length > 0) {
        state.adminSeriesList = preloadedSeriesList;
        renderCatalogSeriesOptions(preloadedSeriesList);
      } else {
        try {
          const data = await apiRequest('/api/export/admin/catalog');
          state.adminSeriesList = Array.isArray(data.series) ? data.series : [];
          renderCatalogSeriesOptions(state.adminSeriesList);
        } catch (err) {
          showAlert('error', err.message || 'Failed to load published series catalog.', false);
        }
      }
    },

    getCreatorCatalog: fetchCreatorCatalog,
    close: closeStudioModal
  };

  global.AfristoryExportStudio = ExportStudioAPI;
  global.AfriStoryExportStudio = ExportStudioAPI;

  // Automatic DOM hooks so app.html works out of the box once linked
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
