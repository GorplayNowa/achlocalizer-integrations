/* Pure catalog helpers for the AchLocalizer Millennium plugin. */

export const DEFAULT_CATALOG_URL =
  "https://achlocalizer.github.io/achlocalizer-catalog/v1/index.json";
export const CATALOG_FORMAT = "achlocalizer-catalog";
export const TRANSLATION_FORMAT = "achlocalizer-translation";

export interface CatalogEntry {
  app_id: string;
  game?: string;
  language: string;
  version?: string;
  updated_at?: string;
  path: string;
  sha256: string;
  size?: number;
  achievements?: number;
  fields?: number;
  authors?: string[];
  license?: string;
}

export interface CatalogIndex {
  format: string;
  format_version: number;
  generated_at?: string;
  base_url?: string;
  entries: CatalogEntry[];
}

export interface TranslationEntry {
  title?: string;
  description?: string;
}

export type TranslationMap = Record<string, TranslationEntry>;

export interface SteamAchievement {
  api_name?: string;
  name?: string;
  description?: string;
  [key: string]: unknown;
}

export interface SteamAchievementGroup {
  id?: string | number;
  name?: string;
  achievements?: SteamAchievement[];
  [key: string]: unknown;
}

export interface SteamSchemaData {
  appid?: string | number;
  language?: string;
  groups?: SteamAchievementGroup[];
  [key: string]: unknown;
}

export function validateIndex(data: any): CatalogIndex {
  if (!data || typeof data !== "object" || data.format !== CATALOG_FORMAT) {
    throw new Error("Некорректный формат index.json каталога");
  }
  if (Number(data.format_version) !== 1 || !Array.isArray(data.entries)) {
    throw new Error("Неподдерживаемая версия каталога");
  }
  return data as CatalogIndex;
}

export function validateTranslation(data: any, entry: CatalogEntry): TranslationMap {
  if (!data || typeof data !== "object" || data.format !== TRANSLATION_FORMAT) {
    throw new Error("Некорректный формат файла перевода");
  }
  if (Number(data.format_version) !== 1) {
    throw new Error("Неподдерживаемая версия перевода");
  }
  if (String(data.app_id) !== String(entry.app_id)) {
    throw new Error("App ID перевода не совпадает с каталогом");
  }
  if (
    entry.language &&
    String(data.language || "").toLowerCase() !== String(entry.language).toLowerCase()
  ) {
    throw new Error("Язык перевода не совпадает с каталогом");
  }
  if (!data.entries || typeof data.entries !== "object") {
    throw new Error("В переводе нет entries");
  }
  return data.entries as TranslationMap;
}

export function resolveCatalogUrl(indexUrl: string, baseUrl: string | undefined, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  let base = (baseUrl || "").trim();
  if (!base) base = indexUrl.replace(/[^/]*$/, "");
  if (!base.endsWith("/")) base += "/";
  return base + path.replace(/^\/+/, "");
}

export async function sha256Hex(text: string): Promise<string> {
  const subtle = (globalThis as any).crypto && (globalThis as any).crypto.subtle;
  if (!subtle) return "";
  const data = new TextEncoder().encode(text);
  const digest = await subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Replace achievement/group names and descriptions in the schema object
 * returned by Steam's GetGameAchievements parser.  Entries are matched by
 * api_name (groups by `__group__/<id>`); missing translations keep the
 * original Steam text.  The object is modified in place and returned.
 */
export function applySchemaTranslations(schema: SteamSchemaData, map: TranslationMap): SteamSchemaData {
  if (!schema || !Array.isArray(schema.groups) || !map) return schema;
  for (const group of schema.groups) {
    if (!group) continue;
    const groupEntry = map["__group__/" + String(group.id)];
    if (groupEntry && typeof groupEntry.title === "string" && groupEntry.title.trim() && group.name) {
      group.name = groupEntry.title;
    }
    if (!Array.isArray(group.achievements)) continue;
    for (const ach of group.achievements) {
      if (!ach || !ach.api_name) continue;
      const entry = map[ach.api_name];
      if (!entry) continue;
      if (typeof entry.title === "string" && entry.title.trim() && ach.name) {
        ach.name = entry.title;
      }
      if (
        typeof entry.description === "string" &&
        entry.description.trim() &&
        ach.description
      ) {
        ach.description = entry.description;
      }
    }
  }
  return schema;
}
