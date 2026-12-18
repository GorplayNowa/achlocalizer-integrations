/* Content script: replaces achievement names/descriptions on Steam Community
 * stats pages using the shared AchLocalizer catalog.  Read-only for Steam.
 */
(function () {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const core = globalThis.AchLocCore;
  if (!api || !api.storage || !core) return;

  let currentConfig = null;
  let currentMap = new Map();
  let currentData = null;
  let currentTranslation = null;
  let observer = null;
  let started = false;
  let refreshTimer = null;

  function log(...args) {
    if (currentConfig && currentConfig.debug) console.info("[AchLocalizer]", ...args);
  }

  async function loadSettings() {
    const stored = await api.storage.local.get({ achloc_settings: null });
    return Object.assign({}, core.DEFAULT_SETTINGS, stored.achloc_settings || {});
  }

  async function fetchText(url) {
    const response = await api.runtime.sendMessage({ type: "achloc:fetchText", url });
    if (!response || !response.ok) {
      throw new Error((response && response.error) || "не удалось загрузить " + url);
    }
    return response.text;
  }

  function appIdFromUrl() {
    const match = location.pathname.match(/\/(?:stats|achievements)\/(\d+)/);
    return match ? match[1] : null;
  }

  function readLegacySsrData() {
    const el = document.getElementById("valve-ssr-data");
    if (!el || !el.textContent) return null;
    try {
      return JSON.parse(el.textContent);
    } catch (err) {
      log("не удалось разобрать valve-ssr-data", err);
      return null;
    }
  }

  // New Steam Community pages (e.g. /achievements/<appid>) delete the
  // #valve-ssr-data script during hydration and keep the payload in the page's
  // window.SSR instead.  page-bridge.js runs in the MAIN world and forwards
  // window.SSR to this isolated world via DOM events; legacy pages are read
  // directly as before.
  function readSsrData() {
    const legacy = readLegacySsrData();
    if (legacy) return Promise.resolve(legacy);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        document.removeEventListener("achloc:ssr-data", onData);
        resolve(value);
      };
      const onData = (event) => {
        try {
          finish(JSON.parse(event.detail));
        } catch (err) {
          log("не удалось разобрать SSR-данные от page-bridge", err);
          finish(null);
        }
      };
      document.addEventListener("achloc:ssr-data", onData);
      document.dispatchEvent(new Event("achloc:request-ssr"));
      setTimeout(() => finish(readLegacySsrData()), 3000);
    });
  }

  async function getIndex(settings, { refresh, force }) {
    const key = core.catalogCacheKey(settings.catalogUrl);
    const stored = await api.storage.local.get({ [key]: null });
    const cached = stored[key];
    const ttlMs = Math.max(0, Number(settings.cacheTtlMinutes || 0)) * 60 * 1000;
    const fresh = cached && Date.now() - cached.fetchedAt < ttlMs;
    if (cached && fresh && !refresh && !force) {
      return core.validateIndex(cached.data);
    }
    try {
      const text = await fetchText(settings.catalogUrl);
      const data = core.validateIndex(JSON.parse(text));
      const official = String(settings.catalogUrl).startsWith(core.OFFICIAL_CATALOG_PREFIX);
      if (official) {
        let signature = null;
        try {
          signature = await fetchText(settings.catalogUrl + ".sig");
        } catch (err) {
          throw new Error("Каталог не подписан: не удалось загрузить index.json.sig");
        }
        if (!core.verifyIndexSignature(text, signature)) {
          throw new Error("Подпись каталога недействительна (index.json.sig)");
        }
      }
      await api.storage.local.set({ [key]: { fetchedAt: Date.now(), data } });
      return data;
    } catch (err) {
      if (cached) {
        log("каталог недоступен, используется кэш", err);
        return core.validateIndex(cached.data);
      }
      throw err;
    }
  }

  async function getTranslation(settings, index, entry, { refresh, force }) {
    const sha = String(entry.sha256 || "").toLowerCase();
    const key = core.translationCacheKey(sha);
    const stored = await api.storage.local.get({ [key]: null });
    if (stored[key] && !refresh && !force) {
      return core.validateTranslation(stored[key], entry.app_id, entry.language);
    }
    let url = "";
    try {
      url = core.resolveCatalogUrl(settings.catalogUrl, index.base_url, entry.path);
    } catch (err) {
      /* handled below */
    }
    try {
      const text = await fetchText(url);
      const actual = await core.sha256Hex(text);
      if (actual !== sha) {
        throw new Error("SHA-256 перевода не совпадает с каталогом");
      }
      const raw = JSON.parse(text);
      const data = core.validateTranslation(raw, entry.app_id, entry.language);
      await api.storage.local.set({ [key]: data });
      return data;
    } catch (err) {
      if (stored[key]) {
        log("не удалось обновить перевод, используется кэш", err);
        return core.validateTranslation(stored[key], entry.app_id, entry.language);
      }
      throw err;
    }
  }

  function scheduleApply() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      apply();
    }, 120);
  }

  function apply() {
    if (!started || currentMap.size === 0 || !currentData || !currentTranslation) return;
    try {
      const stats = core.applyAchievementTranslations(document, currentData, currentTranslation, log);
      if (stats.replaced > 0) {
        log("переведено элементов: " + stats.replaced + " (строк: " + stats.matched + ", неоднозначных: " + stats.ambiguous + ")");
      }
    } catch (err) {
      log("ошибка применения перевода", err);
    }
  }

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "characterData" || mutation.addedNodes.length > 0) {
          scheduleApply();
          break;
        }
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  async function setup() {
    try {
      const settings = await loadSettings();
      const debug = /[?&]achloc_debug=1/.test(location.search);
      currentConfig = Object.assign({}, settings, { debug: debug || settings.debug === true });
      if (!settings.enabled) {
        log("выключено в настройках");
        return;
      }
      const ssr = await readSsrData();
      if (!ssr) {
        log("SSR-данные страницы не найдены");
        return;
      }
      const achievementData = core.parseSsrAchievements(ssr);
      if (!achievementData) {
        log("данные достижений не найдены на странице");
        return;
      }
      const appId = String(achievementData.appid || appIdFromUrl() || "");
      if (!appId) return;
      let index;
      let translation;
      try {
        index = await getIndex(settings, { refresh: false, force: false });
        const entry = core.selectCatalogEntry(index, appId, settings.language);
        if (!entry) {
          log("в каталоге нет перевода для App ID " + appId + " (" + settings.language + ")");
          return;
        }
        translation = await getTranslation(settings, index, entry, { refresh: false, force: false });
      } catch (err) {
        log("каталог недоступен", err);
        return;
      }
      currentData = achievementData;
      currentTranslation = translation;
      const result = core.buildReplacementMap(achievementData, translation);
      currentMap = result.map;
      core.resetRowBindings();
      started = true;
      log(
        "перевод " + appId + " (" + settings.language + "): достижений в каталоге " +
          result.matched + " из " + result.total
      );
      if (currentMap.size === 0) return;
      apply();
      startObserver();
    } catch (err) {
      log("ошибка инициализации", err);
    }
  }

  // React can replace the page content after hydration; the observer handles it.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", setup, { once: true });
  } else {
    setup();
  }
  window.addEventListener("popstate", () => {
    currentMap = new Map();
    started = false;
    setup();
  });
  window.addEventListener("hashchange", () => {
    currentMap = new Map();
    started = false;
    setup();
  });
})();
