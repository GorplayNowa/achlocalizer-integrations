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

function errorText(err: any): string {
  return err && err.message ? String(err.message) : String(err);
}

async function fetchText(url: string): Promise<string> {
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

async function loadTranslations(cfg: PluginConfig): Promise<void> {
  const generation = ++loadGeneration;
  if (!cfg.enabled) {
    statusText = "Переводы выключены";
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
    await mapLimit(entries, 6, async (entry: CatalogEntry) => {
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
    const games = Object.keys(translations).length;
    statusText = games
      ? "Загружено переводов: " + games + " (" + cfg.language + ")"
      : "В каталоге пока нет переводов на языке " + cfg.language;
    console.info("[AchLocalizer] " + statusText);
  } catch (err) {
    if (generation !== loadGeneration) return;
    statusText = "Ошибка каталога: " + errorText(err);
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
  void loadTranslations(config);
}

/**
 * Called from the backend hook around Steam's achievement schema parser.
 * Must be synchronous: return the (mutated) schema object or the original one.
 */
/** @ffi */
export function translateSteamSchema(appId: string, _language: string, schema: SteamSchemaData): SteamSchemaData {
  if (!config.enabled || !schema) return schema;
  const map = translations[String(appId)];
  if (!map) return schema;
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
