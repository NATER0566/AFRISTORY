/* ==========================================================================
   AFRISTORY CREATOR EXPORT STUDIO — BROWSER-SIDE BRANDED MP4 ENGINE
   Architecture: HTML5 Canvas + WebCodecs (H.264 + AAC) + mp4-muxer
   Zero Server Rendering • Zero Duplicate Storage • Mandatory AFRISTORY Branding
   ========================================================================== */

(function (global) {
  'use strict';

  const MP4_MUXER_CDN = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js';
  const EXPORT_CSS_HREF = '/css/export-studio.css';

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
    previewRafId: null,
    previewAnimStart: 0,
    currentEpisode: null,
    permissions: { role: 'creator', canToggleIntro: true },
    resolution: '1080p',
    orientationMode: 'auto', // 'auto' | 'portrait' | 'landscape'
    includeIntro: true,
    previewMode: 'branded', // 'branded' | 'original' | 'intro' | 'outro'
    aiHighlights: [],
    selectedHighlightIdx: -1,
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
     0. LINK EXTERNAL STYLESHEET (AVOIDS CONFLICTING INLINE OVERRIDES)
     ------------------------------------------------------------------------ */
  function ensureStudioStyles() {
    const existingLink = document.querySelector(`link[href*="${EXPORT_CSS_HREF}"]`);
    if (!existingLink) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `${EXPORT_CSS_HREF}?v=202612`;
      document.head.appendChild(link);
    }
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

  function easeOutCubic(t) {
    const x = Math.min(1, Math.max(0, t));
    return 1 - Math.pow(1 - x, 3);
  }

  function easeInOutQuad(t) {
    const x = Math.min(1, Math.max(0, t));
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  }

  /* ------------------------------------------------------------------------
     2. CREATOR & ADMIN CATALOG LOADERS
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
    } catch (_) {
      // Fallback to standard creator profile + series + episodes endpoints
    }

    const creatorProfile = await apiRequest('/api/creators/me/profile');
    const creator = creatorProfile?.creator || creatorProfile;
    if (!creator || !creator._id) {
      throw new Error('Creator profile not found. Complete creator onboarding to export episodes.');
    }

    state.creatorProfile = creator;

    const seriesRes = await apiRequest(`/api/creators/${encodeURIComponent(creator._id)}/series?limit=100`);
    const rawSeriesList = Array.isArray(seriesRes?.series) ? seriesRes.series : [];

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
          bitrate: width * height >= 1920 * 1080 ? 5_500_000 : 3_000_000,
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
     4. RESOLUTION, ORIENTATION & ZERO-STRETCH FRAMING CALCULATOR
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

  function drawMediaFitted(ctx, media, srcW, srcH, dstW, dstH) {
    if (!media || !srcW || !srcH) return;
    const srcAspect = srcW / srcH;
    const dstAspect = dstW / dstH;

    // Exact or near-exact aspect ratio match -> crisp full-bleed draw
    if (Math.abs(srcAspect - dstAspect) < 0.02) {
      ctx.drawImage(media, 0, 0, dstW, dstH);
      return;
    }

    // Mismatched orientation (e.g., 16:9 source exported to 9:16 portrait or vice versa):
    // Draw dimmed ambient fill background + sharp centered full-frame foreground (zero crop, zero stretch)
    ctx.save();
    const coverScale = Math.max(dstW / srcW, dstH / srcH);
    const bgW = srcW * coverScale;
    const bgH = srcH * coverScale;
    ctx.filter = 'blur(22px) brightness(0.32)';
    ctx.drawImage(media, (dstW - bgW) * 0.5, (dstH - bgH) * 0.5, bgW, bgH);
    ctx.restore();

    const containScale = Math.min(dstW / srcW, dstH / srcH);
    const fgW = srcW * containScale;
    const fgH = srcH * containScale;
    const fgX = (dstW - fgW) * 0.5;
    const fgY = (dstH - fgH) * 0.5;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 24;
    ctx.drawImage(media, fgX, fgY, fgW, fgH);
    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     5. AFRISTORY SMOOTH ANIMATED MOTION GRAPHICS & SAFE-AREA WATERMARK
     ------------------------------------------------------------------------ */
  function drawAfristoryEmblem(ctx, cx, cy, radius, ringProgress = 1) {
    ctx.save();
    const grad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    grad.addColorStop(0, '#ffe89e');
    grad.addColorStop(0.5, '#d4af37');
    grad.addColorStop(1, '#9c7a1c');

    // Subtle ambient gold glow
    ctx.shadowColor = 'rgba(212, 175, 55, 0.42)';
    ctx.shadowBlur = Math.max(8, radius * 0.35);

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#070c17';
    ctx.fill();

    // Animated gold ring stroke
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(
      cx,
      cy,
      radius,
      -Math.PI * 0.5,
      -Math.PI * 0.5 + Math.PI * 2 * Math.min(1, Math.max(0, ringProgress))
    );
    ctx.lineWidth = Math.max(2, radius * 0.12);
    ctx.strokeStyle = grad;
    ctx.stroke();

    ctx.fillStyle = grad;
    ctx.font = `900 ${Math.round(radius * 1.15)}px 'Space Grotesk', Inter, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('A', cx, cy + radius * 0.05);
    ctx.restore();
  }

  function renderBrandedIntroFrame(ctx, w, h, progress01, episode) {
    ctx.save();
    const p = Math.min(1, Math.max(0, progress01));
    const unit = Math.min(w, h);

    // 1. Deep Navy & Obsidian Radial Backdrop
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, unit * 0.04, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
    bg.addColorStop(0, '#13203d');
    bg.addColorStop(0.58, '#070c17');
    bg.addColorStop(1, '#03050a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 2. Subtle Diagonal Gold Shimmer Sweep
    const sweepX = -w * 0.3 + w * 1.6 * easeInOutQuad(p);
    const shimmer = ctx.createLinearGradient(sweepX - w * 0.25, 0, sweepX + w * 0.25, h);
    shimmer.addColorStop(0, 'rgba(212, 175, 55, 0)');
    shimmer.addColorStop(0.5, 'rgba(243, 208, 102, 0.09)');
    shimmer.addColorStop(1, 'rgba(212, 175, 55, 0)');
    ctx.fillStyle = shimmer;
    ctx.fillRect(0, 0, w, h);

    // 3. Gold Framing Border
    const pad = Math.round(unit * 0.045);
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.36)';
    ctx.lineWidth = Math.max(2, Math.round(unit * 0.003));
    ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

    // Smooth entry and exit cross-fade
    const masterAlpha = p < 0.16
      ? easeOutCubic(p / 0.16)
      : p > 0.84
        ? Math.max(0, 1 - easeInOutQuad((p - 0.84) / 0.16))
        : 1;
    ctx.globalAlpha = masterAlpha;

    // 4. Emblem Scale & Ring Draw Animation
    const emblemEase = easeOutCubic(Math.min(1, p / 0.32));
    const emblemScale = 0.82 + 0.18 * emblemEase;
    ctx.save();
    ctx.translate(w * 0.5, h * 0.37);
    ctx.scale(emblemScale, emblemScale);
    drawAfristoryEmblem(ctx, 0, 0, unit * 0.088, Math.min(1, p / 0.38));
    ctx.restore();

    // 5. Staggered Title Slide-Up
    const titleEase = easeOutCubic(Math.min(1, Math.max(0, (p - 0.1) / 0.28)));
    const titleOffsetY = (1 - titleEase) * unit * 0.028;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = `900 ${Math.round(unit * 0.072)}px 'Space Grotesk', Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_NAME, w * 0.5, h * 0.52 + titleOffsetY);

    // Expanding Gold Divider Line
    const lineHalfW = w * 0.16 * easeOutCubic(Math.min(1, Math.max(0, (p - 0.18) / 0.26)));
    ctx.strokeStyle = 'rgba(243, 208, 102, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w * 0.5 - lineHalfW, h * 0.575);
    ctx.lineTo(w * 0.5 + lineHalfW, h * 0.575);
    ctx.stroke();

    // Tagline Reveal
    const tagEase = easeOutCubic(Math.min(1, Math.max(0, (p - 0.22) / 0.28)));
    ctx.save();
    ctx.globalAlpha = masterAlpha * tagEase;
    ctx.fillStyle = '#f3d066';
    ctx.font = `700 ${Math.round(unit * 0.023)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_TAGLINE, w * 0.5, h * 0.625 + (1 - tagEase) * 10);
    ctx.restore();

    // Series & Episode Pill
    if (episode && episode.series && episode.series.title) {
      const epEase = easeOutCubic(Math.min(1, Math.max(0, (p - 0.3) / 0.28)));
      ctx.save();
      ctx.globalAlpha = masterAlpha * epEase;
      ctx.fillStyle = 'rgba(248, 250, 252, 0.88)';
      ctx.font = `600 ${Math.round(unit * 0.022)}px Inter, Arial, sans-serif`;
      const epLine = `${episode.series.title.toUpperCase()}  •  EPISODE ${String(episode.episodeNumber || 1).padStart(2, '0')}`;
      ctx.fillText(epLine, w * 0.5, h * 0.71 + (1 - epEase) * 8);
      ctx.restore();
    }

    ctx.restore();
  }

  function renderMainVideoOverlays(ctx, w, h, currentSec, episode) {
    ctx.save();
    const unit = Math.min(w, h);
    // Safe-zone inset (4% of short edge so social UI edges never clip watermark)
    const margin = Math.max(14, Math.round(unit * 0.04));

    // A. Permanent Non-Intrusive Top-Right AFRISTORY Watermark
    const wmFontSize = Math.max(12, Math.round(unit * 0.023));
    const subFontSize = Math.max(9, Math.round(unit * 0.0155));
    const pillH = wmFontSize + subFontSize + 12;
    const pillW = Math.round(wmFontSize * 7.5);
    const pillX = w - margin - pillW;
    const pillY = margin;

    ctx.globalAlpha = 0.84;
    ctx.fillStyle = 'rgba(6, 10, 18, 0.58)';
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 9);
    ctx.fill();

    ctx.strokeStyle = 'rgba(243, 208, 102, 0.45)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    drawAfristoryEmblem(ctx, pillX + pillH * 0.45, pillY + pillH * 0.5, pillH * 0.3, 1);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(248, 250, 252, 0.95)';
    ctx.font = `800 ${wmFontSize}px 'Space Grotesk', Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_NAME, pillX + pillH * 0.86, pillY + 5);

    ctx.fillStyle = 'rgba(243, 208, 102, 0.94)';
    ctx.font = `600 ${subFontSize}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_DOMAIN, pillX + pillH * 0.86, pillY + 5 + wmFontSize + 2);

    // B. Animated Episode Identification Lower-Third (First 5.5s, kept above bottom social safe zone)
    if (episode && currentSec <= EPISODE_BADGE_SEC) {
      const enterT = Math.min(1, currentSec / 0.55);
      const exitT = currentSec > EPISODE_BADGE_SEC - 0.75
        ? Math.max(0, (EPISODE_BADGE_SEC - currentSec) / 0.75)
        : 1;
      const anim = currentSec < 0.55 ? easeOutCubic(enterT) : easeInOutQuad(exitT);

      ctx.globalAlpha = anim;
      const boxH = Math.round(unit * 0.108);
      const boxW = Math.min(w - margin * 2, Math.round(w * 0.78));
      const slideX = (1 - anim) * -24;
      const boxX = margin + slideX;
      // Extra bottom clearance for TikTok/Reels/Shorts caption safe area on portrait videos
      const bottomSafe = h > w ? Math.round(h * 0.085) : margin;
      const boxY = h - bottomSafe - boxH;

      const cardGrad = ctx.createLinearGradient(boxX, boxY, boxX + boxW, boxY);
      cardGrad.addColorStop(0, 'rgba(6, 10, 18, 0.90)');
      cardGrad.addColorStop(0.84, 'rgba(12, 19, 34, 0.74)');
      cardGrad.addColorStop(1, 'rgba(12, 19, 34, 0)');

      ctx.fillStyle = cardGrad;
      ctx.fillRect(boxX, boxY, boxW, boxH);

      ctx.fillStyle = '#f3d066';
      ctx.fillRect(boxX, boxY, Math.max(4, Math.round(unit * 0.007)), boxH);

      const seriesLabel = (episode.series && episode.series.title ? episode.series.title : 'AFRISTORY ORIGINAL').toUpperCase();
      const epTitle = `EPISODE ${String(episode.episodeNumber || 1).padStart(2, '0')} — ${episode.title || 'Featured Episode'}`;

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f3d066';
      ctx.font = `700 ${Math.max(10, Math.round(unit * 0.02))}px Inter, Arial, sans-serif`;
      ctx.fillText(seriesLabel, boxX + 14, boxY + boxH * 0.34);

      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.max(12, Math.round(unit * 0.026))}px 'Space Grotesk', Inter, Arial, sans-serif`;
      ctx.fillText(epTitle, boxX + 14, boxY + boxH * 0.68);
    }

    ctx.restore();
  }

  function renderBrandedEndScreenFrame(ctx, w, h, progress01) {
    ctx.save();
    const p = Math.min(1, Math.max(0, progress01));
    const unit = Math.min(w, h);

    const bg = ctx.createRadialGradient(w * 0.5, h * 0.4, unit * 0.04, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
    bg.addColorStop(0, '#162547');
    bg.addColorStop(0.58, '#070c17');
    bg.addColorStop(1, '#03050a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle pulsing gold halo behind emblem
    const pulse = 1 + 0.06 * Math.sin(p * Math.PI * 2);
    const halo = ctx.createRadialGradient(w * 0.5, h * 0.31, 0, w * 0.5, h * 0.31, unit * 0.24 * pulse);
    halo.addColorStop(0, 'rgba(243, 208, 102, 0.22)');
    halo.addColorStop(1, 'rgba(243, 208, 102, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    const pad = Math.round(unit * 0.045);
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.42)';
    ctx.lineWidth = Math.max(2, Math.round(unit * 0.0035));
    ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

    const masterAlpha = p < 0.14 ? easeOutCubic(p / 0.14) : 1;
    ctx.globalAlpha = masterAlpha;

    // Emblem spring reveal
    const emblemEase = easeOutCubic(Math.min(1, p / 0.25));
    ctx.save();
    ctx.translate(w * 0.5, h * 0.30);
    ctx.scale(0.85 + 0.15 * emblemEase, 0.85 + 0.15 * emblemEase);
    drawAfristoryEmblem(ctx, 0, 0, unit * 0.088, Math.min(1, p / 0.3));
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const textEase = easeOutCubic(Math.min(1, Math.max(0, (p - 0.08) / 0.24)));
    ctx.fillStyle = '#ffffff';
    ctx.font = `900 ${Math.round(unit * 0.072)}px 'Space Grotesk', Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_NAME, w * 0.5, h * 0.45 + (1 - textEase) * 14);

    ctx.fillStyle = '#f3d066';
    ctx.font = `700 ${Math.round(unit * 0.023)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_TAGLINE, w * 0.5, h * 0.52 + (1 - textEase) * 10);

    // Expanding Gold Rule
    const ruleHalf = w * 0.16 * easeOutCubic(Math.min(1, Math.max(0, (p - 0.16) / 0.25)));
    ctx.strokeStyle = 'rgba(243, 208, 102, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w * 0.5 - ruleHalf, h * 0.58);
    ctx.lineTo(w * 0.5 + ruleHalf, h * 0.58);
    ctx.stroke();

    // CTA Reveal
    const ctaEase = easeOutCubic(Math.min(1, Math.max(0, (p - 0.22) / 0.25)));
    ctx.save();
    ctx.globalAlpha = masterAlpha * ctaEase;
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 ${Math.round(unit * 0.024)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_CTA, w * 0.5, h * 0.64);

    const pillW = Math.round(unit * 0.40);
    const pillH = Math.round(unit * 0.068);
    const pillX = (w - pillW) * 0.5;
    const pillY = h * 0.70 + (1 - ctaEase) * 10;

    const pillGrad = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY + pillH);
    pillGrad.addColorStop(0, '#ffe89e');
    pillGrad.addColorStop(0.5, '#d4af37');
    pillGrad.addColorStop(1, '#b58e22');

    ctx.shadowColor = 'rgba(212, 175, 55, 0.4)';
    ctx.shadowBlur = 18;
    ctx.fillStyle = pillGrad;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, pillH * 0.5);
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.fillStyle = '#05070d';
    ctx.font = `800 ${Math.round(unit * 0.03)}px 'Space Grotesk', Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_DOMAIN, w * 0.5, pillY + pillH * 0.52);
    ctx.restore();

    ctx.restore();
  }

  /* ------------------------------------------------------------------------
     6. AI HIGHLIGHT SCENE & PEAK MOMENT ANALYZER
     ------------------------------------------------------------------------ */
  async function analyzeVideoHighlights(videoEl) {
    const statusEl = document.getElementById('afExportAiStatus');
    const gridEl = document.getElementById('afExportAiCandidates');
    if (!videoEl || !videoEl.duration || !Number.isFinite(videoEl.duration) || videoEl.duration < 3) {
      if (statusEl) statusEl.textContent = 'Load an episode video to scan peak dramatic scenes & timestamps.';
      return;
    }

    if (statusEl) statusEl.textContent = 'AI Scene Analyzer scanning dramatic motion & framing peaks...';
    if (gridEl) gridEl.innerHTML = '';

    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = 160;
    sampleCanvas.height = 90;
    const sCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

    const duration = videoEl.duration;
    const sampleCount = Math.min(12, Math.max(6, Math.floor(duration / 4)));
    const step = duration / (sampleCount + 1);
    const wasPaused = videoEl.paused;
    const origTime = videoEl.currentTime;
    videoEl.pause();

    const samples = [];
    let prevData = null;

    try {
      for (let i = 1; i <= sampleCount; i++) {
        const t = Math.min(duration - 0.2, i * step);
        await seekVideoElement(videoEl, t);
        sCtx.drawImage(videoEl, 0, 0, 160, 90);
        const frame = sCtx.getImageData(0, 0, 160, 90).data;

        let lumaSum = 0;
        let lumaSqSum = 0;
        let motionSum = 0;
        const pixels = 160 * 90;

        for (let p = 0; p < frame.length; p += 4) {
          const luma = 0.299 * frame[p] + 0.587 * frame[p + 1] + 0.114 * frame[p + 2];
          lumaSum += luma;
          lumaSqSum += luma * luma;
          if (prevData) {
            motionSum += Math.abs(luma - prevData[p >> 2]);
          }
        }

        const currentLumaArr = new Float32Array(pixels);
        for (let p = 0; p < frame.length; p += 4) {
          currentLumaArr[p >> 2] = 0.299 * frame[p] + 0.587 * frame[p + 1] + 0.114 * frame[p + 2];
        }
        prevData = currentLumaArr;

        const meanLuma = lumaSum / pixels;
        const contrast = Math.sqrt(Math.max(0, lumaSqSum / pixels - meanLuma * meanLuma));
        const motion = motionSum / pixels;
        // Penalize pure black fades; reward rich contrast + dramatic scene transitions
        const brightnessPenalty = meanLuma < 18 || meanLuma > 240 ? 0.35 : 1;
        const score = Math.round((contrast * 1.15 + motion * 1.6) * brightnessPenalty);

        samples.push({
          timeSec: t,
          score,
          dataUrl: sampleCanvas.toDataURL('image/jpeg', 0.72)
        });
      }

      const topScenes = [...samples]
        .sort((a, b) => b.score - a.score)
        .slice(0, 4)
        .sort((a, b) => a.timeSec - b.timeSec);

      state.aiHighlights = topScenes;
      state.selectedHighlightIdx = 0;

      if (statusEl && topScenes.length > 0) {
        const best = [...topScenes].sort((a, b) => b.score - a.score)[0];
        statusEl.innerHTML = `<strong>AI Hook Detected at ${formatDuration(best.timeSec)}</strong> — Tap any scene below to preview framing &amp; watermark placement:`;
      }

      if (gridEl) {
        gridEl.innerHTML = topScenes.map((scene, idx) => `
          <button type="button" class="af-export-candidate-card ${idx === 0 ? 'is-selected' : ''}" data-ai-scene-idx="${idx}" title="Jump to ${formatDuration(scene.timeSec)}">
            <img src="${scene.dataUrl}" alt="Scene ${formatDuration(scene.timeSec)}" />
            <span style="position:absolute;bottom:4px;left:4px;background:rgba(6,10,18,0.86);color:#f3d066;font-size:10px;font-weight:800;padding:1px 5px;border-radius:4px;">
              ${formatDuration(scene.timeSec)}
            </span>
          </button>
        `).join('');

        gridEl.querySelectorAll('[data-ai-scene-idx]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const idx = Number(btn.getAttribute('data-ai-scene-idx'));
            const chosen = state.aiHighlights[idx];
            if (!chosen) return;
            state.selectedHighlightIdx = idx;
            gridEl.querySelectorAll('.af-export-candidate-card').forEach((c) => c.classList.remove('is-selected'));
            btn.classList.add('is-selected');
            await seekVideoElement(videoEl, chosen.timeSec).catch(() => {});
            renderPreviewCanvas();
          });
        });
      }

      await seekVideoElement(videoEl, topScenes[0]?.timeSec || origTime).catch(() => {});
      if (!wasPaused) videoEl.play().catch(() => {});
      renderPreviewCanvas();
    } catch (_) {
      if (statusEl) statusEl.textContent = 'AI Highlight Scanner ready (preview video loaded).';
    } finally {
      sampleCanvas.width = 0;
      sampleCanvas.height = 0;
    }
  }

  /* ------------------------------------------------------------------------
     7. SOURCE VIDEO LOADER & AUDIO EXTRACTOR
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
     8. CORE MP4 ENCODING PIPELINE (ZERO TEMP FILE LEAKS)
     ------------------------------------------------------------------------ */
  async function runBrandedMp4Export(episode, options, onProgress) {
    const signal = options.signal;
    const includeIntro = Boolean(options.includeIntro);
    const resolutionPreset = options.resolution || '1080p';
    const orientationMode = options.orientationMode || 'auto';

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

    const canvas = document.createElement('canvas');
    let videoEncoder = null;
    let audioEncoder = null;

    try {
      await new Promise((resolve, reject) => {
        videoEl.onloadedmetadata = () => resolve();
        videoEl.onerror = () => reject(new Error('Unsupported video format or corrupted source file.'));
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
        bitrate: dims.width * dims.height >= 1920 * 1080 ? 5_500_000 : 3_000_000,
        framerate: TARGET_FPS
      });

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

      // Encode Audio Track (aligned with intro silence offset so lip-sync stays exact)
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
        audioEncoder = null;
      }

      // Encode Video Frames with Smooth Animated Intro/Outro & Permanent AFRISTORY Watermark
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
          drawMediaFitted(
            ctx,
            videoEl,
            videoEl.videoWidth,
            videoEl.videoHeight,
            dims.width,
            dims.height
          );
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
        throw new Error('Insufficient device memory to finish encoding. Try closing background tabs or switching to 720p resolution.');
      }
      throw err;
    } finally {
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
     9. UI RENDERING & LIVE ANIMATED PREVIEW
     ------------------------------------------------------------------------ */
  function buildStudioMarkup({ isInline = false, showCatalogSelector = true, catalogMode = 'creator' } = {}) {
    const isAdmin = catalogMode === 'admin';
    const seriesLabel = isAdmin ? 'Select Published Series' : 'Select Your Series';
    const episodeLabel = isAdmin ? 'Select Published Episode' : 'Select Episode to Export';

    return `
      <div class="${isInline ? 'af-export-studio-inline' : 'af-export-studio-shell'}" id="afExportStudioRoot">
        <div class="af-export-header">
          <div class="af-export-brand-group">
            <div class="af-export-badge-icon">A</div>
            <div class="af-export-header-divider"></div>
            <div class="af-export-title-wrap">
              <div class="af-export-title-row">
                <h2>AFRISTORY</h2>
                <span class="af-export-studio-tag">EXPORT STUDIO</span>
              </div>
              <p>CREATOR EXPORT • MP4 VIDEO • AFRISTORY.LIVE</p>
            </div>
          </div>
          <div class="af-export-header-actions">
            ${showCatalogSelector ? '<button type="button" class="af-export-sync-btn" id="afCatalogRefreshBtn">↻ Sync</button>' : ''}
            ${isInline ? '' : '<button type="button" class="af-export-close-btn" id="afExportCloseBtn" aria-label="Close Export Studio">&times;</button>'}
          </div>
        </div>

        ${showCatalogSelector ? `
        <div class="af-export-admin-selector" id="afExportCatalogSelector">
          <div class="af-export-field">
            <label for="afCatalogSeriesSearch">Search Series</label>
            <input type="search" id="afCatalogSeriesSearch" class="af-export-input" placeholder="Search series title..." />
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
          <!-- LEFT COLUMN: SERIES & EPISODE DETAILS + BRANDED PREVIEW -->
          <div class="af-export-panel">
            <div class="af-export-section-title">
              <span>Series &amp; Episode Details</span>
              <span id="afExportRoleBadge" style="font-size:0.68rem;color:#9fb0c7;">CREATOR ACCESS</span>
            </div>

            <div class="af-export-ep-card">
              <div class="af-export-poster-wrap">
                <img id="afExportEpThumb" class="af-export-ep-thumb" crossorigin="anonymous" src="" alt="Episode poster" />
                <span class="af-export-poster-brand">AFRISTORY</span>
                <span class="af-export-poster-ep-badge" id="afExportPosterBadge">EP 01</span>
              </div>
              <div class="af-export-ep-meta">
                <span class="af-export-ep-series" id="afExportSeriesTitle">AFRISTORY ORIGINAL</span>
                <h3 class="af-export-ep-title" id="afExportEpisodeTitle">Select an episode</h3>
                <div class="af-export-ep-divider"></div>
                <div class="af-export-ep-sub">
                  <span id="afExportEpNumber">Episode —</span>
                  <span id="afExportDuration">⏱ 00:00</span>
                  <span id="afExportCreatorName">Creator: —</span>
                </div>
                <p class="af-export-ep-synopsis" id="afExportEpSynopsis">
                  Select a series and episode to preview AFRISTORY watermark safe-area placement, animated brand cards, and AI highlight scenes.
                </p>
              </div>
            </div>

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
              <span>Zero temp files stored</span>
            </div>
          </div>

          <!-- RIGHT COLUMN: EXPORT OPTIONS, AI SCENE HIGHLIGHTS & ACTION -->
          <div class="af-export-panel">
            <div class="af-export-section-title">
              <span>Export Options</span>
              <span class="af-export-recommended-pill">★ Recommended: 1080p Full HD</span>
            </div>

            <div class="af-export-specs-grid">
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">Export Resolution</span>
                <select id="afExportResolutionSelect" class="af-export-select" style="height:34px;padding:4px 8px;margin-top:4px;font-size:0.8rem;">
                  <option value="1080p" selected>1080p Full HD (Recommended)</option>
                  <option value="720p">720p HD (Fast Mobile)</option>
                </select>
              </div>
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">Orientation &amp; Framing</span>
                <select id="afExportOrientationSelect" class="af-export-select" style="height:34px;padding:4px 8px;margin-top:4px;font-size:0.8rem;">
                  <option value="auto" selected>Auto-Match Source (9:16 / 16:9)</option>
                  <option value="portrait">Vertical Portrait (9:16)</option>
                  <option value="landscape">Widescreen Landscape (16:9)</option>
                </select>
              </div>
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">Format &amp; Codecs</span>
                <span class="af-export-spec-val">MP4 (H.264 + AAC)</span>
              </div>
              <div class="af-export-spec-item">
                <span class="af-export-spec-label">AFRISTORY Watermark</span>
                <span class="af-export-spec-val is-gold">Safe-Corner • afristory.live</span>
              </div>
            </div>

            <div class="af-export-toggle-row" id="afExportIntroRow">
              <div class="af-export-toggle-info">
                <strong>Animated AFRISTORY Opening (2.5s)</strong>
                <span>Include cinematic brand title card before episode starts</span>
              </div>
              <label class="af-export-switch" aria-label="Toggle Opening Card">
                <input type="checkbox" id="afExportIntroToggle" checked />
                <span class="af-export-switch-slider"></span>
              </label>
            </div>

            <!-- AI HIGHLIGHT SCENE DETECTOR -->
            <div class="af-export-ai-box">
              <div id="afExportAiStatus">AI Scene Analyzer scans peak visual drama &amp; hook frames automatically.</div>
              <div class="af-export-candidates" id="afExportAiCandidates" style="margin-top:8px;"></div>
            </div>

            <div class="af-export-ready-card">
              <div class="af-export-ready-left">
                <span class="af-export-ready-check">✓</span>
                <div>
                  <strong style="display:block;font-size:0.84rem;color:#ffffff;">Export Ready</strong>
                  <span id="afExportReadySpecText" style="font-size:0.74rem;color:#9fb0c7;">1080p MP4 • Permanent Watermark + End Screen</span>
                </div>
              </div>
              <span style="font-size:0.74rem;font-weight:700;color:#f3d066;">H.264 / AAC</span>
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

            <!-- DELIVERY ACTIONS -->
            <div class="af-export-delivery-box" id="afExportDeliveryBox">
              <strong style="font-size:0.86rem;color:#bbf7d0;">Genuine Branded MP4 Ready</strong>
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

            ${isInline ? '' : `
            <button type="button" class="af-export-secondary-close-btn" id="afExportBottomCloseBtn">
              Close Export Studio
            </button>
            `}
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

  function stopPreviewLoop() {
    if (state.previewRafId) {
      cancelAnimationFrame(state.previewRafId);
      state.previewRafId = null;
    }
  }

  function syncPreviewCanvasAspect() {
    const canvas = document.getElementById('afExportPreviewCanvas');
    const video = document.getElementById('afExportPreviewVideo');
    if (!canvas) return;

    const mode = state.orientationMode;
    const isPortraitSource = video && video.videoHeight > video.videoWidth;

    if (mode === 'portrait' || (mode === 'auto' && isPortraitSource)) {
      canvas.width = 405;
      canvas.height = 720;
    } else {
      canvas.width = 960;
      canvas.height = 540;
    }
  }

  function renderPreviewCanvas() {
    stopPreviewLoop();
    const canvas = document.getElementById('afExportPreviewCanvas');
    const video = document.getElementById('afExportPreviewVideo');
    const hint = document.getElementById('afExportPreviewHint');
    if (!canvas || !video) return;

    syncPreviewCanvasAspect();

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
      state.previewAnimStart = performance.now();
      const tickIntro = (now) => {
        if (!state.isOpen || state.previewMode !== 'intro') return;
        const elapsed = ((now - state.previewAnimStart) / 1000) % INTRO_DURATION_SEC;
        renderBrandedIntroFrame(ctx, w, h, elapsed / INTRO_DURATION_SEC, ep);
        state.previewRafId = requestAnimationFrame(tickIntro);
      };
      state.previewRafId = requestAnimationFrame(tickIntro);
      if (hint) hint.textContent = 'Live animated 2.5s AFRISTORY opening card.';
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
      if (hint) hint.textContent = 'Live animated 3.5s AFRISTORY end screen included on all exports.';
      return;
    }

    ctx.fillStyle = '#050811';
    ctx.fillRect(0, 0, w, h);

    const imgEl = document.getElementById('afExportEpThumb');
    try {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        drawMediaFitted(ctx, video, video.videoWidth, video.videoHeight, w, h);
      } else if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
        drawMediaFitted(ctx, imgEl, imgEl.naturalWidth, imgEl.naturalHeight, w, h);
      }
    } catch (_) {}

    renderMainVideoOverlays(ctx, w, h, 1.5, ep);
    if (hint) hint.textContent = 'Live preview showing safe-corner AFRISTORY watermark & episode lower-third.';
  }

  function populateEpisodeUI(episode, permissions) {
    state.currentEpisode = episode;
    state.permissions = Object.assign({ role: 'creator', canToggleIntro: true }, permissions || {});

    const seriesTitleEl = document.getElementById('afExportSeriesTitle');
    const epTitleEl = document.getElementById('afExportEpisodeTitle');
    const epNumEl = document.getElementById('afExportEpNumber');
    const posterBadgeEl = document.getElementById('afExportPosterBadge');
    const creatorEl = document.getElementById('afExportCreatorName');
    const durationEl = document.getElementById('afExportDuration');
    const synopsisEl = document.getElementById('afExportEpSynopsis');
    const thumbEl = document.getElementById('afExportEpThumb');
    const roleBadge = document.getElementById('afExportRoleBadge');
    const startBtn = document.getElementById('afExportStartBtn');
    const videoEl = document.getElementById('afExportPreviewVideo');

    const fallbackCreatorName = state.creatorProfile?.brandName || 'Authorized Creator';
    const seriesTitle = (episode.series && episode.series.title) || 'AFRISTORY ORIGINAL';
    const creatorName = (episode.creator && episode.creator.name) || fallbackCreatorName;
    const epNumPadded = String(episode.episodeNumber || 1).padStart(2, '0');

    if (seriesTitleEl) seriesTitleEl.textContent = seriesTitle;
    if (epTitleEl) epTitleEl.textContent = episode.title || 'Untitled Episode';
    if (epNumEl) epNumEl.textContent = `Episode ${epNumPadded}`;
    if (posterBadgeEl) posterBadgeEl.textContent = `EP ${epNumPadded}`;
    if (creatorEl) creatorEl.textContent = `Creator: ${creatorName}`;
    if (durationEl) durationEl.textContent = `⏱ ${formatDuration(episode.duration)}`;
    if (synopsisEl) {
      synopsisEl.textContent = episode.description || episode.synopsis || episode.series?.description ||
        'Ready for branded MP4 export with safe-corner AFRISTORY watermark and animated closing card.';
    }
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

    const previewMediaUrl = episode.previewUrl || episode.mediaUrl || episode.videoUrl || '';
    if (videoEl && previewMediaUrl) {
      videoEl.src = previewMediaUrl.split('#')[0];
      videoEl.onloadeddata = () => {
        syncPreviewCanvasAspect();
        renderPreviewCanvas();
        analyzeVideoHighlights(videoEl);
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
     10. EXPORT EXECUTION & DELIVERY HANDLERS
     ------------------------------------------------------------------------ */
  async function handleStartExport() {
    if (state.isProcessing || !state.currentEpisode) return;

    const ep = state.currentEpisode;
    const epId = ep.id || ep._id;
    const resSelect = document.getElementById('afExportResolutionSelect');
    const orientSelect = document.getElementById('afExportOrientationSelect');
    const introToggle = document.getElementById('afExportIntroToggle');
    const startBtn = document.getElementById('afExportStartBtn');

    state.resolution = resSelect ? resSelect.value : '1080p';
    state.orientationMode = orientSelect ? orientSelect.value : 'auto';
    state.includeIntro = introToggle ? Boolean(introToggle.checked) : true;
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
          orientation: state.orientationMode,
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
          orientationMode: state.orientationMode,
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
     11. EXPORT ACTIVITY HISTORY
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
        const details = escapeHtml(item.failureReason || `${item.resolution || '1080p'} MP4`);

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
     12. CATALOG DROPDOWNS & EVENT BINDING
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

  function updateReadySpecSummary() {
    const resEl = document.getElementById('afExportResolutionSelect');
    const orientEl = document.getElementById('afExportOrientationSelect');
    const specText = document.getElementById('afExportReadySpecText');
    if (!specText) return;
    const resVal = resEl ? resEl.value : '1080p';
    const orientVal = orientEl
      ? (orientEl.value === 'portrait' ? '9:16 Vertical' : orientEl.value === 'landscape' ? '16:9 Widescreen' : 'Native Aspect')
      : 'Native Aspect';
    specText.textContent = `${resVal} MP4 • ${orientVal} • Safe Watermark + End Screen`;
  }

  function bindStudioEvents() {
    const closeBtn = document.getElementById('afExportCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', closeStudioModal);

    const bottomCloseBtn = document.getElementById('afExportBottomCloseBtn');
    if (bottomCloseBtn) bottomCloseBtn.addEventListener('click', closeStudioModal);

    document.querySelectorAll('.af-export-tab-btn[data-preview-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.af-export-tab-btn[data-preview-mode]').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        state.previewMode = btn.getAttribute('data-preview-mode');
        renderPreviewCanvas();
      });
    });

    const resSelect = document.getElementById('afExportResolutionSelect');
    if (resSelect) {
      resSelect.addEventListener('change', updateReadySpecSummary);
    }

    const orientSelect = document.getElementById('afExportOrientationSelect');
    if (orientSelect) {
      orientSelect.addEventListener('change', () => {
        state.orientationMode = orientSelect.value;
        updateReadySpecSummary();
        renderPreviewCanvas();
      });
    }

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
          refreshCatalogBtn.textContent = '↻ Sync';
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
        canToggleIntro: true
      };
      populateEpisodeUI(episode, permissions);
    } catch (err) {
      showAlert('error', err.message || 'Unable to load episode for export.', false);
    }
  }

  function closeStudioModal() {
    stopPreviewLoop();
    if (state.abortController) {
      state.abortController.abort();
    }
    cleanupOutputBlob();
    const videoEl = document.getElementById('afExportPreviewVideo');
    if (videoEl) {
      videoEl.pause();
    }
    const overlay = document.getElementById('afExportModalOverlay');
    if (overlay) overlay.classList.remove('is-open');
    state.isOpen = false;
  }

  global.addEventListener('beforeunload', () => {
    stopPreviewLoop();
    if (state.abortController) state.abortController.abort();
    cleanupOutputBlob();
  });

  /* ------------------------------------------------------------------------
     13. PUBLIC API & AUTOMATIC app.html INTEGRATION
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
      state.isOpen = true;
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
      state.isOpen = true;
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
