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
  let currentEntries = [];
  let currentSelection = null;
  let appChoices = {};
  let needsReset = false;
  let pickerElement = null;
  let observer = null;
  let started = false;
  let refreshTimer = null;

  function log(...args) {
    if (currentConfig && currentConfig.debug) console.info("[AchLocalizer]", ...args);
  }

  async function loadSettings() {
    const stored = await api.storage.local.get({ achloc_settings: null, achloc_app_choices: null });
    appChoices = stored.achloc_app_choices || {};
    const settings = Object.assign({}, core.DEFAULT_SETTINGS, stored.achloc_settings || {});
    const oldDefault = "https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json";
    if (!settings.catalogUrl || settings.catalogUrl === oldDefault) {
      settings.catalogUrl = core.DEFAULT_SETTINGS.catalogUrl;
      try {
        await api.storage.local.set({ achloc_settings: Object.assign({}, stored.achloc_settings || {}, { catalogUrl: settings.catalogUrl }) });
      } catch (err) {}
    }
    return settings;
  }

  function currentAppId() {
    const data = currentData;
    return String((data && data.appid) || appIdFromUrl() || "");
  }

  function stylePicker(root) {
    // Minimal inline styles; page/theme variables keep the control neutral.
    root.style.display = "inline-flex";
    root.style.position = "relative";
    root.style.marginLeft = "8px";
    root.style.font = "inherit";
    root.style.color = "inherit";
    root.style.verticalAlign = "middle";
  }

  function removePicker() {
    if (pickerElement && pickerElement.parentNode) pickerElement.parentNode.removeChild(pickerElement);
    pickerElement = null;
  }

  function findAchievementsHeading() {
    try {
      const nodes = document.querySelectorAll("h1, h2, h3, h4");
      for (const node of nodes) {
        const text = (node.textContent || "").trim();
        if (/^(Достижения|Achievements)$/i.test(text)) return node;
      }
    } catch (err) {}
    return null;
  }

  function renderPicker() {
    if (currentEntries.length <= 1) {
      removePicker();
      return;
    }
    const heading = findAchievementsHeading();
    if (!heading || !heading.parentNode) return;
    const selected = currentSelection || currentEntries[0];
    removePicker();
    const root = document.createElement("span");
    root.id = "achloc-profile-picker";
    stylePicker(root);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = (selected.team || selected.profile_id) + " ▾";
    button.style.font = "inherit";
    button.style.color = "inherit";
    button.style.background = "transparent";
    button.style.border = "1px solid currentColor";
    button.style.borderRadius = "4px";
    button.style.padding = "2px 8px";
    button.style.cursor = "pointer";
    button.style.opacity = "0.9";
    const menu = document.createElement("span");
    menu.style.position = "absolute";
    menu.style.top = "100%";
    menu.style.left = "0";
    menu.style.marginTop = "4px";
    menu.style.minWidth = "140px";
    menu.style.display = "none";
    menu.style.zIndex = "9999";
    menu.style.background = "var(--main-bg-color, #1b2838)";
    menu.style.color = "inherit";
    menu.style.border = "1px solid currentColor";
    menu.style.borderRadius = "4px";
    menu.style.padding = "4px 0";
    menu.style.boxShadow = "0 4px 14px rgba(0,0,0,0.35)";
    for (const entry of currentEntries) {
      const item = document.createElement("button");
      item.type = "button";
      item.textContent = entry.team || entry.profile_id;
      item.style.display = "block";
      item.style.width = "100%";
      item.style.textAlign = "left";
      item.style.font = "inherit";
      item.style.color = "inherit";
      item.style.background = "transparent";
      item.style.border = "0";
      item.style.padding = "4px 12px";
      item.style.cursor = "pointer";
      if (entry.profile_id === selected.profile_id) item.style.fontWeight = "700";
      item.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        menu.style.display = "none";
        chooseProfile(entry.profile_id);
      });
      menu.appendChild(item);
    }
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      menu.style.display = menu.style.display === "none" ? "block" : "none";
    });
    root.appendChild(button);
    root.appendChild(menu);
    heading.parentNode.insertBefore(root, heading.nextSibling);
    pickerElement = root;
  }

  async function chooseProfile(profileId) {
    const appId = currentAppId();
    if (!appId) return;
    appChoices[appId] = profileId;
    await api.storage.local.set({ achloc_app_choices: appChoices });
    const settings = await loadSettings();
    const index = await getIndex(settings, { refresh: false, force: false });
    const entry = core.selectCatalogEntry(index, appId, settings.language, {
      appChoice: profileId,
      defaultProfile: settings.defaultProfile,
    });
    if (!entry) return;
    try {
      const translation = await getTranslation(settings, index, entry, { refresh: false, force: false });
      currentSelection = entry;
      currentTranslation = translation;
      const result = core.buildReplacementMap(currentData, translation);
      currentMap = result.map;
      needsReset = true;
      core.resetRowBindings();
      apply();
      renderPicker();
      log("выбран перевод " + appId + ": " + (entry.team || entry.profile_id));
    } catch (err) {
      log("не удалось переключить перевод", err);
    }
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
      return core.validateTranslation(stored[key], entry.app_id, entry.language, entry.profile_id);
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
      const data = core.validateTranslation(raw, entry.app_id, entry.language, entry.profile_id);
      await api.storage.local.set({ [key]: data });
      return data;
    } catch (err) {
      if (stored[key]) {
        log("не удалось обновить перевод, используется кэш", err);
        return core.validateTranslation(stored[key], entry.app_id, entry.language, entry.profile_id);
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
      if (needsReset) {
        core.resetAchievementTexts();
        needsReset = false;
      }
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
        currentEntries = core.listCatalogEntries(index, appId, settings.language);
        const entry = core.selectCatalogEntry(index, appId, settings.language, {
          appChoice: appChoices[appId],
          defaultProfile: settings.defaultProfile,
        });
        if (!entry) {
          log("в каталоге нет перевода для App ID " + appId + " (" + settings.language + ")");
          return;
        }
        currentSelection = entry;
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
      renderPicker();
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
    currentEntries = [];
    currentSelection = null;
    started = false;
    removePicker();
    setup();
  });
  window.addEventListener("hashchange", () => {
    currentMap = new Map();
    currentEntries = [];
    currentSelection = null;
    started = false;
    removePicker();
    setup();
  });
})();
