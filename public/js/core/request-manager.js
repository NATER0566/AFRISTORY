/* ==========================================================================
   AFRISTORY NETWORK REQUEST MANAGER
   File: public/js/core/request-manager.js
   • Duplicate request prevention & in-flight request deduplication
   • Group/route AbortController cancellation on navigation or modal close
   • Configurable timeouts & capped exponential retry backoff (no infinite loops)
   • Visibility-aware polling & event-driven update pub/sub bus
   ========================================================================== */

(function (global) {
  'use strict';

  const DEFAULT_TIMEOUT_MS = 15000;
  const DEFAULT_MAX_RETRIES = 2; // Strictly bounded — never infinite
  const BASE_BACKOFF_MS = 600;

  const inFlightGets = new Map();
  const inFlightMutations = new Map();
  const groupControllers = new Map();
  const activePollers = new Map();
  const eventListeners = new Map();

  function getAuthToken() {
    const keys = ['token', 'authToken', 'jwt', 'afristory_token', 'afrostory_token', 'adminToken'];
    for (const key of keys) {
      const val = localStorage.getItem(key) || sessionStorage.getItem(key);
      if (val && val !== 'null' && val !== 'undefined') return val;
    }
    return null;
  }

  function getActiveDataProfile() {
    if (global.AfristoryDataController && typeof global.AfristoryDataController.getProfile === 'function') {
      return global.AfristoryDataController.getProfile();
    }
    return localStorage.getItem('af_data_profile') || 'ultra';
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function getOrCreateGroupController(groupName) {
    if (!groupName) return null;
    let ctrl = groupControllers.get(groupName);
    if (!ctrl || ctrl.signal.aborted) {
      ctrl = new AbortController();
      groupControllers.set(groupName, ctrl);
    }
    return ctrl;
  }

  function cancelGroup(groupName) {
    const ctrl = groupControllers.get(groupName);
    if (ctrl && !ctrl.signal.aborted) {
      ctrl.abort();
    }
    groupControllers.delete(groupName);
  }

  function cancelNonEssential() {
    cancelGroup('background');
    cancelGroup('prefetch');
    cancelGroup('feed-secondary');
  }

  function cancelAll() {
    groupControllers.forEach((ctrl) => {
      if (!ctrl.signal.aborted) ctrl.abort();
    });
    groupControllers.clear();
    inFlightGets.clear();
    inFlightMutations.clear();
  }

  function combineSignals(signals) {
    const valid = signals.filter(Boolean);
    if (valid.length === 0) return undefined;
    if (valid.length === 1) return valid[0];
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
      return AbortSignal.any(valid);
    }
    const controller = new AbortController();
    for (const sig of valid) {
      if (sig.aborted) {
        controller.abort();
        return controller.signal;
      }
      sig.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return controller.signal;
  }

  function isRetryableStatus(status) {
    return status === 408 || status === 429 || (status >= 500 && status <= 599);
  }

  async function executeWithTimeoutAndRetry(url, fetchOptions, config) {
    const maxRetries = Math.min(3, Math.max(0, Number(config.retries ?? DEFAULT_MAX_RETRIES)));
    const timeoutMs = Math.max(2000, Number(config.timeoutMs ?? DEFAULT_TIMEOUT_MS));

    let attempt = 0;
    while (true) {
      if (config.signal && config.signal.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }

      const timeoutCtrl = new AbortController();
      const timeoutId = setTimeout(() => timeoutCtrl.abort(), timeoutMs);
      const mergedSignal = combineSignals([config.signal, timeoutCtrl.signal]);

      try {
        const res = await fetch(url, Object.assign({}, fetchOptions, { signal: mergedSignal }));
        clearTimeout(timeoutId);

        if (!res.ok && isRetryableStatus(res.status) && attempt < maxRetries) {
          attempt += 1;
          const jitter = Math.floor(Math.random() * 200);
          const delay = BASE_BACKOFF_MS * Math.pow(2, attempt - 1) + jitter;
          await sleep(delay, config.signal);
          continue;
        }

        return res;
      } catch (err) {
        clearTimeout(timeoutId);
        const isUserAborted = config.signal && config.signal.aborted;
        if (isUserAborted || attempt >= maxRetries) {
          throw err;
        }
        attempt += 1;
        const jitter = Math.floor(Math.random() * 200);
        const delay = BASE_BACKOFF_MS * Math.pow(2, attempt - 1) + jitter;
        await sleep(delay, config.signal);
      }
    }
  }

  /**
   * Deduplicated, timeout-safe, visibility-aware fetch wrapper.
   */
  async function request(url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const isBackground = Boolean(options.background || options.group === 'background');

    // Drop non-critical background requests when page is hidden
    if (isBackground && document.hidden) {
      throw new DOMException('Skipped background request while page is hidden', 'AbortError');
    }

    const token = getAuthToken();
    const profile = getActiveDataProfile();
    const headers = Object.assign(
      {
        'X-Data-Profile': profile,
        'X-Data-Saver': profile === 'ultra' ? '1' : '0'
      },
      options.headers || {}
    );

    if (isBackground) {
      headers['X-Background-Request'] = '1';
    }
    if (token && !headers.Authorization && url.startsWith('/')) {
      headers.Authorization = `Bearer ${token}`;
    }

    const groupCtrl = getOrCreateGroupController(options.group || (isBackground ? 'background' : null));
    const combinedSignal = combineSignals([options.signal, groupCtrl ? groupCtrl.signal : null]);

    const fetchOptions = {
      method,
      headers,
      body: options.body,
      credentials: options.credentials || (url.startsWith('/') ? 'include' : 'same-origin'),
      mode: options.mode || 'cors',
      cache: options.cache || 'default'
    };

    // 1. Deduplicate identical concurrent GET/HEAD requests
    if ((method === 'GET' || method === 'HEAD') && !options.noDedupe) {
      const dedupeKey = `${method}:${url}`;
      if (inFlightGets.has(dedupeKey)) {
        const sharedResponse = await inFlightGets.get(dedupeKey);
        return sharedResponse.clone();
      }

      const promise = executeWithTimeoutAndRetry(url, fetchOptions, {
        signal: combinedSignal,
        timeoutMs: options.timeoutMs,
        retries: options.retries ?? DEFAULT_MAX_RETRIES
      }).finally(() => {
        inFlightGets.delete(dedupeKey);
      });

      inFlightGets.set(dedupeKey, promise);
      const response = await promise;
      return response.clone();
    }

    // 2. Prevent duplicate concurrent mutations using Idempotency-Key or explicit dedupeKey
    const idempKey = headers['Idempotency-Key'] || options.dedupeKey;
    if (idempKey) {
      const mutKey = `${method}:${url}:${idempKey}`;
      if (inFlightMutations.has(mutKey)) {
        const sharedMutRes = await inFlightMutations.get(mutKey);
        return sharedMutRes.clone();
      }

      const mutPromise = executeWithTimeoutAndRetry(url, fetchOptions, {
        signal: combinedSignal,
        timeoutMs: options.timeoutMs,
        retries: options.retries ?? 0 // Do not auto-retry non-idempotent writes unless specified
      }).finally(() => {
        inFlightMutations.delete(mutKey);
      });

      inFlightMutations.set(mutKey, mutPromise);
      const mutRes = await mutPromise;
      return mutRes.clone();
    }

    return executeWithTimeoutAndRetry(url, fetchOptions, {
      signal: combinedSignal,
      timeoutMs: options.timeoutMs,
      retries: options.retries ?? 0
    });
  }

  async function fetchJson(url, options = {}) {
    const mergedHeaders = Object.assign(
      { 'Content-Type': 'application/json', Accept: 'application/json' },
      options.headers || {}
    );
    const res = await request(url, Object.assign({}, options, { headers: mergedHeaders }));

    // Record response bytes if DataMonitor is active
    const byteHeader = res.headers.get('X-Response-Bytes') || res.headers.get('Content-Length');
    if (byteHeader && global.AfristoryDataMonitor && typeof global.AfristoryDataMonitor.recordManualTransfer === 'function') {
      global.AfristoryDataMonitor.recordManualTransfer({
        url,
        category: 'api',
        bytes: Number(byteHeader) || 0,
        background: Boolean(options.background)
      });
    }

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

    return data;
  }

  /* ------------------------------------------------------------------------
     LIMITED, VISIBILITY-AWARE POLLING (NEVER UNBOUNDED)
     ------------------------------------------------------------------------ */
  function createPoller(name, taskFn, options = {}) {
    stopPoller(name);

    const intervalMs = Math.max(10000, Number(options.intervalMs) || 30000);
    const maxPolls = Math.min(30, Math.max(1, Number(options.maxPolls) || 12));
    let pollCount = 0;
    let consecutiveErrors = 0;
    let timerId = null;
    let stopped = false;

    const scheduleNext = () => {
      if (stopped || pollCount >= maxPolls) {
        stopPoller(name);
        return;
      }
      const backoffFactor = Math.min(4, Math.pow(2, consecutiveErrors));
      const delay = intervalMs * backoffFactor;
      timerId = setTimeout(tick, delay);
    };

    const tick = async () => {
      if (stopped) return;
      if (document.hidden) {
        scheduleNext();
        return;
      }
      const profile = getActiveDataProfile();
      if (profile === 'ultra' && !options.allowInUltra) {
        scheduleNext();
        return;
      }

      pollCount += 1;
      try {
        const shouldContinue = await taskFn(pollCount);
        consecutiveErrors = 0;
        if (shouldContinue === false) {
          stopPoller(name);
          return;
        }
      } catch (_) {
        consecutiveErrors += 1;
      }
      scheduleNext();
    };

    const entry = {
      stop: () => {
        stopped = true;
        if (timerId) clearTimeout(timerId);
      }
    };
    activePollers.set(name, entry);
    scheduleNext();
    return entry;
  }

  function stopPoller(name) {
    const existing = activePollers.get(name);
    if (existing) {
      existing.stop();
      activePollers.delete(name);
    }
  }

  function stopAllPollers() {
    activePollers.forEach((p) => p.stop());
    activePollers.clear();
  }

  /* ------------------------------------------------------------------------
     EVENT-DRIVEN PUB/SUB BUS (REPLACES EXCESSIVE POLLING)
     ------------------------------------------------------------------------ */
  function on(eventName, handler) {
    if (!eventListeners.has(eventName)) {
      eventListeners.set(eventName, new Set());
    }
    eventListeners.get(eventName).add(handler);
    return () => off(eventName, handler);
  }

  function off(eventName, handler) {
    const set = eventListeners.get(eventName);
    if (set) set.delete(handler);
  }

  function emit(eventName, payload) {
    const set = eventListeners.get(eventName);
    if (set) {
      set.forEach((fn) => {
        try { fn(payload); } catch (_) {}
      });
    }
    window.dispatchEvent(new CustomEvent(`afristory:${eventName}`, { detail: payload }));
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelNonEssential();
    }
  });

  ['pagehide', 'beforeunload'].forEach((evt) => {
    window.addEventListener(evt, () => {
      cancelAll();
      stopAllPollers();
    });
  });

  global.AfristoryRequestManager = {
    request,
    fetchJson,
    cancelGroup,
    cancelNonEssential,
    cancelAll,
    createPoller,
    stopPoller,
    stopAllPollers,
    on,
    off,
    emit
  };
})(window);
