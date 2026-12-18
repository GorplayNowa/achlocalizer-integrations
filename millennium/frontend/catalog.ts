/* Pure catalog helpers for the AchLocalizer Millennium plugin. */

import nacl from "tweetnacl";

export const DEFAULT_CATALOG_URL =
  "https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json";
export const CATALOG_FORMAT = "achlocalizer-catalog";
export const TRANSLATION_FORMAT = "achlocalizer-translation";
export const CATALOG_PUBLIC_KEY_HEX =
  "aa2121d05bb42bc0af7283936994c3d8f1c43300576bb635391e4fe9d49ad970";
export const OFFICIAL_CATALOG_PREFIX =
  "https://gorplaynowa.github.io/achlocalizer-catalog/";

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) return null;
    out[i] = byte;
  }
  return out;
}

function base64ToBytes(text: string): Uint8Array | null {
  try {
    const binary = atob(text.trim());
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch (err) {
    return null;
  }
}

export function verifyIndexSignature(indexText: string, signatureText: string): boolean {
  const pub = hexToBytes(CATALOG_PUBLIC_KEY_HEX);
  const sig = base64ToBytes(signatureText);
  if (!pub || !sig || sig.length !== 64) return false;
  try {
    return nacl.sign.detached.verify(new TextEncoder().encode(indexText), sig, pub);
  } catch (err) {
    return false;
  }
}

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
