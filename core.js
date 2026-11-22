'use strict';
/*
 * Pure logic shared by app.js and the tests (no direct DOM/localStorage access;
 * everything is injected so it can run under Node).
 */
(function (root) {
  const LS_PRO = 'wic_pro_unlocked';
  const LS_COUNT = 'wic_free_count'; // JSON {date, n} -- iap mode only
  const LS_FIRST_RUN = 'wic_first_run';
  const LS_FIRST_VERSION = 'wic_first_version';
  const LS_TOTAL_OK = 'wic_total_ok';
  const LS_REVIEW_ASKED = 'wic_review_asked';
  const REVIEW_AFTER = 10; // ask once total successful conversions exceed this

  function dateKey(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function createCore(opts) {
    const mode = opts.mode;            // 'free' | 'iap'
    const storage = opts.storage;      // localStorage-like
    const productId = opts.productId || '';
    const version = opts.version || '1.0.0';
    const freeLimit = opts.freeLimit || 5;
    const now = opts.now || (() => new Date());

    const todayKey = () => dateKey(now());

    // First-run record (write-once) — used in phase 2 to recognise v1.x users.
    function recordFirstRun() {
      if (!storage.getItem(LS_FIRST_RUN)) storage.setItem(LS_FIRST_RUN, todayKey());
      if (!storage.getItem(LS_FIRST_VERSION)) storage.setItem(LS_FIRST_VERSION, version);
    }

    // ----- iap-mode quota (kept for phase 2; not used in 'free') -----
    function isPro() { return storage.getItem(LS_PRO) === '1'; }
    function usedToday() {
      try {
        const raw = JSON.parse(storage.getItem(LS_COUNT) || 'null');
        if (raw && raw.date === todayKey()) return raw.n | 0;
      } catch (_) { /* corrupted -> 0 */ }
      return 0;
    }
    function bumpUsed(n) {
      storage.setItem(LS_COUNT, JSON.stringify({ date: todayKey(), n: usedToday() + n }));
    }
    function remainingFree() {
      if (mode === 'free') return Infinity;
      return isPro() ? Infinity : Math.max(0, freeLimit - usedToday());
    }

    // ----- review prompt -----
    function totalOk() { return parseInt(storage.getItem(LS_TOTAL_OK) || '0', 10) || 0; }
    function addOk(n) { storage.setItem(LS_TOTAL_OK, String(totalOk() + n)); }
    function reviewEnabled() { return !!productId; }
    // Show only: ProductId set, never asked, total > threshold, and this run had 0 errors.
    function shouldAskReview(runOk, runErrors) {
      if (!reviewEnabled()) return false;
      if (storage.getItem(LS_REVIEW_ASKED) === '1') return false;
      if (runOk <= 0 || runErrors > 0) return false;
      return totalOk() > REVIEW_AFTER;
    }
    function markReviewAsked() { storage.setItem(LS_REVIEW_ASKED, '1'); }
    function reviewUrl() { return 'ms-windows-store://review/?ProductId=' + encodeURIComponent(productId); }

    // ----- batch runner -----
    // items: {status, ...}; convertFn(item) -> Promise (rejects on failure).
    // Returns {ok, errors, blocked, askReview}.
    async function runBatch(items, convertFn, hooks) {
      hooks = hooks || {};
      let ok = 0, errors = 0, blocked = 0;
      for (const item of items) {
        if (item.status !== 'pending' && item.status !== 'blocked') continue;
        if (remainingFree() <= 0) { // never true in 'free'
          item.status = 'blocked'; blocked++;
          if (hooks.update) hooks.update(item);
          continue;
        }
        item.status = 'converting';
        if (hooks.update) hooks.update(item);
        try {
          await convertFn(item);
          item.status = 'done'; ok++;
          addOk(1);
          if (mode === 'iap' && !isPro()) bumpUsed(1);
        } catch (err) {
          item.status = 'error';
          item.error = 'Could not decode/convert this file. ' + (err && err.message ? err.message : '');
          errors++;
        }
        if (hooks.update) hooks.update(item);
      }
      return { ok, errors, blocked, askReview: shouldAskReview(ok, errors) };
    }

    // ----- DOM shaping -----
    function applyMode(doc) {
      if (mode !== 'free') return;
      for (const id of ['quota', 'paywall', 'unlockBtn']) {
        const el = doc.getElementById(id);
        if (el) el.remove();
      }
    }

    return {
      mode, recordFirstRun, isPro, usedToday, bumpUsed, remainingFree, totalOk,
      shouldAskReview, markReviewAsked, reviewUrl, reviewEnabled, runBatch, applyMode,
    };
  }

  const api = { createCore, LS_PRO, LS_COUNT, LS_FIRST_RUN, LS_FIRST_VERSION, LS_TOTAL_OK, LS_REVIEW_ASKED, REVIEW_AFTER };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WicCore = api;
})(typeof self !== 'undefined' ? self : this);
