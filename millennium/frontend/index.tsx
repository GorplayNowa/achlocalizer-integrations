import { definePlugin, Field, routerHook, usePluginConfig } from "millennium";
import { useEffect, useState } from "react";
import {
  DEFAULT_CATALOG_URL,
  OFFICIAL_CATALOG_PREFIX,
  applySchemaTranslations,
  listCatalogEntries,
  resolveCatalogUrl,
  selectCatalogEntry,
  sha256Hex,
  validateIndex,
  validateTranslation,
  verifyIndexSignature,
  type CatalogEntry,
  type CatalogIndex,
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
  defaultProfile: string;
  catalogUrl: string;
}

let config: PluginConfig = {
  enabled: true,
  language: "russian",
  defaultProfile: "",
  catalogUrl: DEFAULT_CATALOG_URL,
};
let indexData: CatalogIndex | null = null;
let translations: Record<string, Record<string, TranslationMap>> = {};
let installedProfiles: Record<string, string> = {};
let appChoices: Record<string, string> = {};
let statusText = "Загрузка настроек…";
let loadGeneration = 0;
let activeLoadKey = "";
let loadedKey = "";
let translationsKey = "";
let cacheSaved = false;
let reloadScheduled = false;
let pendingSchemas: Array<{ appId: string; schema: SteamSchemaData }> = [];
let originalSnapshots: Record<string, Array<{ api_name: string; name: string; description: string }>> = {};

const CACHE_KEY = "achlocalizer.translations.v2";
const CHOICES_KEY = "achlocalizer.appChoices.v1";
const RELOAD_GUARD_KEY = "achlocalizer.reloadGuard.v1";
const ORIGINAL_PROFILE = "__original__";
const STYLE_ID = "achlocalizer-picker-style";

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

function loadChoices(): Record<string, string> {
  const s = storage();
  if (!s) return {};
  try {
    const data = JSON.parse(s.getItem(CHOICES_KEY) || "{}");
    return data && typeof data === "object" ? data : {};
  } catch (err) {
    return {};
  }
}

function saveChoices(): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(CHOICES_KEY, JSON.stringify(appChoices));
  } catch (err) {
    console.warn("[AchLocalizer] не удалось сохранить выбор команды", err);
  }
}

function configKey(cfg: PluginConfig): string {
  return cfg.language.toLowerCase() + "|" + cfg.catalogUrl;
}

interface CachedCatalog {
  index: CatalogIndex;
  translations: Record<string, Record<string, TranslationMap>>;
}

function readCache(cfg: PluginConfig): CachedCatalog | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      parsed.version !== 2 ||
      String(parsed.catalogUrl || "") !== cfg.catalogUrl ||
      String(parsed.language || "").toLowerCase() !== cfg.language.toLowerCase() ||
      !parsed.index ||
      !parsed.translations ||
      typeof parsed.translations !== "object"
    ) {
      return null;
    }
    return { index: validateIndex(parsed.index), translations: parsed.translations };
  } catch (err) {
    return null;
  }
}

function writeCache(cfg: PluginConfig, index: CatalogIndex, maps: Record<string, Record<string, TranslationMap>>): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(
      CACHE_KEY,
      JSON.stringify({
        version: 2,
        catalogUrl: cfg.catalogUrl,
        language: cfg.language.toLowerCase(),
        savedAt: new Date().toISOString(),
        index,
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
  if (translationsKey === key) return Boolean(indexData) && Object.keys(translations).length > 0;
  const cached = readCache(cfg);
  indexData = cached ? cached.index : null;
  translations = cached ? cached.translations : {};
  translationsKey = key;
  if (cached) {
    const games = Object.keys(cached.translations).length;
    console.info("[AchLocalizer] кэш каталога: " + games + " (" + cfg.language + ")");
    return games > 0;
  }
  return false;
}

function isOriginalSelected(appId: string): boolean {
  const choice = appChoices[appId];
  if (choice === ORIGINAL_PROFILE) return true;
  if (!choice && config.defaultProfile === ORIGINAL_PROFILE) return true;
  return false;
}

function selectEntry(appId: string, language: string): CatalogEntry | null {
  if (!indexData) return null;
  if (isOriginalSelected(appId)) return null;
  return selectCatalogEntry(indexData, appId, language, {
    appChoice: appChoices[appId],
    defaultProfile: config.defaultProfile === ORIGINAL_PROFILE ? "" : config.defaultProfile,
    installedProfile: installedProfiles[appId],
  });
}

function mapForEntry(entry: CatalogEntry | null): TranslationMap | null {
  if (!entry) return null;
  return (translations[String(entry.app_id)] || {})[String(entry.profile_id)] || null;
}

function applyPendingSchemas(): void {
  if (!pendingSchemas.length) return;
  let applied = 0;
  const left: Array<{ appId: string; schema: SteamSchemaData }> = [];
  for (const item of pendingSchemas) {
    const map = mapForEntry(selectEntry(item.appId, config.language));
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
    scheduleUiRefresh(false);
  }
}

function scheduleUiRefresh(force: boolean): void {
  if (reloadScheduled || (!cacheSaved && !force)) return;
  const g = globalThis as any;
  if (!force) {
    try {
      const session = g.sessionStorage;
      if (session && session.getItem(RELOAD_GUARD_KEY)) return;
      if (session) session.setItem(RELOAD_GUARD_KEY, "1");
    } catch (err) {
      return;
    }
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

appChoices = loadChoices();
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
    const next: Record<string, Record<string, TranslationMap>> = {};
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
      const appId = String(entry.app_id);
      if (!next[appId]) next[appId] = {};
      next[appId][String(entry.profile_id)] = map;
    });
    if (generation !== loadGeneration) return;
    indexData = index;
    translations = next;
    translationsKey = key;
    loadedKey = key;
    activeLoadKey = "";
    cacheSaved = writeCache(cfg, index, next);
    const games = Object.keys(translations).length;
    statusText = games
      ? "Загружено переводов: " + games + " (" + cfg.language + ")"
      : "В каталоге пока нет переводов на языке " + cfg.language;
    console.info("[AchLocalizer] " + statusText);
    if (pendingSchemas.length) applyPendingSchemas();
    updatePicker();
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
export function reloadConfig(enabled: boolean, language: string, catalogUrl: string, defaultProfile?: string): void {
  config = {
    enabled: enabled !== false,
    language: String(language || "russian"),
    defaultProfile: String(defaultProfile || ""),
    catalogUrl: String(catalogUrl || DEFAULT_CATALOG_URL),
  };
  const key = configKey(config);
  useCachedTranslations(config);
  updatePicker();
  if (!config.enabled) {
    statusText = "Переводы выключены";
    return;
  }
  if (key === loadedKey || key === activeLoadKey) {
    if (!loadedKey) {
      const games = Object.keys(translations).length;
      if (games) statusText = "Кэш: " + games + " (" + config.language + "), обновление…";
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
  if (key && lastSchemaAppId !== key) {
    lastSchemaAppId = key;
    setTimeout(() => updatePicker(), 50);
  }
  if (key && schema && Array.isArray(schema.groups)) {
    if (!originalSnapshots[key]) {
      const snap: Array<{ api_name: string; name: string; description: string }> = [];
      for (const group of schema.groups || []) {
        for (const ach of (group && group.achievements) || []) {
          if (!ach || !ach.api_name) continue;
          snap.push({ api_name: String(ach.api_name), name: String(ach.name || ""), description: String(ach.description || "") });
        }
      }
      if (snap.length) originalSnapshots[key] = snap;
    }
    const saved = originalSnapshots[key] || [];
    const byApi = new Map(saved.map((x) => [x.api_name, x]));
    for (const group of schema.groups || []) {
      for (const ach of (group && group.achievements) || []) {
        if (!ach || !ach.api_name) continue;
        const orig = byApi.get(String(ach.api_name));
        if (!orig) continue;
        if (typeof ach.name === "string") ach.name = orig.name;
        if (typeof ach.description === "string") ach.description = orig.description;
      }
    }
  }
  if (isOriginalSelected(key)) return schema;
  const map = mapForEntry(selectEntry(key, config.language));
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

// ----------------------------------------------------------------------
// Inline profile picker next to the achievements block

/** @ffi */



// ----------------------------------------------------------------------

let pickerSlots: Array<{ kind: string; root: HTMLElement; menu: HTMLElement; key: string; heading: HTMLElement }> = [];
let pickerTimer: ReturnType<typeof setTimeout> | null = null;
let pickerDiag = "";
let lastSchemaAppId = "";
let mainDoc: Document | null = null;
let pickerObserver: MutationObserver | null = null;
let pickerPoll: ReturnType<typeof setInterval> | null = null;

function pageAppId(): string {
  try {
    const g = globalThis as any;
    const root = mainDoc || g.document;
    const href = String((root && root.defaultView && root.defaultView.location && root.defaultView.location.href) || (g.location && g.location.href) || "");
    let m = href.match(/\/apps\/(\d+)/);
    if (m) return m[1];
    if (!root) return lastSchemaAppId;
    const attr = root.querySelector && root.querySelector("[data-appid]");
    if (attr) {
      const id = attr.getAttribute("data-appid");
      if (id && /^\d+$/.test(id)) return id;
    }
    const links = (root.querySelectorAll && root.querySelectorAll("a[href]")) || [];
    for (const a of links) {
      const hrefAttr = String(a.getAttribute("href") || "");
      m = hrefAttr.match(/\/app\/(\d+)/) || hrefAttr.match(/\/apps\/(\d+)/);
      if (m) return m[1];
    }
    const imgs = (root.querySelectorAll && root.querySelectorAll("img")) || [];
    for (const img of imgs) {
      const src = String(img.getAttribute("src") || img.src || "");
      m = src.match(/\/apps\/(\d+)\//) || src.match(/apps\/(\d+)\//);
      if (m) return m[1];
    }
    const all = (root.querySelectorAll && root.querySelectorAll("*")) || [];
    for (const el of all) {
      const style = String(el.getAttribute && (el.getAttribute("style") || ""));
      m = style.match(/\/apps\/(\d+)\//);
      if (m) return m[1];
      const srcset = String(el.getAttribute && (el.getAttribute("srcset") || ""));
      m = srcset.match(/\/apps\/(\d+)\//);
      if (m) return m[1];
    }
  } catch (err) {
    return lastSchemaAppId;
  }
  return lastSchemaAppId;
}

function pickerEntries(appId: string): CatalogEntry[] {
  if (!indexData) return [];
  return listCatalogEntries(indexData, appId, config.language);
}

function ensureStyle(doc: Document): void {
  if (doc.getElementById && doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.achloc-picker{position:relative;display:inline-flex;align-items:center;margin-left:8px;font:inherit;color:inherit;vertical-align:middle;z-index:5;line-height:1.2}
.achloc-picker-btn{display:inline-flex;align-items:center;box-sizing:border-box;font:inherit;font-size:inherit;color:inherit;cursor:pointer;padding:2px 8px;min-height:20px;border-radius:4px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;line-height:1.2;white-space:nowrap}
.achloc-picker-btn:hover,.achloc-picker-btn:focus-visible{background:color-mix(in srgb,currentColor 10%,transparent);outline:none}
.achloc-picker-menu{position:fixed;min-width:140px;padding:4px 0;border-radius:4px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:var(--achloc-menu-bg,var(--gpBackground-color,var(--dp-color-background,#1f232b)));color:inherit;box-shadow:var(--achloc-menu-shadow,0 4px 16px rgba(0,0,0,.35));z-index:2147483001;display:none}
.achloc-picker-menu.open{display:block}
.achloc-picker-item{display:block;width:100%;box-sizing:border-box;font:inherit;color:inherit;padding:4px 12px;cursor:pointer;white-space:nowrap;border:0;background:transparent;text-align:left}
.achloc-picker-item:hover,.achloc-picker-item:focus-visible{background:color-mix(in srgb,currentColor 10%,transparent);outline:none}
.achloc-picker-item[aria-checked="true"]{font-weight:700}
`;  (doc.head || doc.documentElement).appendChild(style);
}

function findAchievementsHeading(doc: Document): HTMLElement | null {
  const isHeading = (value: string) => {
    const text = value.replace(/\s+/g, " ").trim().toLowerCase();
    return /^(достижения|achievements)(\s*[:(].*)?$/.test(text);
  };
  const visible = (el: Element) => {
    try {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch (err) {
      return false;
    }
  };
  const all: Element[] = doc.querySelectorAll ? Array.from(doc.querySelectorAll("*")) : [];
  // Prefer the achievements card that also contains progress/list text (not the top-bar label).
  let block: Element | null = null;
  let blockLen = Number.MAX_SAFE_INTEGER;
  for (const el of all) {
    if (!visible(el)) continue;
    const text = el.textContent || "";
    if (text.length > 2500) continue;
    if (!/(достижения|achievements)/i.test(text)) continue;
    if (!/(получили|неполученные|полученные достижения|unlocked|unachieved)/i.test(text)) continue;
    if (text.length < blockLen) {
      block = el;
      blockLen = text.length;
    }
  }
  const exactHeading = (value: string) => {
    const text = value.replace(/\s+/g, " ").trim().toLowerCase();
    return text === "достижения" || text === "achievements";
  };
  const headingCandidates: HTMLElement[] = [];
  for (const node of all) {
    if (!visible(node)) continue;
    const text = (node.textContent || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 40 || !exactHeading(text)) continue;
    const hasChild = Array.from(node.children || []).some((c) => exactHeading(c.textContent || ""));
    if (!hasChild) headingCandidates.push(node as HTMLElement);
  }
  if (block) {
    const blockTop = block.getBoundingClientRect().top;
    let above: HTMLElement | null = null;
    let aboveTop = -Infinity;
    for (const node of headingCandidates) {
      const rect = node.getBoundingClientRect();
      if (rect.top <= blockTop + 8 && rect.top > aboveTop) {
        above = node;
        aboveTop = rect.top;
      }
    }
    if (above) return above;
    let inside: HTMLElement | null = null;
    let insideTop = Number.POSITIVE_INFINITY;
    for (const node of headingCandidates) {
      if (!block.contains(node)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.top < insideTop) {
        inside = node;
        insideTop = rect.top;
      }
    }
    if (inside) return inside;
    return block as HTMLElement;
  }
  if (headingCandidates.length) {
    headingCandidates.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return headingCandidates[0];
  }
  for (const node of all) {
    if (!visible(node)) continue;
    const text = (node.textContent || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 80 || !isHeading(text)) continue;
    const hasChild = Array.from(node.children || []).some((c) => isHeading((c.textContent || "").trim()));
    if (!hasChild) return node as HTMLElement;
  }
  return null;
}

function removePicker(): void {
  for (const slot of pickerSlots) {
    if (slot.root && slot.root.parentNode) slot.root.parentNode.removeChild(slot.root);
    if (slot.menu && slot.menu.parentNode) slot.menu.parentNode.removeChild(slot.menu);
  }
  pickerSlots = [];
}

function applySelectionToDom(appId: string): void {
  const doc = mainDoc;
  const snap = originalSnapshots[appId];
  if (!doc || !snap) return;
  const chosen = selectEntry(appId, config.language);
  const map = chosen ? mapForEntry(chosen) : null;
  const sourcesToTarget = new Map<string, string>();
  const conflicts = new Set<string>();
  const addMapping = (sources: string[], target: string) => {
    for (const source of sources) {
      const text = (source || "").trim();
      if (!text || text === target.trim()) continue;
      if (sourcesToTarget.has(text) && sourcesToTarget.get(text) !== target) conflicts.add(text);
      else sourcesToTarget.set(text, target);
    }
  };
  const allProfiles = translations[appId] || {};
  for (const item of snap) {
    const entry = map ? map[item.api_name] : null;
    const desiredTitle = entry && typeof entry.title === "string" && entry.title.trim() ? entry.title : item.name;
    const desiredDesc = entry && typeof entry.description === "string" && entry.description.trim() ? entry.description : item.description;
    const nameSources = [item.name];
    const descSources = [item.description];
    for (const pid of Object.keys(allProfiles)) {
      const e = (allProfiles[pid] || {})[item.api_name];
      if (e && typeof e.title === "string") nameSources.push(e.title);
      if (e && typeof e.description === "string") descSources.push(e.description);
    }
    addMapping(nameSources, desiredTitle);
    addMapping(descSources, desiredDesc);
  }
  for (const c of conflicts) sourcesToTarget.delete(c);
  try {
    const body = doc.body;
    if (!body) return;
    const walker = doc.createTreeWalker(body, 4);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const parent = node.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEXTAREA") continue;
      if (parent.closest && parent.closest(".achloc-picker,.achloc-picker-menu")) continue;
      const raw = node.nodeValue || "";
      const match = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
      if (!match) continue;
      const target = sourcesToTarget.get(match[2].trim());
      if (target) node.nodeValue = match[1] + target + match[3];
    }
  } catch (err) {
    console.warn("[AchLocalizer] applySelectionToDom failed", err);
  }
}

function selectProfile(appId: string, profileId: string): void {
  appChoices[appId] = profileId;
  saveChoices();
  console.info("[AchLocalizer] выбран перевод " + appId + ": " + profileId);
  applySelectionToDom(appId);
  removePicker();
  renderPicker();
}

function buildPicker(doc: Document, heading: HTMLElement, kind: string, appId: string, entries: CatalogEntry[], chosen: CatalogEntry | null, chosenId: string, slotKey: string): void {
  ensureStyle(doc);
  const root = doc.createElement("span");
  root.className = "achloc-picker";
  try {
    const win = doc.defaultView;
    if (win) {
      const bodyFont = win.getComputedStyle(doc.body).fontFamily || "inherit";
      const headingSize = win.getComputedStyle(heading).fontSize;
      root.style.fontFamily = bodyFont;
      root.style.fontSize = headingSize && headingSize !== "0px" ? headingSize : "14px";
    }
  } catch (err) {
    root.style.fontSize = "14px";
  }
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "achloc-picker-btn";
  button.textContent = (chosen ? (chosen.team || chosen.profile_id) : "Оригинал") + " ▾";
  const menu = doc.createElement("span");
  menu.className = "achloc-picker-menu";
  menu.style.display = "none";
  const makeItem = (label: string, id: string) => {
    const item = doc.createElement("button");
    item.type = "button";
    item.className = "achloc-picker-item";
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", String(id === chosenId));
    item.textContent = label;
    item.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      menu.classList.remove("open");
      menu.style.display = "none";
      if (id === chosenId) return;
      selectProfile(appId, id);
    });
    menu.appendChild(item);
  };
  makeItem("Оригинал", ORIGINAL_PROFILE);
  for (const entry of entries) makeItem(entry.team || entry.profile_id, String(entry.profile_id));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const willOpen = menu.style.display !== "block";
    for (const slot of pickerSlots) {
      slot.menu.classList.remove("open");
      slot.menu.style.display = "none";
    }
    if (willOpen) {
      const rect = button.getBoundingClientRect();
      menu.style.position = "fixed";
      menu.style.left = Math.max(8, Math.round(rect.left)) + "px";
      menu.style.top = Math.round(rect.bottom + 4) + "px";
      menu.style.zIndex = "2147483001";
      menu.classList.add("open");
      menu.style.display = "block";
      console.info("[AchLocalizer] picker menu opened at " + menu.style.left + "," + menu.style.top + " items=" + menu.children.length);
    }
  });
  const closeOnOutside = (event: Event) => {
    if (menu.contains(event.target as Node) || button.contains(event.target as Node)) return;
    menu.classList.remove("open");
    menu.style.display = "none";
  };
  doc.addEventListener("click", closeOnOutside);
  root.appendChild(button);
  const slot = { kind, root, menu, key: slotKey, heading };
  if (kind === "modal") {
    root.style.display = "flex";
    root.style.alignItems = "center";
    root.style.width = "fit-content";
    root.style.margin = "0 0 8px 0";
    if (heading.parentNode) heading.parentNode.insertBefore(root, heading);
    else doc.body.appendChild(root);
  } else if (heading.parentNode) {
    heading.parentNode.insertBefore(root, heading.nextSibling);
  }
  doc.body.appendChild(menu);
  pickerSlots.push(slot);
}

function isVisibleEl(el: Element): boolean {
  try {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  } catch (err) {
    return false;
  }
}

function findModalPickerTarget(doc: Document): HTMLElement | null {
  const all: Element[] = doc.querySelectorAll ? Array.from(doc.querySelectorAll("*")) : [];
  const markerRe = /^(глобальная статистика|global stats|global statistics|закрепить достижения|pin achievement|pin achievements)$/i;
  let modal: Element | null = null;
  for (const el of all) {
    if (!isVisibleEl(el)) continue;
    const t = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 50 || !markerRe.test(t)) continue;
    let cur: Element | null = el.parentElement;
    for (let i = 0; i < 12 && cur; i++) {
      if (isVisibleEl(cur)) {
        const r = cur.getBoundingClientRect();
        if (r.width >= 650 && r.height >= 350) {
          modal = cur;
          break;
        }
      }
      cur = cur.parentElement;
    }
    if (modal) break;
  }
  if (!modal) return null;
  const headingRe = /^(полученные достижения|неполученные достижения|unlocked achievements|locked achievements)(\s*\(\d+\))?$/i;
  let best: HTMLElement | null = null;
  let bestTop = Number.POSITIVE_INFINITY;
  for (const node of Array.from(modal.querySelectorAll("*"))) {
    if (!isVisibleEl(node)) continue;
    const text = (node.textContent || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 60 || !headingRe.test(text)) continue;
    const hasChild = Array.from(node.children || []).some((c) => headingRe.test((c.textContent || "").replace(/\s+/g, " ").trim()));
    if (hasChild) continue;
    const top = node.getBoundingClientRect().top;
    if (top < bestTop) {
      bestTop = top;
      best = node as HTMLElement;
    }
  }
  if (best) return best;
  // Fallback: insert before the first block inside the modal.
  const search = modal.querySelector("input");
  if (search) {
    let cur: Element | null = search.parentElement;
    while (cur && cur.parentElement && cur.parentElement !== modal) cur = cur.parentElement;
    if (cur) return cur as HTMLElement;
  }
  return modal as HTMLElement;
}

function renderPicker(): void {
  const doc = mainDoc || ((globalThis as any).document as Document | undefined);
  if (!doc) return;
  const appId = pageAppId();
  if (!appId || !config.enabled) {
    removePicker();
    return;
  }
  const entries = pickerEntries(appId);
  if (entries.length < 1) {
    removePicker();
    return;
  }
  const chosen = selectEntry(appId, config.language);
  const chosenId = chosen ? String(chosen.profile_id) : ORIGINAL_PROFILE;
  const mainHeading = findAchievementsHeading(doc);
  const modalHeading = findModalPickerTarget(doc);
  const targets: Array<{ kind: string; heading: HTMLElement }> = [];
  if (mainHeading) targets.push({ kind: "main", heading: mainHeading });
  if (modalHeading && modalHeading !== mainHeading && (!mainHeading || !mainHeading.contains(modalHeading) && !modalHeading.contains(mainHeading))) {
    targets.push({ kind: "modal", heading: modalHeading });
  }
  const expectedKey = appId + "|" + chosenId + "|" + entries.map((e) => e.profile_id + ":" + (e.team || "")).join(",");
  const same = pickerSlots.length === targets.length &&
    targets.every((t, i) => pickerSlots[i] && pickerSlots[i].key === expectedKey && pickerSlots[i].kind === t.kind && pickerSlots[i].root.isConnected && pickerSlots[i].menu.isConnected);
  if (same) return;
  applySelectionToDom(appId);
  removePicker();
  for (const target of targets) {
    buildPicker(doc, target.heading, target.kind, appId, entries, chosen, chosenId, expectedKey);
  }
  if (pickerSlots.length) {
    const diagKey = "shown:" + expectedKey + ":" + targets.map((t) => t.kind).join(",");
    if (pickerDiag !== diagKey) {
      pickerDiag = diagKey;
      console.info("[AchLocalizer] picker: показан для " + appId + " (" + (chosen ? (chosen.team || chosen.profile_id) : "Оригинал") + ", вариантов " + entries.length + ", мест " + pickerSlots.length + ")");
    }
  }
}

function updatePicker(): void {
  try {
    renderPicker();
  } catch (err) {
    console.warn("[AchLocalizer] picker failed", err);
  }
  const g = globalThis as any;
  if (!pickerObserver && typeof g.MutationObserver === "function" && mainDoc && mainDoc.body) {
    pickerObserver = new g.MutationObserver(() => {
      if (pickerTimer) return;
      pickerTimer = setTimeout(() => {
        pickerTimer = null;
        try {
          renderPicker();
        } catch (err) {}
      }, 120);
    });
    try {
      pickerObserver.observe(mainDoc.body, { childList: true, subtree: true });
    } catch (err) {}
  }
  if (!pickerPoll) {
    pickerPoll = setInterval(() => {
      try {
        renderPicker();
      } catch (err) {}
    }, 500);
  }
}

export function currentStatus(): string {
  return statusText;
}

export function profilesJson(): string {
  return JSON.stringify({
    profiles: indexData ? indexData.profiles : {},
  });
}

async function initializePlugin(): Promise<void> {
  try {
    const rawInstalled = await backend.getInstalledProfiles();
    const parsedInstalled = typeof rawInstalled === "string" ? JSON.parse(rawInstalled) : rawInstalled;
    installedProfiles = parsedInstalled && typeof parsedInstalled === "object" ? parsedInstalled : {};
  } catch (err) {
    installedProfiles = {};
  }
  try {
    const raw = await backend.getConfigJson();
    const stored = typeof raw === "string" ? JSON.parse(raw) : raw;
    reloadConfig(stored.enabled, stored.language, stored.catalogUrl, stored.defaultProfile || "");
  } catch (err) {
    console.error("[AchLocalizer] failed to read backend config", err);
    reloadConfig(true, "russian", DEFAULT_CATALOG_URL, "");
  }
}

function SettingsContent() {
  const [enabled, setEnabled] = usePluginConfig<boolean>("enabled");
  const [language, setLanguage] = usePluginConfig<string>("language");
  const [defaultProfile, setDefaultProfile] = usePluginConfig<string>("defaultProfile");
  const [catalogUrl, setCatalogUrl] = usePluginConfig<string>("catalogUrl");
  const [status, setStatus] = useState(statusText);
  const [profiles, setProfiles] = useState<Record<string, any>>({});
  useEffect(() => {
    const timer = setInterval(() => {
      setStatus(currentStatus());
      try {
        const parsed = JSON.parse(profilesJson());
        setProfiles(parsed.profiles || {});
      } catch (err) {}
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  const isEnabled = enabled !== false;
  const currentLanguage = language ?? "russian";
  const currentUrl = catalogUrl ?? DEFAULT_CATALOG_URL;
  const currentDefault = defaultProfile ?? "";
  const profileIds = Object.keys(profiles).sort((a, b) => {
    const pa = profiles[a] || {}, pb = profiles[b] || {};
    return (
      String(pa.created_at || "").localeCompare(String(pb.created_at || "")) ||
      String(pa.team || a).localeCompare(String(pb.team || b), "ru") ||
      a.localeCompare(b)
    );
  });
  const languageProfiles = profileIds.filter(
    (id) => String((profiles[id] && profiles[id].language) || "").toLowerCase() === currentLanguage.toLowerCase()
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "6px", padding: "4px 0" }}>
      <Field
        label="Переводить достижения"
        description="Подменять названия и описания достижений из общего каталога AchLocalizer в интерфейсе Steam."
        bottomSeparator="standard"
      >
        <input type="checkbox" checked={isEnabled} onChange={(event) => setEnabled(event.target.checked)} />
      </Field>
      <Field
        label="Язык перевода"
        description="Переводы какого языка показывать (независимо от языка интерфейса Steam)."
        bottomSeparator="standard"
      >
        <select value={currentLanguage} onChange={(event) => setLanguage(event.target.value)} style={{ minWidth: "220px" }}>
          {LANGUAGES.map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Команда по умолчанию"
        description="Приоритетнее установленного в Steam перевода; выбор на странице игры — ещё выше."
        bottomSeparator="standard"
      >
        <select value={currentDefault} onChange={(event) => setDefaultProfile(event.target.value)} style={{ minWidth: "220px" }}>
          <option value="">Авто (первый в списке)</option>
          <option value="__original__">Оригинал (без перевода)</option>
          {languageProfiles.map((id) => (
            <option key={id} value={id}>
              {(profiles[id] && profiles[id].team) || id}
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
        Плагин не изменяет файлы Steam и не требует автономного режима. Смена команды по умолчанию
        применяется к играм без ручного выбора; выбор на странице достижений имеет приоритет.
      </div>
    </div>
  );
}

const PluginIcon = () => (
  <span style={{ fontWeight: 800, fontSize: "14px", lineHeight: 1 }}>A</span>
);


function MainDocumentBridge() {
  return (
    <span
      ref={(el) => {
        if (!el || !el.ownerDocument) return;
        const doc = el.ownerDocument;
        if (doc === mainDoc) return;
        if (String(doc.title) === "SharedJSContext" && !(doc.body && doc.body.innerText)) return;
        mainDoc = doc;
        console.info("[AchLocalizer] main document attached: " + String(doc.title));
        updatePicker();
      }}
      style={{ display: "none" }}
    />
  );
}

export default definePlugin(() => {
  void initializePlugin();
  if (mainDoc) updatePicker();
  try {
    routerHook.addGlobalComponent("AchLocalizerMainDocumentBridge", MainDocumentBridge, 7 as any);
  } catch (err) {
    console.warn("[AchLocalizer] addGlobalComponent failed", err);
  }
  return {
    title: "AchLocalizer",
    icon: <PluginIcon />,
    content: <SettingsContent />,
  };
});
