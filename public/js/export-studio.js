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
    adminSeriesList: [],
    adminContainer: null
  };

  /* ------------------------------------------------------------------------
     1. AUTH & NETWORK HELPERS
     ------------------------------------------------------------------------ */
  function getAuthToken() {
    const keys = ['token', 'authToken', 'jwt', 'afristory_token', 'adminToken'];
    for (const key of keys) {
      const val = localStorage.getItem(key) || sessionStorage.getItem(key);
      if (val && val !== 'null' && val !== 'undefined') return val;
    }
    return null;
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

    if (!res.ok) {
      const err = new Error(data.message || data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data.code || 'API_ERROR';
      throw err;
    }
    return data;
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
     2. MP4 MUXER LOADER & DEVICE CAPABILITY DETECTION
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

    // Try High, Main, and Baseline H.264 profiles for widest desktop & Android support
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
     3. RESOLUTION & ASPECT RATIO CALCULATOR (ZERO STRETCHING)
     ------------------------------------------------------------------------ */
  function computeTargetDimensions(srcWidth, srcHeight, preset) {
    const w = Number(srcWidth) || 1280;
    const h = Number(srcHeight) || 720;
    const isPortrait = h > w;
    const shortSideTarget = preset === '1080p' ? 1080 : 720;

    let outW, outH;
    if (isPortrait) {
      // Preserves 9:16 or any vertical aspect ratio without distortion
      outW = shortSideTarget;
      outH = Math.round((shortSideTarget / w) * h);
    } else {
      // Preserves 16:9 or any landscape/square aspect ratio without distortion
      outH = shortSideTarget;
      outW = Math.round((shortSideTarget / h) * w);
    }

    // H.264 requires even width and height
    outW = outW % 2 === 0 ? outW : outW + 1;
    outH = outH % 2 === 0 ? outH : outH + 1;

    return { width: outW, height: outH, isPortrait };
  }

  /* ------------------------------------------------------------------------
     4. AFRISTORY CANVAS BRANDING COMPOSITOR
     ------------------------------------------------------------------------ */
  function drawAfristoryEmblem(ctx, cx, cy, radius) {
    ctx.save();
    // Outer gold ring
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

    // Stylized Play / Flame Monogram "A"
    ctx.fillStyle = grad;
    ctx.font = `900 ${Math.round(radius * 1.15)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('A', cx, cy + radius * 0.05);
    ctx.restore();
  }

  function renderBrandedIntroFrame(ctx, w, h, progress01, episode) {
    ctx.save();
    // Deep Navy to Obsidian radial background
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
    bg.addColorStop(0, '#111c36');
    bg.addColorStop(0.6, '#070c17');
    bg.addColorStop(1, '#03050a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle gold frame border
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

      // Gold vertical accent bar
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

    // 1. AFRISTORY
    ctx.fillStyle = '#ffffff';
    ctx.font = `900 ${Math.round(unit * 0.072)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_NAME, w * 0.5, h * 0.46);

    // 2. THE DIGITAL HOME OF AFRICAN STORYTELLING
    ctx.fillStyle = '#d4af37';
    ctx.font = `700 ${Math.round(unit * 0.024)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_TAGLINE, w * 0.5, h * 0.53);

    // Divider line
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(w * 0.35, h * 0.59);
    ctx.lineTo(w * 0.65, h * 0.59);
    ctx.stroke();

    // 3. WATCH MORE AFRICAN STORIES
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `600 ${Math.round(unit * 0.025)}px Inter, Arial, sans-serif`;
    ctx.fillText(BRAND_CTA, w * 0.5, h * 0.65);

    // 4. afristory.live pill badge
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
     5. SOURCE VIDEO LOADER & AUDIO EXTRACTOR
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
     6. CORE MP4 ENCODING PIPELINE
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

      // Decode audio in parallel if AAC encoder is supported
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

      // Verify genuine ISO Base Media File Format ('ftyp' signature)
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
     7. UI RENDERING & INTERACTIVE PREVIEW
     ------------------------------------------------------------------------ */
  function buildStudioMarkup(isInlineAdmin) {
    return `
      <div class="${isInlineAdmin ? 'af-export-studio-inline' : 'af-export-studio-shell'}" id="afExportStudioRoot">
        <div class="af-export-header">
          <div class="af-export-brand-group">
            <div class="af-export-badge-icon">AF</div>
            <div class="af-export-title-wrap">
              <h2>AFRISTORY Creator Export Studio</h2>
              <p>Branded MP4 Export System • afristory.live</p>
            </div>
          </div>
          ${isInlineAdmin ? '' : '<button type="button" class="af-export-close-btn" id="afExportCloseBtn" aria-label="Close Export Studio">&times;</button>'}
        </div>

        ${isInlineAdmin ? `
        <div class="af-export-admin-selector">
          <div class="af-export-field">
            <label for="afAdminSeriesSearch">Search Series</label>
            <input type="search" id="afAdminSeriesSearch" class="af-export-input" placeholder="Type series title..." />
          </div>
          <div class="af-export-field">
            <label for="afAdminSeriesSelect">Select Published Series</label>
            <select id="afAdminSeriesSelect" class="af-export-select">
              <option value="">Loading series...</option>
            </select>
          </div>
          <div class="af-export-field">
            <label for="afAdminEpisodeSelect">Select Published Episode</label>
            <select id="afAdminEpisodeSelect" class="af-export-select" disabled>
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
              <video id="afExportPreviewVideo" controls playsinline style="display:none;"></video>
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
              <span id="afExportRoleBadge" style="font-size:0.72rem;color:#94a3b8;">VERIFIED</span>
            </div>

            <div class="af-export-ep-card">
              <img id="afExportEpThumb" class="af-export-ep-thumb" src="" alt="Episode thumbnail" />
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

    // 'branded' mode: composite thumbnail or current video frame + mandatory overlays
    ctx.fillStyle = '#050811';
    ctx.fillRect(0, 0, w, h);

    const imgEl = document.getElementById('afExportEpThumb');
    if (video.readyState >= 2 && video.videoWidth > 0) {
      ctx.drawImage(video, 0, 0, w, h);
    } else if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
      ctx.drawImage(imgEl, 0, 0, w, h);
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

    if (seriesTitleEl) seriesTitleEl.textContent = (episode.series && episode.series.title) || 'AFRISTORY Series';
    if (epTitleEl) epTitleEl.textContent = episode.title || 'Untitled Episode';
    if (epNumEl) epNumEl.textContent = `Episode ${String(episode.episodeNumber || 1).padStart(2, '0')}`;
    if (creatorEl) creatorEl.textContent = `Creator: ${(episode.creator && episode.creator.name) || 'Authorized Creator'}`;
    if (durationEl) durationEl.textContent = `Duration: ${formatDuration(episode.duration)}`;
    if (roleBadge) roleBadge.textContent = `${String(state.permissions.role || 'creator').toUpperCase()} ACCESS`;

    if (thumbEl) {
      thumbEl.onload = () => renderPreviewCanvas();
      thumbEl.src = episode.thumbnailUrl || '/images/default-thumb.jpg';
    }

    if (introRow) {
      introRow.style.display = state.permissions.canToggleIntro ? 'flex' : 'none';
    }

    if (videoEl && episode.previewUrl) {
      videoEl.src = episode.previewUrl;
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
     8. EXPORT EXECUTION & DELIVERY HANDLERS
     ------------------------------------------------------------------------ */
  async function handleStartExport() {
    if (state.isProcessing || !state.currentEpisode) return;

    const ep = state.currentEpisode;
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
      // Step 1: Backend authorization & ownership verification
      const authRes = await apiRequest('/api/export/authorize', {
        method: 'POST',
        body: JSON.stringify({
          episodeId: ep.id,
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

      // Step 2: Local WebCodecs MP4 processing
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

      // Step 3: Finalize audit record on backend
      await apiRequest('/api/export/complete', {
        method: 'POST',
        body: JSON.stringify({
          exportSessionId: sessionId,
          episodeId: ep.id,
          seriesId: ep.series && ep.series.id,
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
            episodeId: ep.id,
            seriesId: ep.series && ep.series.id,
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
     9. EXPORT ACTIVITY HISTORY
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
        const userLabel = escapeHtml(item.userName || item.userRole || 'Authorized User');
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
     10. EVENT BINDING & LIFECYCLE MANAGEMENT
     ------------------------------------------------------------------------ */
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

    // Admin Series Search & Dropdowns
    const searchInput = document.getElementById('afAdminSeriesSearch');
    const seriesSelect = document.getElementById('afAdminSeriesSelect');
    const episodeSelect = document.getElementById('afAdminEpisodeSelect');

    if (searchInput && seriesSelect) {
      searchInput.addEventListener('input', () => {
        const q = searchInput.value.trim().toLowerCase();
        const filtered = state.adminSeriesList.filter((s) =>
          String(s.title || '').toLowerCase().includes(q)
        );
        renderAdminSeriesOptions(filtered);
      });
    }

    if (seriesSelect && episodeSelect) {
      seriesSelect.addEventListener('change', () => {
        const seriesId = seriesSelect.value;
        const selectedSeries = state.adminSeriesList.find((s) => String(s._id || s.id) === String(seriesId));
        const episodes = (selectedSeries && Array.isArray(selectedSeries.episodes)) ? selectedSeries.episodes : [];

        if (!seriesId || episodes.length === 0) {
          episodeSelect.innerHTML = '<option value="">No published episodes found</option>';
          episodeSelect.disabled = true;
          return;
        }

        episodeSelect.disabled = false;
        episodeSelect.innerHTML = '<option value="">-- Select Published Episode --</option>' +
          episodes.map((ep) => {
            const epId = ep._id || ep.id;
            const num = String(ep.episodeNumber || ep.number || 1).padStart(2, '0');
            return `<option value="${escapeHtml(epId)}">Episode ${escapeHtml(num)} — ${escapeHtml(ep.title)}</option>`;
          }).join('');
      });

      episodeSelect.addEventListener('change', async () => {
        const epId = episodeSelect.value;
        if (!epId) return;
        await loadEpisodeIntoStudio(epId);
      });
    }
  }

  function renderAdminSeriesOptions(seriesArr) {
    const seriesSelect = document.getElementById('afAdminSeriesSelect');
    if (!seriesSelect) return;
    if (!seriesArr.length) {
      seriesSelect.innerHTML = '<option value="">No matching published series</option>';
      return;
    }
    seriesSelect.innerHTML = '<option value="">-- Select Published Series --</option>' +
      seriesArr.map((s) => {
        const id = s._id || s.id;
        return `<option value="${escapeHtml(id)}">${escapeHtml(s.title)}</option>`;
      }).join('');
  }

  async function loadEpisodeIntoStudio(episodeId) {
    resetExportFeedback();
    const startBtn = document.getElementById('afExportStartBtn');
    if (startBtn) startBtn.disabled = true;

    try {
      const data = await apiRequest(`/api/export/episode/${encodeURIComponent(episodeId)}`);
      populateEpisodeUI(data.episode, data.permissions);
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

  // Cleanup memory and active sessions on browser unload
  global.addEventListener('beforeunload', () => {
    if (state.abortController) state.abortController.abort();
    cleanupOutputBlob();
  });

  /* ------------------------------------------------------------------------
     11. PUBLIC API
     ------------------------------------------------------------------------ */
  global.AfristoryExportStudio = {
    async open(episodeId) {
      let overlay = document.getElementById('afExportModalOverlay');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'afExportModalOverlay';
        overlay.className = 'af-export-modal-overlay';
        overlay.innerHTML = buildStudioMarkup(false);
        document.body.appendChild(overlay);
        bindStudioEvents();
      }

      overlay.classList.add('is-open');
      state.isOpen = true;
      loadExportHistory();

      if (episodeId) {
        await loadEpisodeIntoStudio(episodeId);
      }
    },

    async mountAdminStudio(containerSelector, preloadedSeriesList) {
      const container = typeof containerSelector === 'string'
        ? document.querySelector(containerSelector)
        : containerSelector;
      if (!container) return;

      state.adminContainer = container;
      container.innerHTML = buildStudioMarkup(true);
      bindStudioEvents();
      loadExportHistory();

      if (Array.isArray(preloadedSeriesList) && preloadedSeriesList.length > 0) {
        state.adminSeriesList = preloadedSeriesList;
        renderAdminSeriesOptions(preloadedSeriesList);
      } else {
        try {
          const data = await apiRequest('/api/export/admin/catalog');
          state.adminSeriesList = Array.isArray(data.series) ? data.series : [];
          renderAdminSeriesOptions(state.adminSeriesList);
        } catch (err) {
          showAlert('error', err.message || 'Failed to load published series catalog.', false);
        }
      }
    },

    close: closeStudioModal
  };
})(window);
