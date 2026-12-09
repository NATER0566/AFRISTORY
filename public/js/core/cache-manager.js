/* ==========================================================================
   AFRISTORY INDEXEDDB & OFFLINE CACHE MANAGER
   File: public/js/core/cache-manager.js
   • IndexedDB storage for previously viewed story text, series metadata,
     episode metadata, and non-sensitive user preferences
   • Automatic TTL expiration, entry limits & LRU storage quota cleanup
   • Strictly blocks caching private user data, wallet, auth, or payments
   ========================================================================== */

(function (global) {
  'use strict';

  const DB_NAME = 'afristory_offline_store';
  const DB_VERSION = 1;
  const SW_CACHE_PREFIX = 'afristory-';
  const ACTIVE_SW_CACHE_VERSION = 'v20261209';

  const STORES = Object.freeze({
    stories: { name: 'stories', maxEntries: 60, defaultTtlMs: 7 * 24 * 60 * 60 * 1000 },
    series: { name: 'series', maxEntries: 120, defaultTtlMs: 24 * 60 * 60 * 1000 },
    episodes: { name: 'episodes', maxEntries: 250, defaultTtlMs: 24 * 60 * 60 * 1000 },
    preferences: { name: 'preferences', maxEntries: 50, defaultTtlMs: 90 * 24 * 60 * 60 * 1000 }
  });

  // Security guard: never store sensitive auth, wallet, or payment records
  const SENSITIVE_PATTERN = /(auth|token|password|secret|wallet|payment|paystack|withdraw|earnings|bank|card|pin|otp)/i;

  let dbPromise = null;

  function isSensitiveKey(key) {
    return SENSITIVE_PATTERN.test(String(key || ''));
  }

  function sanitizePublicRecord(data) {
    if (!data || typeof data !== 'object') return data;
    if (Array.isArray(data)) return data.map(sanitizePublicRecord);

    const clean = {};
    for (const [k, v] of Object.entries(data)) {
      if (isSensitiveKey(k)) continue;
      clean[k] = typeof v === 'object' && v !== null ? sanitizePublicRecord(v) : v;
    }
    return clean;
  }

  function openDatabase() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB not supported'));
    }

    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        Object.values(STORES).forEach((cfg) => {
          if (!db.objectStoreNames.contains(cfg.name)) {
            const store = db.createObjectStore(cfg.name, { keyPath: 'id' });
            store.createIndex('expiresAt', 'expiresAt', { unique: false });
            store.createIndex('accessedAt', 'accessedAt', { unique: false });
          }
        });
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Failed to open IndexedDB'));
      };
    });

    return dbPromise;
  }

  async function enforceStoreLimits(storeName) {
    const cfg = STORES[storeName];
    if (!cfg) return;
    const db = await openDatabase();
    const now = Date.now();

    return new Promise((resolve) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const allReq = store.getAll();

      allReq.onsuccess = () => {
        const records = Array.isArray(allReq.result) ? allReq.result : [];
        const validRecords = [];

        for (const rec of records) {
          if (rec.expiresAt && rec.expiresAt <= now) {
            store.delete(rec.id);
          } else {
            validRecords.push(rec);
          }
        }

        if (validRecords.length > cfg.maxEntries) {
          validRecords.sort((a, b) => (a.accessedAt || 0) - (b.accessedAt || 0));
          const excess = validRecords.length - cfg.maxEntries;
          for (let i = 0; i < excess; i++) {
            store.delete(validRecords[i].id);
          }
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async function putItem(storeName, id, value, ttlMs) {
    if (!STORES[storeName] || !id) return false;
    if (isSensitiveKey(id)) return false;

    const cfg = STORES[storeName];
    const sanitized = sanitizePublicRecord(value);
    const now = Date.now();
    const record = {
      id: String(id),
      value: sanitized,
      savedAt: now,
      accessedAt: now,
      expiresAt: now + (Number(ttlMs) || cfg.defaultTtlMs)
    };

    try {
      const db = await openDatabase();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      enforceStoreLimits(storeName).catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }

  async function getItem(storeName, id) {
    if (!STORES[storeName] || !id || isSensitiveKey(id)) return null;

    try {
      const db = await openDatabase();
      return await new Promise((resolve) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const req = store.get(String(id));

        req.onsuccess = () => {
          const rec = req.result;
          if (!rec) {
            resolve(null);
            return;
          }
          if (rec.expiresAt && rec.expiresAt <= Date.now()) {
            store.delete(String(id));
            resolve(null);
            return;
          }
          rec.accessedAt = Date.now();
          store.put(rec);
          resolve(rec.value);
        };

        req.onerror = () => resolve(null);
      });
    } catch (_) {
      return null;
    }
  }

  async function deleteItem(storeName, id) {
    if (!STORES[storeName] || !id) return;
    try {
      const db = await openDatabase();
      await new Promise((resolve) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(String(id));
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (_) {}
  }

  async function cleanupOldCacheVersions() {
    if (typeof caches !== 'undefined') {
      try {
        const names = await caches.keys();
        await Promise.all(
          names.map((cacheName) => {
            if (cacheName.startsWith(SW_CACHE_PREFIX) && !cacheName.includes(ACTIVE_SW_CACHE_VERSION)) {
              return caches.delete(cacheName);
            }
            return Promise.resolve();
          })
        );
      } catch (_) {}
    }

    for (const storeName of Object.keys(STORES)) {
      await enforceStoreLimits(storeName).catch(() => {});
    }
  }

  async function getStorageSummary() {
    let usageBytes = 0;
    let quotaBytes = 0;
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      try {
        const est = await navigator.storage.estimate();
        usageBytes = est.usage || 0;
        quotaBytes = est.quota || 0;
      } catch (_) {}
    }
    return { usageBytes, quotaBytes };
  }

  async function clearAllPublicOfflineData() {
    try {
      const db = await openDatabase();
      for (const storeName of Object.keys(STORES)) {
        if (storeName === 'preferences') continue;
        await new Promise((resolve) => {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      }
    } catch (_) {}

    if (typeof caches !== 'undefined') {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.startsWith(SW_CACHE_PREFIX)).map((k) => caches.delete(k)));
      } catch (_) {}
    }
  }

  // Run version & expiration sweep asynchronously after startup
  setTimeout(() => {
    cleanupOldCacheVersions().catch(() => {});
  }, 2500);

  global.AfristoryCacheManager = {
    saveStoryText: (storyId, storyPayload, ttlMs) => putItem('stories', storyId, storyPayload, ttlMs),
    getStoryText: (storyId) => getItem('stories', storyId),

    saveSeriesMetadata: (seriesId, seriesPayload, ttlMs) => putItem('series', seriesId, seriesPayload, ttlMs),
    getSeriesMetadata: (seriesId) => getItem('series', seriesId),

    saveEpisodeMetadata: (episodeId, episodePayload, ttlMs) => putItem('episodes', episodeId, episodePayload, ttlMs),
    getEpisodeMetadata: (episodeId) => getItem('episodes', episodeId),

    setPreference: (key, val) => putItem('preferences', key, val),
    getPreference: (key) => getItem('preferences', key),

    deleteItem,
    cleanupOldCacheVersions,
    getStorageSummary,
    clearAllPublicOfflineData
  };
})(window);
