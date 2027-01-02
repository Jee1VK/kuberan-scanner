/**
 * Kuberan Scanner — ota-updater.js (v1.8.4)
 * Self-hosted Over-The-Air (OTA) Live Update controller for Capacitor native APKs.
 * Fetches ota-manifest.json over HTTPS, verifies SHA-256 natively, stages in background,
 * and applies seamlessly on user tap or next cold start with automatic crash rollback.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KuberanOta = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MANIFEST_URL = 'https://jee1vk.github.io/kuberan-scanner/ota-manifest.json';
  var BUNDLED_VERSION = '1.8.4';
  var AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;
  var LAST_CHECK_KEY = 'kuberan_scanner_ota_last_check_ts';

  var isChecking = false;

  function compareSemver(a, b) {
    var pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
    var pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
    for (var i = 0; i < 3; i++) {
      var da = pa[i] || 0;
      var db = pb[i] || 0;
      if (da !== db) return da - db;
    }
    return 0;
  }

  function getNativePlugin() {
    if (typeof window === 'undefined') return null;
    var cap = window.Capacitor;
    if (!cap || !cap.Plugins || !cap.Plugins.OtaUpdater) return null;
    if (typeof cap.isNativePlatform === 'function' && !cap.isNativePlatform()) return null;
    return cap.Plugins.OtaUpdater;
  }

  function safeGetTs() {
    try { return parseInt(localStorage.getItem(LAST_CHECK_KEY), 10) || 0; } catch (e) { return 0; }
  }

  function safeSetTs(ts) {
    try { localStorage.setItem(LAST_CHECK_KEY, String(ts)); } catch (e) {}
  }

  function notifyToast(msg, type) {
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast(msg, type || '');
    }
  }

  async function checkForUpdate(options) {
    options = options || {};
    var manual = !!options.manual;
    var plugin = getNativePlugin();

    if (!plugin) {
      if (manual && 'serviceWorker' in navigator) {
        try {
          var reg = await navigator.serviceWorker.getRegistration();
          if (reg) await reg.update();
        } catch (e) {}
      }
      return { status: 'web-pwa', version: BUNDLED_VERSION };
    }

    if (isChecking) return { status: 'busy' };
    var now = Date.now();
    if (!manual && (now - safeGetTs()) < AUTO_CHECK_INTERVAL_MS) {
      return { status: 'throttled' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (manual) notifyToast('Offline — connect to internet to check updates', 'error');
      return { status: 'offline' };
    }

    isChecking = true;
    var btnForce = document.getElementById('btn-force-update');
    if (manual && btnForce) btnForce.disabled = true;
    try {
      var st = await plugin.getStatus();
      var currentVersion = (st && st.currentVersion) ? st.currentVersion : BUNDLED_VERSION;
      var nativeVersion = (st && st.nativeVersion) ? st.nativeVersion : BUNDLED_VERSION;

      var resp = await fetch(MANIFEST_URL + '?t=' + now, { cache: 'no-store' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      var manifest = await resp.json();
      safeSetTs(now);

      if (!manifest || !manifest.version || !manifest.bundleUrl || !manifest.sha256) {
        throw new Error('Invalid OTA manifest');
      }

      if (manifest.minNativeVersion && compareSemver(nativeVersion, manifest.minNativeVersion) < 0) {
        if (manual) notifyToast('New APK version required (v' + manifest.minNativeVersion + '+)', 'error');
        return { status: 'native-update-required', version: manifest.version };
      }

      if (compareSemver(manifest.version, currentVersion) <= 0) {
        if (manual) notifyToast('Already on latest version v' + currentVersion, 'success');
        return { status: 'up-to-date', version: currentVersion };
      }

      if (manual) notifyToast('Downloading update v' + manifest.version + '...');
      await plugin.downloadAndStage({
        url: manifest.bundleUrl,
        version: manifest.version,
        sha256: manifest.sha256
      });

      if (manual) {
        notifyToast('Update v' + manifest.version + ' ready — reloading...', 'success');
        await plugin.applyUpdate({ reloadNow: true });
      } else {
        // Stage silently; will auto-apply on next cold start
        await plugin.applyUpdate({ reloadNow: false });
        notifyToast('Update v' + manifest.version + ' ready — will apply on next launch', 'success');
      }

      return { status: 'staged', version: manifest.version };
    } catch (err) {
      if (manual) notifyToast('Update check failed: ' + (err && err.message ? err.message : 'network error'), 'error');
      return { status: 'error', error: err && err.message ? err.message : String(err) };
    } finally {
      isChecking = false;
      if (btnForce) btnForce.disabled = false;
    }
  }

  async function init() {
    var plugin = getNativePlugin();
    if (!plugin) return;

    // Hook "Update App" button immediately (before async native bridge calls)
    var btnUpdate = document.getElementById('btn-force-update');
    if (btnUpdate) {
      btnUpdate.addEventListener('click', function (e) {
        e.stopImmediatePropagation();
        checkForUpdate({ manual: true });
      }, true);
    }

    // Immediately confirm healthy boot to disarm the 12s crash-rollback watchdog
    try {
      await plugin.notifyAppReady();
    } catch (e) {}

    // Update version badge in Settings modal safely without innerHTML
    try {
      var st = await plugin.getStatus();
      var verEl = document.getElementById('app-version-display');
      if (verEl && st && st.currentVersion) {
        verEl.textContent = 'Kuberan Scanner ';
        var strong = document.createElement('strong');
        strong.textContent = 'v' + st.currentVersion;
        verEl.appendChild(strong);
        verEl.appendChild(document.createTextNode(st.isOtaActive ? ' (OTA)' : ' (APK)'));
      }
    } catch (e) {}

    // Silent background check 4 seconds after launch
    setTimeout(function () {
      checkForUpdate({ manual: false });
    }, 4000);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  return {
    checkForUpdate: checkForUpdate,
    compareSemver: compareSemver,
    BUNDLED_VERSION: BUNDLED_VERSION
  };
});
