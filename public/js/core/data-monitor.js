/* ==========================================================================
   AFRISTORY DATA CONSUMPTION MONITOR
   File: public/js/core/data-monitor.js
   • Tracks Video, Audio, Image, JS/CSS Assets, API, External, Downloads,
     Cache hits/usage, Background requests & Top Largest Resources
   • Configurable session warnings at 10 MB, 25 MB, 50 MB, and 100 MB
   • Combines PerformanceObserver Resource Timing + fetch/XHR instrumentation
   • Flags suspicious background downloads, repeated URLs & unexpected media
   ========================================================================== */

(function (global) {
  'use strict';

  const THRESHOLD_STORAGE_KEY = 'af_data_warning_mb';
  const ALLOWED_THRESHOLDS_MB = [10, 25, 50, 100];
  const MB = 1024 * 1024;

  const sessionState = {
    startedAt: Date.now(),
    totalBytes: 0,
    categories: {
      video: 0,
      audio: 0,
      image: 0,
      assets: 0,
      api: 0,
      external: 0,
      downloads: 0,
      cacheHits: 0,
      background: 0
    },
    requestCounts: new Map(),
    largestResources: [],
    suspiciousFlags: [],
    triggeredThresholds: new Set()
  };

  function getWarningThresholdMb() {
    const saved = Number(localStorage.getItem(THRESHOLD_STORAGE_KEY));
    if (ALLOWED_THRESHOLDS_MB.includes(saved)) return saved;
    return 25; // Default 25 MB mobile session alert
  }

  function setWarningThresholdMb(mb) {
    const num = Number(mb);
    if (!ALLOWED_THRESHOLDS_MB.includes(num)) return getWarningThresholdMb();
    localStorage.setItem(THRESHOLD_STORAGE_KEY, String(num));
    return num;
  }

  function formatBytes(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b < 1024) return `${Math.round(b)} B`;
    if (b < MB) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / MB).toFixed(2)} MB`;
  }

  function classifyResource(url, initiatorType = '') {
    const lowerUrl = String(url || '').toLowerCase();
    const init = String(initiatorType || '').toLowerCase();

    if (lowerUrl.startsWith('blob:') && lowerUrl.includes('mp4')) return 'downloads';
    if (/\.(m4s|ts|mp4|webm|m3u8)(\?|$)/.test(lowerUrl) || init === 'video' || lowerUrl.includes('/stream/')) {
      return 'video';
    }
    if (/\.(opus|aac|mp3|m4a|ogg|wav)(\?|$)/.test(lowerUrl) || init === 'audio') {
      return 'audio';
    }
    if (/\.(avif|webp|jpe?g|png|gif|svg|ico)(\?|$)/.test(lowerUrl) || init === 'img' || lowerUrl.includes('res.cloudinary.com')) {
      return 'image';
    }
    if (/\.(js|css|woff2?|ttf|otf)(\?|$)/.test(lowerUrl) || init === 'script' || init === 'link' || init === 'css') {
      return 'assets';
    }
    if (lowerUrl.includes('/api/')) {
      return 'api';
    }
    try {
      const parsed = new URL(url, window.location.origin);
      if (parsed.origin !== window.location.origin) {
        return 'external';
      }
    } catch (_) {}
    return 'api';
  }

  function pushFlag(type, message, url, bytes) {
    const key = `${type}:${url}`;
    if (sessionState.suspiciousFlags.some((f) => f.key === key)) return;
    sessionState.suspiciousFlags.unshift({
      key,
      type,
      message,
      url,
      bytes,
      at: Date.now()
    });
    if (sessionState.suspiciousFlags.length > 25) {
      sessionState.suspiciousFlags.length = 25;
    }
    window.dispatchEvent(new CustomEvent('afristory:data-anomaly', {
      detail: { type, message, url, bytes }
    }));
  }

  function trackLargestResource(entry) {
    if (!entry || entry.bytes <= 0) return;
    sessionState.largestResources.push(entry);
    sessionState.largestResources.sort((a, b) => b.bytes - a.bytes);
    if (sessionState.largestResources.length > 10) {
      sessionState.largestResources.length = 10;
    }
  }

  function checkSessionThreshold() {
    const thresholdMb = getWarningThresholdMb();
    const thresholdBytes = thresholdMb * MB;
    if (sessionState.totalBytes >= thresholdBytes && !sessionState.triggeredThresholds.has(thresholdMb)) {
      sessionState.triggeredThresholds.add(thresholdMb);
      window.dispatchEvent(new CustomEvent('afristory:data-threshold-exceeded', {
        detail: {
          thresholdMb,
          totalBytes: sessionState.totalBytes,
          formattedTotal: formatBytes(sessionState.totalBytes)
        }
      }));
    }
  }

  function recordTransfer({ url, category, bytes, fromCache = false, background = false }) {
    const cleanBytes = Math.max(0, Number(bytes) || 0);
    const cat = category || classifyResource(url);

    // Track repeated requests
    const count = (sessionState.requestCounts.get(url) || 0) + 1;
    sessionState.requestCounts.set(url, count);
    if (count >= 4 && !/\.(m4s|ts)(\?|$)/i.test(url)) {
      pushFlag('repeated-request', `Repeated request (${count}x) detected`, url, cleanBytes);
    }

    if (fromCache && cleanBytes === 0) {
      sessionState.categories.cacheHits += 1;
      return;
    }

    sessionState.totalBytes += cleanBytes;
    if (Object.prototype.hasOwnProperty.call(sessionState.categories, cat)) {
      sessionState.categories[cat] += cleanBytes;
    } else {
      sessionState.categories.external += cleanBytes;
    }

    const isBg = Boolean(background || document.hidden);
    if (isBg) {
      sessionState.categories.background += cleanBytes;
    }

    // Anomaly detection: background media download or >500 KB unexpected transfer while hidden
    if (isBg && (cat === 'video' || cat === 'audio' || cleanBytes > 512 * 1024)) {
      pushFlag('background-media', `Background ${cat} download (${formatBytes(cleanBytes)}) while hidden`, url, cleanBytes);
    }
    if ((cat === 'video' || cat === 'audio') && cleanBytes > 2 * MB && /export-studio/i.test(window.location.pathname || '')) {
      pushFlag('unexpected-media', `Large ${cat} transfer (${formatBytes(cleanBytes)})`, url, cleanBytes);
    }

    trackLargestResource({
      url: String(url || ''),
      category: cat,
      bytes: cleanBytes,
      background: isBg,
      at: Date.now()
    });

    checkSessionThreshold();
  }

  /* ------------------------------------------------------------------------
     PERFORMANCE OBSERVER (RESOURCE TIMING API)
     ------------------------------------------------------------------------ */
  function startResourceTimingObserver() {
    if (typeof PerformanceObserver === 'undefined') return;
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const transferSize = Number(entry.transferSize);
          const encodedSize = Number(entry.encodedBodySize);
          const fromCache = transferSize === 0 && encodedSize > 0;
          const bytes = transferSize > 0 ? transferSize : 0;
          const category = classifyResource(entry.name, entry.initiatorType);

          recordTransfer({
            url: entry.name,
            category,
            bytes,
            fromCache,
            background: document.hidden
          });
        }
      });
      observer.observe({ type: 'resource', buffered: true });
    } catch (_) {}
  }

  /* ------------------------------------------------------------------------
     SETTINGS DATA CONSUMPTION DASHBOARD RENDERER
     ------------------------------------------------------------------------ */
  async function renderSettingsWidget(containerSelector) {
    const container = typeof containerSelector === 'string'
      ? document.querySelector(containerSelector)
      : containerSelector;
    if (!container) return;

    const currentThreshold = getWarningThresholdMb();
    const cats = sessionState.categories;
    const storageStats = (global.AfristoryCacheManager && typeof global.AfristoryCacheManager.getStorageSummary === 'function')
      ? await global.AfristoryCacheManager.getStorageSummary()
      : { usageBytes: 0, quotaBytes: 0 };

    container.innerHTML = `
      <div class="af-data-monitor-card" style="background:#0b1324;border:1px solid rgba(245,207,91,0.35);border-radius:14px;padding:16px;color:#f8fafc;font-family:Inter,system-ui,sans-serif;margin-top:12px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <div>
            <strong style="font-size:0.98rem;color:#f5cf5b;">Session Data Monitor</strong>
            <p style="margin:2px 0 0;font-size:0.78rem;color:#94a3b8;">
              Total Transferred This Session: <strong style="color:#ffffff;">${formatBytes(sessionState.totalBytes)}</strong>
              • Cache Hits: <strong style="color:#4ade80;">${cats.cacheHits}</strong>
            </p>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <label style="font-size:0.74rem;color:#cbd5e1;">Alert at:</label>
            <select data-af-threshold-select style="background:#0f172a;color:#f5cf5b;border:1px solid rgba(245,207,91,0.45);border-radius:8px;padding:4px 8px;font-size:0.76rem;font-weight:700;">
              ${ALLOWED_THRESHOLDS_MB.map((mb) => `<option value="${mb}" ${mb === currentThreshold ? 'selected' : ''}>${mb} MB</option>`).join('')}
            </select>
            <button type="button" data-af-refresh-monitor style="background:rgba(245,207,91,0.14);color:#f5cf5b;border:1px solid rgba(245,207,91,0.4);border-radius:8px;padding:4px 9px;font-size:0.74rem;cursor:pointer;">
              Refresh
            </button>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:8px;font-size:0.76rem;">
          <div style="background:rgba(15,23,42,0.85);padding:9px;border-radius:9px;">
            <span style="color:#94a3b8;display:block;">Video</span>
            <strong>${formatBytes(cats.video)}</strong>
          </div>
          <div style="background:rgba(15,23,42,0.85);padding:9px;border-radius:9px;">
            <span style="color:#94a3b8;display:block;">Audio</span>
            <strong>${formatBytes(cats.audio)}</strong>
          </div>
          <div style="background:rgba(15,23,42,0.85);padding:9px;border-radius:9px;">
            <span style="color:#94a3b8;display:block;">Images</span>
            <strong>${formatBytes(cats.image)}</strong>
          </div>
          <div style="background:rgba(15,23,42,0.85);padding:9px;border-radius:9px;">
            <span style="color:#94a3b8;display:block;">JS &amp; CSS</span>
            <strong>${formatBytes(cats.assets)}</strong>
          </div>
          <div style="background:rgba(15,23,42,0.85);padding:9px;border-radius:9px;">
            <span style="color:#94a3b8;display:block;">API Data</span>
            <strong>${formatBytes(cats.api)}</strong>
          </div>
          <div style="background:rgba(15,23,42,0.85);padding:9px;border-radius:9px;">
            <span style="color:#94a3b8;display:block;">External</span>
            <strong>${formatBytes(cats.external)}</strong>
          </div>
          <div style="background:rgba(15,23,42,0.85);padding:9px;border-radius:9px;">
            <span style="color:#94a3b8;display:block;">Background</span>
            <strong>${formatBytes(cats.background)}</strong>
          </div>
          <div style="background:rgba(15,23,42,0.85);padding:9px;border-radius:9px;">
            <span style="color:#94a3b8;display:block;">Offline Cache</span>
            <strong>${formatBytes(storageStats.usageBytes)}</strong>
          </div>
        </div>

        ${sessionState.suspiciousFlags.length > 0 ? `
          <div style="margin-top:10px;padding:8px 10px;border-radius:8px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.35);font-size:0.74rem;color:#fecaca;">
            <strong>Data Alerts (${sessionState.suspiciousFlags.length}):</strong>
            ${sessionState.suspiciousFlags.slice(0, 3).map((f) => `<div style="margin-top:3px;">• ${f.message}</div>`).join('')}
          </div>
        ` : ''}
      </div>
    `;

    const sel = container.querySelector('[data-af-threshold-select]');
    if (sel) {
      sel.addEventListener('change', () => {
        setWarningThresholdMb(sel.value);
      });
    }

    const refreshBtn = container.querySelector('[data-af-refresh-monitor]');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => renderSettingsWidget(container));
    }
  }

  startResourceTimingObserver();

  global.AfristoryDataMonitor = {
    ALLOWED_THRESHOLDS_MB,
    getWarningThresholdMb,
    setWarningThresholdMb,
    recordManualTransfer: recordTransfer,
    getReport: () => ({
      startedAt: sessionState.startedAt,
      totalBytes: sessionState.totalBytes,
      formattedTotal: formatBytes(sessionState.totalBytes),
      categories: Object.assign({}, sessionState.categories),
      largestResources: [...sessionState.largestResources],
      suspiciousFlags: [...sessionState.suspiciousFlags]
    }),
    renderSettingsWidget
  };

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-data-monitor-mount], #settings-data-monitor').forEach((el) => {
      renderSettingsWidget(el);
    });
  });
})(window);
