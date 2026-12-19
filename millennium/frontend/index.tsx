import { definePlugin, Field, usePluginConfig } from "millennium";
import { useEffect, useState } from "react";
import {
  DEFAULT_CATALOG_URL,
  OFFICIAL_CATALOG_PREFIX,
  applySchemaTranslations,
  resolveCatalogUrl,
  sha256Hex,
  validateIndex,
  validateTranslation,
  verifyIndexSignature,
  type CatalogEntry,
  type SteamSchemaData,
  type TranslationMap,
} from "./catalog";

declare const backend: any;

const LANGUAGES: Array<[string, string]> = [
  ["russian", "Русский"],
  ["english", "English"],
  ["ukrainian", "Українська"],
  ["german", "Deutsch"],
  ["french", "Français"],
  ["spanish", "Español"],
  ["italian", "Italiano"],
  ["polish", "Polski"],
  ["portuguese", "Português"],
  ["brazilian", "Português (Brasil)"],
  ["turkish", "Türkçe"],
  ["czech", "Čeština"],
  ["japanese", "日本語"],
  ["korean", "한국어"],
  ["schinese", "简体中文"],
  ["tchinese", "繁體中文"],
];

interface PluginConfig {
  enabled: boolean;
  language: string;
  catalogUrl: string;
}

let config: PluginConfig = {
  enabled: true,
  language: "russian",
  catalogUrl: DEFAULT_CATALOG_URL,
};
let translations: Record<string, TranslationMap> = {};
let statusText = "Загрузка настроек…";
let loadGeneration = 0;
let activeLoadKey = "";
let loadedKey = "";
let translationsKey = "";
let cacheSaved = false;
let reloadScheduled = false;
let pendingSchemas: Array<{ appId: string; schema: SteamSchemaData }> = [];

const CACHE_KEY = "achlocalizer.translations.v1";
const RELOAD_GUARD_KEY = "achlocalizer.reloadGuard.v1";

function errorText(err: any): string {
  return err && err.message ? String(err.message) : String(err);
}

function storage(): Storage | null {
  try {
    const s = (globalThis as any).localStorage;
    return s && typeof s.getItem === "function" ? (s as Storage) : null;
  } catch (err) {
    return null;
  }
}

function configKey(cfg: PluginConfig): string {
  return cfg.language.toLowerCase() + "|" + cfg.catalogUrl;
}

function readCache(cfg: PluginConfig): Record<string, TranslationMap> | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      parsed.version !== 1 ||
      String(parsed.catalogUrl || "") !== cfg.catalogUrl ||
      String(parsed.language || "").toLowerCase() !== cfg.language.toLowerCase() ||
      !parsed.translations ||
      typeof parsed.translations !== "object"
    ) {
      return null;
    }
    return parsed.translations as Record<string, TranslationMap>;
  } catch (err) {
    return null;
  }
}

function writeCache(cfg: PluginConfig, maps: Record<string, TranslationMap>): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(
      CACHE_KEY,
      JSON.stringify({
        version: 1,
        catalogUrl: cfg.catalogUrl,
        language: cfg.language.toLowerCase(),
        savedAt: new Date().toISOString(),
        translations: maps,
      })
    );
    return true;
  } catch (err) {
    console.warn("[AchLocalizer] не удалось сохранить кэш каталога", err);
    return false;
  }
}

function useCachedTranslations(cfg: PluginConfig): boolean {
  const key = configKey(cfg);
  if (translationsKey === key) return Object.keys(translations).length > 0;
  const cached = readCache(cfg);
  translations = cached || {};
  translationsKey = key;
  if (cached) {
    const games = Object.keys(cached).length;
    console.info("[AchLocalizer] кэш каталога: " + games + " (" + cfg.language + ")");
    return games > 0;
  }
  return false;
}

function applyPendingSchemas(): void {
  if (!pendingSchemas.length) return;
  let applied = 0;
  const left: Array<{ appId: string; schema: SteamSchemaData }> = [];
  for (const item of pendingSchemas) {
    const map = translations[item.appId];
    if (map) {
      applySchemaTranslations(item.schema, map);
      applied += 1;
    } else {
      left.push(item);
    }
  }
  pendingSchemas = left;
  if (applied > 0) {
    console.info("[AchLocalizer] перевод применён к уже открытым схемам: " + applied);
    scheduleUiRefresh();
  }
}

function scheduleUiRefresh(): void {
  if (reloadScheduled || !cacheSaved) return;
  const g = globalThis as any;
  try {
    const session = g.sessionStorage;
    if (session && session.getItem(RELOAD_GUARD_KEY)) return;
    if (session) session.setItem(RELOAD_GUARD_KEY, "1");
  } catch (err) {
    return;
  }
  reloadScheduled = true;
  setTimeout(() => {
    try {
      if (g.location && typeof g.location.reload === "function") g.location.reload();
    } catch (err) {
      console.warn("[AchLocalizer] не удалось обновить интерфейс Steam", err);
    }
  }, 400);
}

async function fetchText(url: string): Promise<string> {
  // Прямой fetch в CEF Steam UI быстрый и параллельный; Lua backend — запасной путь
  // (и для окружений, где внешний fetch ограничен CSP/CORS).
  if (typeof fetch === "function") {
    try {
      const response = await fetch(url, { cache: "no-store", credentials: "omit", redirect: "follow" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return await response.text();
    } catch (err) {
      console.warn("[AchLocalizer] fetch fallback на backend: " + errorText(err));
    }
  }
  const raw = await backend.fetchText(url);
  const response = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!response || !response.ok) {
    throw new Error(response && response.error ? String(response.error) : "ошибка загрузки " + url);
  }
  return String(response.text ?? "");
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function run(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  }
  const runners: Promise<void>[] = [];
  for (let i = 0; i < Math.min(limit, Math.max(1, items.length)); i++) runners.push(run());
  await Promise.all(runners);
  return results;
}

// Синхронно поднимаем последний проверенный кэш ещё до первого разбора схемы Steam.
useCachedTranslations(config);

async function loadTranslations(cfg: PluginConfig, key: string): Promise<void> {
  const generation = ++loadGeneration;
  if (!cfg.enabled) {
    statusText = "Переводы выключены";
    activeLoadKey = "";
    return;
  }
  statusText = "Загрузка каталога…";
  try {
    const indexText = await fetchText(cfg.catalogUrl);
    const index = validateIndex(JSON.parse(indexText));
    if (cfg.catalogUrl.startsWith(OFFICIAL_CATALOG_PREFIX)) {
      let signature = "";
      try {
        signature = await fetchText(cfg.catalogUrl + ".sig");
      } catch (err) {
        throw new Error("Каталог не подписан: не удалось загрузить index.json.sig");
      }
      if (!verifyIndexSignature(indexText, signature)) {
        throw new Error("Подпись каталога недействительна (index.json.sig)");
      }
    }
    const entries = index.entries.filter(
      (entry) => String(entry.language || "").toLowerCase() === cfg.language.toLowerCase()
    );
    const next: Record<string, TranslationMap> = {};
    await mapLimit(entries, 8, async (entry: CatalogEntry) => {
      const url = resolveCatalogUrl(cfg.catalogUrl, index.base_url, entry.path);
      const text = await fetchText(url);
      const actual = await sha256Hex(text);
      const expected = String(entry.sha256 || "").toLowerCase();
      if (actual && expected && actual !== expected) {
        throw new Error("SHA-256 не совпадает: " + entry.path);
      }
      const data = JSON.parse(text);
      const map = validateTranslation(data, entry);
      next[String(entry.app_id)] = map;
    });
    if (generation !== loadGeneration) return;
    translations = next;
    translationsKey = key;
    loadedKey = key;
    activeLoadKey = "";
    cacheSaved = writeCache(cfg, next);
    const games = Object.keys(translations).length;
    statusText = games
      ? "Загружено переводов: " + games + " (" + cfg.language + ")"
      : "В каталоге пока нет переводов на языке " + cfg.language;
    console.info("[AchLocalizer] " + statusText);
    if (pendingSchemas.length) applyPendingSchemas();
  } catch (err) {
    if (generation !== loadGeneration) return;
    activeLoadKey = "";
    const cachedCount = Object.keys(translations).length;
    statusText =
      (cachedCount ? "Ошибка каталога (используется кэш): " : "Ошибка каталога: ") + errorText(err);
    console.error("[AchLocalizer] catalog load failed", err);
  }
}

/** @ffi */
export function reloadConfig(enabled: boolean, language: string, catalogUrl: string): void {
  config = {
    enabled: enabled !== false,
    language: String(language || "russian"),
    catalogUrl: String(catalogUrl || DEFAULT_CATALOG_URL),
  };
  const key = configKey(config);
  useCachedTranslations(config);
  if (!config.enabled) {
    statusText = "Переводы выключены";
    return;
  }
  if (key === loadedKey || key === activeLoadKey) {
    const games = Object.keys(translations).length;
    if (games && (key === translationsKey && !loadedKey)) {
      statusText = "Кэш: " + games + " (" + config.language + "), обновление…";
    }
    return;
  }
  activeLoadKey = key;
  void loadTranslations(config, key);
}

/**
 * Called from the backend hook around Steam's achievement schema parser.
 * Must be synchronous: return the (mutated) schema object or the original one.
 */
/** @ffi */
export function translateSteamSchema(appId: string, _language: string, schema: SteamSchemaData): SteamSchemaData {
  if (!config.enabled || !schema) return schema;
  const key = String(appId);
  const map = translations[key];
  if (!map) {
    if (
      schema &&
      Array.isArray(schema.groups) &&
      pendingSchemas.length < 64 &&
      !pendingSchemas.some((item) => item.appId === key && item.schema === schema)
    ) {
      pendingSchemas.push({ appId: key, schema });
    }
    return schema;
  }
  return applySchemaTranslations(schema, map);
}

export function currentStatus(): string {
  return statusText;
}

async function initializePlugin(): Promise<void> {
  try {
    const raw = await backend.getConfigJson();
    const stored = typeof raw === "string" ? JSON.parse(raw) : raw;
    reloadConfig(stored.enabled, stored.language, stored.catalogUrl);
  } catch (err) {
    console.error("[AchLocalizer] failed to read backend config", err);
    reloadConfig(true, "russian", DEFAULT_CATALOG_URL);
  }
}

function SettingsContent() {
  const [enabled, setEnabled] = usePluginConfig<boolean>("enabled");
  const [language, setLanguage] = usePluginConfig<string>("language");
  const [catalogUrl, setCatalogUrl] = usePluginConfig<string>("catalogUrl");
  const [status, setStatus] = useState(statusText);
  useEffect(() => {
    const timer = setInterval(() => setStatus(currentStatus()), 1000);
    return () => clearInterval(timer);
  }, []);
  const isEnabled = enabled !== false;
  const currentLanguage = language ?? "russian";
  const currentUrl = catalogUrl ?? DEFAULT_CATALOG_URL;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "4px 0" }}>
      <Field
        label="Переводить достижения"
        description="Подменять названия и описания достижений из общего каталога AchLocalizer в интерфейсе Steam."
        bottomSeparator="standard"
      >
        <input
          type="checkbox"
          checked={isEnabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
      </Field>
      <Field
        label="Язык перевода"
        description="Переводы какого языка показывать (независимо от языка интерфейса Steam)."
        bottomSeparator="standard"
      >
        <select
          value={currentLanguage}
          onChange={(event) => setLanguage(event.target.value)}
          style={{ minWidth: "220px" }}
        >
          {LANGUAGES.map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Адрес каталога"
        description="URL файла index.json каталога. По умолчанию — общий каталог AchLocalizer на GitHub Pages."
        bottomSeparator="standard"
      >
        <input
          type="url"
          value={currentUrl}
          onChange={(event) => setCatalogUrl(event.target.value)}
          style={{ width: "100%", minWidth: "320px" }}
          spellCheck={false}
        />
      </Field>
      <Field label="Статус" description={status} bottomSeparator="none" />
      <div style={{ opacity: 0.65, fontSize: "12px", lineHeight: 1.45 }}>
        Плагин не изменяет файлы Steam и не требует автономного режима. Изменения языка или
        адреса каталога применяются после повторного открытия страницы достижений.
      </div>
    </div>
  );
}

const PluginIcon = () => (
  <span style={{ fontWeight: 800, fontSize: "14px", lineHeight: 1 }}>A</span>
);

export default definePlugin(() => {
  void initializePlugin();
  return {
    title: "AchLocalizer",
    icon: <PluginIcon />,
    content: <SettingsContent />,
  };
});
