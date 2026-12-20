/* Popup / options page for AchLocalizer. */
(function () {
  "use strict";

  const api = globalThis.browser ?? globalThis.chrome;
  const DEFAULT_URL = "https://gorplaynowa.github.io/achlocalizer-catalog/v2/index.json";
  const OLD_DEFAULT_URL = "https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json";
  const ALLOWED_BY_MANIFEST = new Set([
    "https://gorplaynowa.github.io",
    "https://cdn.jsdelivr.net",
    "https://raw.githubusercontent.com",
  ]);

  const el = (id) => document.getElementById(id);
  const enabled = el("enabled");
  const language = el("language");
  const catalogUrl = el("catalogUrl");
  const cacheTtl = el("cacheTtl");
  const defaultProfile = el("defaultProfile");
  const status = el("status");

  function fillProfiles(settings, cachedIndex) {
    const profiles = (cachedIndex && cachedIndex.profiles) || {};
    const ids = Object.keys(profiles).sort((a, b) => {
      const pa = profiles[a] || {}, pb = profiles[b] || {};
      return String(pa.created_at || "").localeCompare(String(pb.created_at || "")) ||
        String(pa.team || a).localeCompare(String(pb.team || b), "ru") || a.localeCompare(b);
    });
    defaultProfile.innerHTML = '<option value="">Авто (первый в списке)</option>';
    for (const id of ids) {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = (profiles[id] && profiles[id].team) || id;
      defaultProfile.appendChild(option);
    }
    const wanted = settings.defaultProfile || "";
    if (wanted && ids.includes(wanted)) defaultProfile.value = wanted;
  }
  const cacheInfo = el("cacheInfo");

  function setStatus(text, kind) {
    status.textContent = text || "";
    status.className = "status" + (kind ? " " + kind : "");
  }

  function storageGet(keys) {
    return api.storage.local.get(keys);
  }

  async function load() {
    const stored = await storageGet({ achloc_settings: null });
    const settings = Object.assign(
      { enabled: true, language: "russian", defaultProfile: "", catalogUrl: DEFAULT_URL, cacheTtlMinutes: 360 },
      stored.achloc_settings || {}
    );
    const all = await storageGet(null);
    const latestKey = Object.keys(all)
      .filter((k) => k.startsWith("achloc_index:"))
      .sort((a, b) => ((all[b] && all[b].fetchedAt) || 0) - ((all[a] && all[a].fetchedAt) || 0))[0];
    fillProfiles(settings, latestKey && all[latestKey] ? all[latestKey].data : null);
    let migrated = false;
    if (!settings.catalogUrl || settings.catalogUrl === OLD_DEFAULT_URL) {
      settings.catalogUrl = DEFAULT_URL;
      migrated = true;
    }
    if (migrated) await api.storage.local.set({ achloc_settings: settings });
    enabled.checked = Boolean(settings.enabled);
    language.value = settings.language;
    catalogUrl.value = settings.catalogUrl;
    const ttl = String(settings.cacheTtlMinutes);
    if (!Array.from(cacheTtl.options).some((o) => o.value === ttl)) {
      const option = document.createElement("option");
      option.value = ttl;
      option.textContent = "каждые " + ttl + " мин";
      cacheTtl.appendChild(option);
    }
    cacheTtl.value = ttl;
    await refreshCacheInfo();
  }

  async function refreshCacheInfo() {
    const all = await storageGet(null);
    const keys = Object.keys(all);
    const indexKeys = keys.filter((k) => k.startsWith("achloc_index:"));
    const translationKeys = keys.filter((k) => k.startsWith("achloc_translation:"));
    if (!indexKeys.length && !translationKeys.length) {
      cacheInfo.textContent = "Кэш каталога пока пуст — он загрузится при открытии страницы достижений.";
      return;
    }
    const latest = indexKeys
      .map((k) => all[k])
      .filter((v) => v && v.fetchedAt)
      .sort((a, b) => b.fetchedAt - a.fetchedAt)[0];
    const when = latest ? new Date(latest.fetchedAt).toLocaleString("ru-RU") : "—";
    const entries = latest && latest.data && Array.isArray(latest.data.entries) ? latest.data.entries.length : 0;
    cacheInfo.textContent =
      "В кэше: " + entries + " перевод(ов), обновлён " + when + "; скачанных файлов: " + translationKeys.length + ".";
  }

  function parseAndValidateUrl(value) {
    let url;
    try {
      url = new URL(value.trim());
    } catch (err) {
      throw new Error("Некорректный адрес каталога");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("Адрес каталога должен начинаться с https:// или http://");
    }
    return url;
  }

  el("save").addEventListener("click", async () => {
    let url;
    try {
      url = parseAndValidateUrl(catalogUrl.value);
    } catch (err) {
      setStatus(err.message, "error");
      return;
    }
    const origin = url.origin;
    if (!ALLOWED_BY_MANIFEST.has(origin)) {
      try {
        const granted = await api.permissions.request({ origins: [origin + "/*"] });
        if (!granted) {
          setStatus("Нет разрешения на доступ к " + origin + " — каталог не загрузится.", "error");
          return;
        }
        ALLOWED_BY_MANIFEST.add(origin);
      } catch (err) {
        setStatus("Не удалось запросить доступ: " + (err && err.message ? err.message : err), "error");
        return;
      }
    }
    const settings = {
      enabled: enabled.checked,
      language: language.value,
      defaultProfile: defaultProfile.value,
      catalogUrl: url.toString(),
      cacheTtlMinutes: Math.max(0, parseInt(cacheTtl.value, 10) || 360),
    };
    await api.storage.local.set({ achloc_settings: settings });
    setStatus("Сохранено. Обновите страницу достижений Steam Community.", "ok");
    await refreshCacheInfo();
  });

  el("clearCache").addEventListener("click", async () => {
    const all = await storageGet(null);
    const keys = Object.keys(all).filter(
      (k) => k.startsWith("achloc_index:") || k.startsWith("achloc_translation:")
    );
    if (keys.length) await api.storage.local.remove(keys);
    setStatus("Кэш каталога очищен.", "ok");
    await refreshCacheInfo();
  });

  load().catch((err) => setStatus("Ошибка загрузки настроек: " + err, "error"));
})();
