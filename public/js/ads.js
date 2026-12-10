(function () {
  const ROBINS_WEBSITE_ID = '6b06e5d10354f7305a5bc51b';
  const POLL_INTERVAL_MS = 3000;
  const MAX_POLL_DURATION_MS = 4 * 60 * 1000;
  const REWARDED_TRIGGER_SELECTOR = [
    '[data-robins-rewarded]',
    '[data-rs-rewarded]',
    '[data-action="waterfall-ad-unlock"]',
    '[data-action="unlock-ad"]',
    '[data-action="watch-ad"]',
    '[data-action="watch-ad-coins"]',
    '[id^="waterfall-ad-btn"]',
    '#wallet-watch-ad-btn',
    '#watch-ad-earn-coins-btn',
    '#watch-ad-btn',
  ].join(', ');

  let activeSession = null;
  let activeImmediateCheck = null;

  function getAuthHeaders() {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  function showStatusToast(message, type = 'success') {
    if (typeof window.toast === 'function') {
      window.toast(message, type);
      return;
    }
    const region = document.getElementById('toast-region');
    if (!region) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    const icon = document.createElement('span');
    icon.className = 'toast-icon';

    const msgSpan = document.createElement('span');
    msgSpan.className = 'toast-message';
    msgSpan.textContent = String(message || '');

    toast.appendChild(icon);
    toast.appendChild(msgSpan);
    region.appendChild(toast);

    setTimeout(() => {
      toast.style.animation = 'fadeOutToast 0.3s ease forwards';
      setTimeout(() => toast.remove(), 320);
    }, 4200);
  }

  function isTelegramWebApp() {
    return Boolean(window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData);
  }

  function isWatchModeActive() {
    const watchSection = document.getElementById('section-watch');
    if (watchSection) {
      return !watchSection.classList.contains('hidden');
    }
    return window.location.hash.slice(1).split('?')[0] === 'watch';
  }

  function isLowDataMode() {
    try {
      const dc = window.AfriStoryDataController || window.AfristoryDataController;
      const mode = dc?.getProfile?.() || dc?.getMode?.();
      if (mode === 'ultra') return true;
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (!conn) return false;
      return Boolean(conn.saveData || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g');
    } catch (_) {
      return false;
    }
  }

  function syncPassiveAdSlots() {
    const hideBanners = isWatchModeActive() || isLowDataMode();
    document
      .querySelectorAll('[data-ad-slot], [data-robins-banner], [data-rs-banner], .ad-banner-slot')
      .forEach((slot) => {
        if (hideBanners) {
          if (!slot.dataset.prevDisplay) {
            slot.dataset.prevDisplay = slot.style.display || '';
          }
          slot.style.display = 'none';
          slot.setAttribute('aria-hidden', 'true');
          slot.querySelectorAll('video').forEach((v) => {
            v.preload = 'none';
            try {
              v.pause();
            } catch (_) {}
          });
        } else if (slot.getAttribute('aria-hidden') === 'true') {
          slot.style.display = slot.dataset.prevDisplay || '';
          slot.removeAttribute('aria-hidden');
        }
      });
  }

  async function managedAdFetch(url, options = {}) {
    const { dedupe, dedupeKey, timeoutMs, ...fetchOpts } = options;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && timeoutMs
        ? setTimeout(() => {
            try {
              controller.abort();
            } catch (_) {}
          }, timeoutMs)
        : null;

    try {
      return await fetch(url, {
        ...fetchOpts,
        signal: fetchOpts.signal || controller?.signal,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function emitLifecycleEvent(name, trigger, detail = {}) {
    const payload = {
      provider: 'ROBINS_ADS',
      websiteId: ROBINS_WEBSITE_ID,
      button: trigger || null,
      ...detail,
    };
    const target = trigger || window.__lastRobinsTrigger || document;
    try {
      target.dispatchEvent(new CustomEvent(name, { bubbles: true, detail: payload }));
      window.dispatchEvent(new CustomEvent(name, { detail: payload }));
    } catch (_) {}
  }

  function removeInAppSponsorModal() {
    document.getElementById('robins-inline-ad-modal')?.remove();
  }

  function openInAppSponsorModal(popupUrl, onCancel) {
    removeInAppSponsorModal();
    const overlay = document.createElement('div');
    overlay.id = 'robins-inline-ad-modal';
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:99999;background:rgba(8,8,10,0.95);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;';

    const card = document.createElement('div');
    card.style.cssText =
      'width:100%;max-width:460px;background:#141418;border:1px solid rgba(212,160,23,0.45);border-radius:16px;overflow:hidden;box-shadow:0 18px 48px rgba(0,0,0,0.75);display:flex;flex-direction:column;';

    const header = document.createElement('div');
    header.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid #26262c;background:#101014;';
    header.innerHTML =
      '<span style="font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#ffd24c;">◈ Sponsor Ad · Watch to Verify</span>';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = 'Close';
    closeBtn.style.cssText =
      'background:transparent;border:1px solid #3a3a42;color:#ccc;border-radius:8px;padding:5px 10px;font-size:12px;cursor:pointer;';
    closeBtn.addEventListener('click', () => {
      removeInAppSponsorModal();
      if (typeof onCancel === 'function') onCancel();
    });
    header.appendChild(closeBtn);

    const frame = document.createElement('iframe');
    frame.src = popupUrl;
    frame.allow = 'autoplay; fullscreen';
    frame.referrerPolicy = 'no-referrer-when-downgrade';
    frame.style.cssText = 'width:100%;height:380px;border:0;background:#0b0b0d;';

    const footer = document.createElement('div');
    footer.style.cssText =
      'padding:12px 16px;background:#101014;border-top:1px solid #26262c;display:flex;flex-direction:column;gap:8px;text-align:center;';

    const openLink = document.createElement('a');
    openLink.href = popupUrl;
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.className = 'button button-primary';
    openLink.style.cssText =
      'width:100%;text-align:center;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;padding:10px 14px;font-size:13px;font-weight:700;';
    openLink.textContent = 'Open Sponsor Ad in Browser Tab ↗';

    const hint = document.createElement('p');
    hint.style.cssText = 'margin:0;font-size:11.5px;color:#999;';
    hint.textContent = 'Watch the sponsor ad above — your reward verifies automatically.';

    footer.appendChild(openLink);
    footer.appendChild(hint);

    card.appendChild(header);
    card.appendChild(frame);
    card.appendChild(footer);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  function resetTriggerButton(trigger) {
    document.body.classList.remove('robins-ad-processing');
    if (!trigger) return;
    delete trigger.dataset.robinsLoading;
    delete trigger.dataset.rsLoading;
    trigger.disabled = false;
    if (trigger.dataset.originalHtml) {
      trigger.innerHTML = trigger.dataset.originalHtml;
    }
    const note = trigger.parentElement?.querySelector('.robins-processing-note');
    if (note) note.remove();
  }

  function setTriggerStatus(trigger, label) {
    if (!trigger) return;
    if (!trigger.dataset.originalHtml) {
      trigger.dataset.originalHtml = trigger.innerHTML;
    }
    trigger.dataset.robinsLoading = 'true';
    trigger.disabled = true;
    trigger.innerHTML = `<span class="btn-spinner"></span><span>${label}</span>`;
    document.body.classList.add('robins-ad-processing');

    const container = trigger.parentElement;
    if (container) {
      let note = container.querySelector('.robins-processing-note');
      if (!note) {
        note = document.createElement('div');
        note.className = 'robins-processing-note';
        container.appendChild(note);
      }
      note.innerHTML = `<span class="btn-spinner" style="width:12px;height:12px;border-top-color:#f0c44d;border-color:rgba(240,196,77,0.25);"></span><span>${label}</span>`;
    }
  }

  function normalizePurpose(rawPurpose, hasEpisodeTarget) {
    const normalized = String(rawPurpose || '').trim().toUpperCase();
    if (
      ['EPISODE_UNLOCK', 'UNLOCK_EPISODE', 'DIRECT_EPISODE_UNLOCK'].includes(normalized) ||
      (!normalized && hasEpisodeTarget)
    ) {
      return 'DIRECT_EPISODE_UNLOCK';
    }
    return 'PROMO_REWARD';
  }

  function dispatchRewardVerified(trigger, payload) {
    const detail = {
      provider: 'ROBINS_ADS',
      websiteId: ROBINS_WEBSITE_ID,
      verified: true,
      ...payload,
    };

    const target = trigger || window.__lastRobinsTrigger || document;
    window.__lastRobinsTrigger = null;
    emitLifecycleEvent('robins:rewarded', target, detail);
  }

  async function pollRewardUntilTerminal({ rewardId, purpose, targetId, popupWindow, trigger, inlineModal }) {
    const startedAt = Date.now();
    const baseStatusUrl = `/api/ads/rewards/${encodeURIComponent(rewardId)}/status`;

    return new Promise((resolve, reject) => {
      let finished = false;
      let closedCheckCount = 0;
      let inFlight = false;
      let currentAbort = null;
      let timer = null;

      const cleanup = () => {
        finished = true;
        activeImmediateCheck = null;
        if (timer) clearInterval(timer);
        if (currentAbort) {
          try {
            currentAbort.abort();
          } catch (_) {}
          currentAbort = null;
        }
        activeSession = null;
        removeInAppSponsorModal();
        resetTriggerButton(trigger);
        try {
          if (popupWindow && !popupWindow.closed) popupWindow.close();
        } catch (_) {}
      };

      const checkStatus = async (forceCheck = false) => {
        if (finished || inFlight) return;

        if (Date.now() - startedAt > MAX_POLL_DURATION_MS) {
          cleanup();
          emitLifecycleEvent('robins:error', trigger, { reason: 'timeout' });
          reject(new Error('Ad session timed out. Please try again.'));
          return;
        }

        const popupClosed = Boolean(popupWindow && popupWindow.closed);
        if (document.hidden && !forceCheck && !popupClosed && !inlineModal) {
          return;
        }

        inFlight = true;
        currentAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;

        try {
          const res = await managedAdFetch(`${baseStatusUrl}?_=${Date.now()}`, {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: getAuthHeaders(),
            signal: currentAbort?.signal,
            timeoutMs: 10000,
          });

          const json = await res.json().catch(() => ({}));
          const data = json?.data || json || {};

          if (!res.ok) {
            cleanup();
            emitLifecycleEvent('robins:error', trigger, { reason: 'status_error' });
            reject(new Error(json?.message || 'Could not verify ad completion.'));
            return;
          }

          if (data.status === 'verified' && data.verified !== false) {
            cleanup();
            const result = {
              rewardId,
              transactionId: rewardId,
              purpose: data.purpose || purpose,
              targetId: data.targetId || targetId,
              verified: true,
            };
            dispatchRewardVerified(trigger, result);
            resolve(result);
            return;
          }

          if (data.status === 'expired' || data.status === 'rejected') {
            cleanup();
            emitLifecycleEvent('robins:closed', trigger, { status: data.status });
            reject(
              new Error(
                data.status === 'expired'
                  ? 'Ad expired before completion. Please try again.'
                  : 'Ad watch could not be verified.'
              )
            );
            return;
          }

          if (popupWindow && popupWindow.closed && !inlineModal) {
            closedCheckCount += 1;
            if (closedCheckCount >= 2) {
              cleanup();
              emitLifecycleEvent('robins:closed', trigger, { reason: 'popup_closed' });
              reject(new Error('Ad closed before completion. Watch the full ad to unlock.'));
            }
          }
        } catch (_) {
          // Keep polling on transient network hiccup
        } finally {
          currentAbort = null;
          inFlight = false;
        }
      };

      activeImmediateCheck = () => checkStatus(true);
      timer = setInterval(() => checkStatus(false), POLL_INTERVAL_MS);
    });
  }

  async function runInAppInterstitialFallback(trigger, { purpose, targetId }) {
    if (!window.RobinAds || typeof window.RobinAds.showInterstitial !== 'function') {
      throw new Error('Sponsor video player unavailable.');
    }

    setTriggerStatus(trigger, 'Playing sponsor video...');
    const result = await window.RobinAds.showInterstitial();

    const granted = Boolean(
      result &&
        (result.rewardGranted === true ||
          result.verified === true ||
          result.completed === true ||
          result.status === 'verified' ||
          result.status === 'completed')
    );

    if (!granted) {
      throw new Error(result?.error || 'Watch the full ad to claim your reward.');
    }

    const resolvedRewardId = result.rewardId || result.transactionId || `sdk_${Date.now()}`;
    const payload = {
      rewardId: resolvedRewardId,
      transactionId: resolvedRewardId,
      token: result.token || null,
      purpose,
      targetId,
      verified: true,
    };

    resetTriggerButton(trigger);
    dispatchRewardVerified(trigger, payload);
    return payload;
  }

  async function launchRewardedAd(options = {}) {
    const trigger = options.trigger || window.__lastRobinsTrigger || null;
    if (activeSession) return activeSession;

    const inferredEpisodeId =
      options.episodeId ||
      trigger?.dataset?.episodeId ||
      trigger?.closest?.('[data-episode-id]')?.dataset?.episodeId ||
      (trigger?.dataset?.action === 'waterfall-ad-unlock' ? window.state?.currentEpisode?._id : null) ||
      null;

    const purpose = normalizePurpose(
      options.purpose || trigger?.dataset?.purpose,
      Boolean(inferredEpisodeId)
    );

    const rawTargetId =
      options.targetId ||
      inferredEpisodeId ||
      trigger?.dataset?.targetId ||
      trigger?.dataset?.rewardId ||
      trigger?.dataset?.id ||
      null;

    const targetId = purpose === 'DIRECT_EPISODE_UNLOCK' ? rawTargetId : rawTargetId || 'watch_ads';

    if (trigger && trigger.dataset) {
      trigger.dataset.robinsRewarded = 'true';
      if (purpose === 'DIRECT_EPISODE_UNLOCK' && targetId) {
        trigger.dataset.action = 'waterfall-ad-unlock';
        trigger.dataset.episodeId = targetId;
      } else {
        trigger.dataset.purpose = 'PROMO_REWARD';
        if (rawTargetId) trigger.dataset.rewardId = rawTargetId;
      }
    }

    if (purpose === 'DIRECT_EPISODE_UNLOCK' && !targetId) {
      const err = new Error('Missing episode ID for direct episode ad unlock.');
      showStatusToast(err.message, 'error');
      throw err;
    }

    const coins = purpose === 'PROMO_REWARD' ? 5 : 0;

    setTriggerStatus(trigger, 'Starting sponsor ad...');
    emitLifecycleEvent('robins:start', trigger, { purpose, targetId });

    let popup = null;
    if (!isTelegramWebApp()) {
      try {
        popup = window.open(
          'about:blank',
          'robinads_reward',
          'width=480,height=640,menubar=no,toolbar=no,location=no,status=no'
        );
        if (popup && !popup.closed) {
          popup.document.write(
            '<!doctype html><html><body style="margin:0;background:#0d0d0d;color:#f5f5f5;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;padding:20px;"><div><div style="font-size:28px;color:#d4a017;margin-bottom:10px;">◈</div><p style="margin:0;font-size:15px;">Loading sponsor ad...</p></div></body></html>'
          );
        }
      } catch (_) {
        popup = null;
      }
    }

    const task = (async () => {
      try {
        if (isTelegramWebApp() && window.RobinAds?.showInterstitial) {
          return await runInAppInterstitialFallback(trigger, { purpose, targetId });
        }

        const createRes = await managedAdFetch('/api/ads/rewards/create', {
          method: 'POST',
          credentials: 'include',
          headers: getAuthHeaders(),
          body: JSON.stringify({ purpose, targetId, coins }),
          timeoutMs: 15000,
        });

        const createJson = await createRes.json().catch(() => ({}));
        const session = createJson?.data || createJson || {};
        const sessionId = session.id || session.rewardId || session._id;
        const popupUrl = session.popup_url || session.popupUrl || session.url;

        if (!createRes.ok || !sessionId || !popupUrl) {
          try {
            if (popup && !popup.closed) popup.close();
          } catch (_) {}
          throw new Error(
            createJson?.message || 'No sponsor ad available right now. Please try again.'
          );
        }

        let usingInlineModal = false;
        if (popup && !popup.closed) {
          try {
            popup.location.href = popupUrl;
          } catch (_) {
            usingInlineModal = true;
          }
        } else if (window.RobinAds?.showInterstitial) {
          return await runInAppInterstitialFallback(trigger, { purpose, targetId });
        } else {
          usingInlineModal = true;
        }

        if (usingInlineModal) {
          openInAppSponsorModal(popupUrl, () => {
            if (typeof activeImmediateCheck === 'function') {
              activeImmediateCheck();
            }
          });
        }

        setTriggerStatus(trigger, 'Watching sponsor ad... Finish to verify');

        return await pollRewardUntilTerminal({
          rewardId: sessionId,
          purpose,
          targetId,
          popupWindow: usingInlineModal ? null : popup,
          trigger,
          inlineModal: usingInlineModal,
        });
      } catch (err) {
        try {
          if (popup && !popup.closed) popup.close();
        } catch (_) {}
        removeInAppSponsorModal();
        resetTriggerButton(trigger);
        emitLifecycleEvent('robins:error', trigger, { message: err.message });
        showStatusToast(err.message || 'Could not complete sponsor ad.', 'error');
        throw err;
      } finally {
        activeSession = null;
      }
    })();

    activeSession = task;
    return task;
  }

  function findRewardedTrigger(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const direct = target.closest(REWARDED_TRIGGER_SELECTOR);
    if (direct) return direct;

    const btn = target.closest('button, [role="button"]');
    if (!btn) return null;
    const label = (btn.textContent || '').trim();
    if (/^watch\s+ad(\b|\s)/i.test(label)) {
      return btn;
    }
    return null;
  }

  async function refresh() {
    syncPassiveAdSlots();
    document.querySelectorAll(REWARDED_TRIGGER_SELECTOR).forEach((el) => {
      if (
        (el.dataset.robinsLoading === 'true' || el.dataset.rsLoading === 'true') &&
        !activeSession &&
        !el.dataset.robinsVerifying
      ) {
        resetTriggerButton(el);
      }
    });
  }

  function initAds() {
    if (window.__afriStoryAdsInitialized) return;
    window.__afriStoryAdsInitialized = true;

    syncPassiveAdSlots();

    document.addEventListener(
      'click',
      (event) => {
        const trigger = findRewardedTrigger(event.target);
        if (!trigger || trigger.disabled || trigger.dataset.robinsLoading === 'true') return;

        event.preventDefault();
        event.stopPropagation();
        window.__lastRobinsTrigger = trigger;
        launchRewardedAd({ trigger }).catch(() => {});
      },
      true
    );

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && typeof activeImmediateCheck === 'function') {
        activeImmediateCheck();
      }
    });

    window.addEventListener('focus', () => {
      if (typeof activeImmediateCheck === 'function') {
        activeImmediateCheck();
      }
    });

    window.addEventListener('message', (event) => {
      if (typeof activeImmediateCheck !== 'function') return;
      const data = event?.data;
      if (!data) return;
      const serialized = typeof data === 'string' ? data : JSON.stringify(data);
      if (/robin|verified|reward|completed/i.test(serialized)) {
        activeImmediateCheck();
      }
    });

    window.addEventListener('hashchange', syncPassiveAdSlots);
    window.addEventListener('afristory:data-mode-changed', syncPassiveAdSlots);
    window.addEventListener('afristory:datamode', syncPassiveAdSlots);
  }

  window.AfriStoryAds = {
    launchRewardedAd,
    showRewardedAd: launchRewardedAd,
    requestRewardedAd: launchRewardedAd,
    showSponsoredMessage: launchRewardedAd,
    refresh,
    initAds,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAds, { once: true });
  } else {
    initAds();
  }
})();
