/* Pure catalog helpers shared by the content script and tests.
 * Loaded as a classic content script before content.js; exposes AchLocCore.
 */
(function (root) {
  "use strict";

  const DEFAULT_CATALOG_URL =
    "https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json";
  const DEFAULT_SETTINGS = {
    enabled: true,
    language: "russian",
    catalogUrl: DEFAULT_CATALOG_URL,
    cacheTtlMinutes: 360,
  };
  const TRANSLATION_FORMAT = "achlocalizer-translation";
  const CATALOG_FORMAT = "achlocalizer-catalog";
  const CATALOG_PUBLIC_KEY_HEX =
    "aa2121d05bb42bc0af7283936994c3d8f1c43300576bb635391e4fe9d49ad970";
  const OFFICIAL_CATALOG_PREFIX =
    "https://gorplaynowa.github.io/achlocalizer-catalog/";

  function hexToBytes(hex) {
    if (typeof hex !== "string" || hex.length % 2 !== 0) return null;
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
      const byte = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      if (Number.isNaN(byte)) return null;
      out[i] = byte;
    }
    return out;
  }

  function base64ToBytes(text) {
    const binary = atob(String(text || "").trim());
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  function verifyIndexSignature(indexText, signatureText) {
    try {
      if (!root.nacl || !root.nacl.sign || !root.nacl.sign.detached) return false;
      const pub = hexToBytes(CATALOG_PUBLIC_KEY_HEX);
      const sig = base64ToBytes(signatureText);
      if (!pub || !sig || sig.length !== 64) return false;
      return root.nacl.sign.detached.verify(
        new TextEncoder().encode(indexText),
        sig,
        pub
      );
    } catch (err) {
      return false;
    }
  }

  function normalizeText(value) {
    return typeof value === "string" ? value.replace(/\r\n/g, "\n") : "";
  }

  /** Recursively find {appid, language, groups:[{achievements:[...]}]} in SSR data. */
  function findAchievementData(value, depth) {
    if (depth === undefined) depth = 0;
    if (depth > 40 || value === null || value === undefined) return null;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findAchievementData(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length > 2) {
        try {
          return findAchievementData(JSON.parse(trimmed), depth + 1);
        } catch (err) {
          return null;
        }
      }
      return null;
    }
    if (typeof value !== "object") return null;
    if (
      value.appid !== undefined &&
      Array.isArray(value.groups) &&
      value.groups.some((g) => g && Array.isArray(g.achievements))
    ) {
      return value;
    }
    for (const key of Object.keys(value)) {
      const found = findAchievementData(value[key], depth + 1);
      if (found) return found;
    }
    return null;
  }

  function parseSsrAchievements(ssrJson) {
    return findAchievementData(ssrJson);
  }

  function resolveCatalogUrl(indexUrl, baseUrl, path) {
    if (/^https?:\/\//i.test(path)) return path;
    let base = (baseUrl || "").trim();
    if (!base) {
      base = indexUrl.replace(/[^/]*$/, "");
    }
    if (!base.endsWith("/")) base += "/";
    return base + path.replace(/^\/+/, "");
  }

  async function sha256Hex(text) {
    const data = new TextEncoder().encode(text);
    if (root.crypto && root.crypto.subtle) {
      const digest = await root.crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
    throw new Error("crypto.subtle is unavailable");
  }

  function validateIndex(data) {
    if (!data || typeof data !== "object" || data.format !== CATALOG_FORMAT) {
      throw new Error("Некорректный формат index.json каталога");
    }
    if (data.format_version !== 1 || !Array.isArray(data.entries)) {
      throw new Error("Неподдерживаемая версия каталога");
    }
    return data;
  }

  function validateTranslation(data, expectedAppId, expectedLanguage) {
    if (!data || typeof data !== "object" || data.format !== TRANSLATION_FORMAT) {
      throw new Error("Некорректный формат файла перевода");
    }
    if (data.format_version !== 1) throw new Error("Неподдерживаемая версия перевода");
    if (expectedAppId && String(data.app_id) !== String(expectedAppId)) {
      throw new Error("App ID перевода не совпадает с игрой");
    }
    if (
      expectedLanguage &&
      String(data.language).toLowerCase() !== String(expectedLanguage).toLowerCase()
    ) {
      throw new Error("Язык перевода не совпадает с выбранным");
    }
    if (!data.entries || typeof data.entries !== "object") {
      throw new Error("В переводе нет entries");
    }
    return data;
  }

  function selectCatalogEntry(index, appId, language) {
    const wantedId = String(appId);
    const wantedLang = String(language || "").toLowerCase();
    const entries = index.entries.filter(
      (e) => String(e.app_id) === wantedId && String(e.language).toLowerCase() === wantedLang
    );
    if (!entries.length) return null;
    entries.sort((a, b) => {
      const ka = String(a.updated_at || "") + "|" + String(a.version || "");
      const kb = String(b.updated_at || "") + "|" + String(b.version || "");
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    return entries[entries.length - 1];
  }

  /**
   * Build a map of exact source strings (names/descriptions) to translations.
   * Uses api_name from the SSR data, so no English text has to be stored in
   * the catalog.
   */
  function buildReplacementMap(achievementData, translation) {
    const map = new Map();
    const entries = (translation && translation.entries) || {};
    let matched = 0;
    let total = 0;
    for (const group of achievementData.groups || []) {
      for (const ach of (group && group.achievements) || []) {
        const apiName = ach && ach.api_name;
        if (!apiName) continue;
        total += 1;
        const entry = entries[apiName];
        if (!entry) continue;
        let used = false;
        if (typeof entry.title === "string" && entry.title.trim()) {
          const sourceName = normalizeText(ach.name);
          if (sourceName.trim() && sourceName !== entry.title) {
            map.set(sourceName, entry.title);
            used = true;
          }
        }
        if (typeof entry.description === "string" && entry.description.trim()) {
          const sourceDesc = normalizeText(ach.description);
          if (sourceDesc.trim() && sourceDesc !== entry.description) {
            map.set(sourceDesc, entry.description);
            used = true;
          }
        }
        if (used) matched += 1;
      }
    }
    return { map, matched, total };
  }

  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "CODE", "PRE"]);

  /** Replace exact text-node matches while preserving surrounding whitespace. */
  function applyTranslations(rootNode, replacementMap) {
    if (!rootNode || !replacementMap || replacementMap.size === 0) return 0;
    const walker = rootNode.ownerDocument.createTreeWalker(rootNode, 4 /* SHOW_TEXT */, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return 2; // REJECT
        if (SKIP_TAGS.has(parent.tagName)) return 2;
        if (!node.nodeValue || !node.nodeValue.trim()) return 2;
        return 1; // ACCEPT
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let replaced = 0;
    for (const node of nodes) {
      const original = node.nodeValue;
      const match = original.match(/^(\s*)([\s\S]*?)(\s*)$/);
      if (!match) continue;
      const core = match[2];
      const translated = replacementMap.get(core);
      if (typeof translated !== "string" || translated === core) continue;
      node.nodeValue = match[1] + translated + match[3];
      replaced += 1;
    }
    return replaced;
  }

  function catalogCacheKey(url) {
    return "achloc_index:" + url;
  }

  function translationCacheKey(sha) {
    return "achloc_translation:" + sha;
  }

  root.AchLocCore = {
    DEFAULT_CATALOG_URL,
    DEFAULT_SETTINGS,
    TRANSLATION_FORMAT,
    CATALOG_FORMAT,
    CATALOG_PUBLIC_KEY_HEX,
    OFFICIAL_CATALOG_PREFIX,
    verifyIndexSignature,
    findAchievementData,
    parseSsrAchievements,
    resolveCatalogUrl,
    sha256Hex,
    validateIndex,
    validateTranslation,
    selectCatalogEntry,
    buildReplacementMap,
    applyTranslations,
    catalogCacheKey,
    translationCacheKey,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.AchLocCore;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
