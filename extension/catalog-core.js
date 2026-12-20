/* Pure catalog helpers shared by the content script and tests.
 * Loaded as a classic content script before content.js; exposes AchLocCore.
 */
(function (root) {
  "use strict";

  const DEFAULT_CATALOG_URL =
    "https://gorplaynowa.github.io/achlocalizer-catalog/v2/index.json";
  const DEFAULT_SETTINGS = {
    enabled: true,
    language: "russian",
    defaultProfile: "",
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
    if (data.format_version !== 2 || !Array.isArray(data.entries) || !data.profiles || typeof data.profiles !== "object") {
      throw new Error("Неподдерживаемая версия каталога");
    }
    return data;
  }

  function validateTranslation(data, expectedAppId, expectedLanguage, expectedProfileId) {
    if (!data || typeof data !== "object" || data.format !== TRANSLATION_FORMAT) {
      throw new Error("Некорректный формат файла перевода");
    }
    if (data.format_version !== 2) throw new Error("Неподдерживаемая версия перевода");
    if (expectedAppId && String(data.app_id) !== String(expectedAppId)) {
      throw new Error("App ID перевода не совпадает с игрой");
    }
    if (expectedProfileId && String(data.profile_id || "") !== String(expectedProfileId)) {
      throw new Error("Профиль перевода не совпадает с каталогом");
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

  function profileSortKey(index, entry) {
    const profileId = String(entry.profile_id || "");
    const profile = (index.profiles && index.profiles[profileId]) || {};
    return [
      String(profile.created_at || ""),
      String(profile.team || entry.team || ""),
      profileId,
    ];
  }

  function listCatalogEntries(index, appId, language) {
    const wantedId = String(appId);
    const wantedLang = String(language || "").toLowerCase();
    const entries = (index.entries || []).filter(
      (e) => String(e.app_id) === wantedId && String(e.language).toLowerCase() === wantedLang
    );
    entries.sort((a, b) => {
      const ka = profileSortKey(index, a);
      const kb = profileSortKey(index, b);
      for (let i = 0; i < ka.length; i++) {
        if (ka[i] < kb[i]) return -1;
        if (ka[i] > kb[i]) return 1;
      }
      return 0;
    });
    return entries;
  }

  /**
   * Pick one profile entry for a game.
   * Precedence: per-game user choice -> default team -> installed -> first
   * by profile created_at (oldest profile first).
   */
  function selectCatalogEntry(index, appId, language, options) {
    const entries = listCatalogEntries(index, appId, language);
    if (!entries.length) return null;
    const opts = options || {};
    for (const wanted of [opts.appChoice, opts.defaultProfile, opts.installedProfile]) {
      if (!wanted) continue;
      const found = entries.find((e) => String(e.profile_id) === String(wanted));
      if (found) return found;
    }
    return entries[0];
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


  function iconBasename(url) {
    return String(url || "").split(/[\\/]/).pop().split("?")[0].toLowerCase();
  }

  /** Build per-achievement records with stable api_name and source/translated texts. */
  function achievementRecords(achievementData, translation) {
    const entries = (translation && translation.entries) || {};
    const records = [];
    for (const group of (achievementData && achievementData.groups) || []) {
      for (const ach of (group && group.achievements) || []) {
        if (!ach || !ach.api_name) continue;
        const entry = entries[ach.api_name];
        if (!entry) continue;
        const icons = [ach.icon_achieved, ach.icon_unachieved]
          .map(iconBasename)
          .filter((name) => name && name !== "undefined");
        records.push({
          apiName: ach.api_name,
          sourceName: normalizeText(ach.name),
          sourceDescription: normalizeText(ach.description),
          translatedName: typeof entry.title === "string" ? entry.title : "",
          translatedDescription: typeof entry.description === "string" ? entry.description : "",
          icons,
        });
      }
    }
    return records;
  }

  /**
   * Resolve one DOM row (name + description + icon basenames) to exactly one
   * achievement record.  Returns { record, ambiguous }.  If several records
   * share the same source name/description and icons do not disambiguate,
   * record is null and ambiguous is true: the safe fallback is to skip the row.
   */
  function resolveAchievementRow(rowInfo, records) {
    const name = String(rowInfo.name || "").trim();
    const pool = records.filter((r) => r.sourceName.trim() === name);
    if (!pool.length) return { record: null, ambiguous: false };
    const description = rowInfo.description == null ? null : String(rowInfo.description).trim();
    let candidates = pool;
    if (description !== null) {
      const exact = pool.filter((r) => r.sourceDescription.trim() === description);
      if (!exact.length) return { record: null, ambiguous: false };
      candidates = exact;
    }
    if (candidates.length === 1) return { record: candidates[0], ambiguous: false };
    const icons = new Set((rowInfo.icons || []).map(iconBasename).filter(Boolean));
    if (icons.size) {
      const byIcon = candidates.filter((r) => r.icons.some((icon) => icons.has(icon)));
      if (byIcon.length === 1) return { record: byIcon[0], ambiguous: false };
    }
    if (candidates.length === pool.length && description === null && pool.length === 1) {
      return { record: pool[0], ambiguous: false };
    }
    return { record: null, ambiguous: true, candidates: candidates.length };
  }

  const SKIP_TEXT_PARENTS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "CODE", "PRE"]);
  let rowBindings = new WeakMap();
  const reportedAmbiguousRows = new WeakSet();

  function resetRowBindings() {
    rowBindings = new WeakMap();
  }

  function textNodesIn(root, doc) {
    const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return 2;
        if (SKIP_TEXT_PARENTS.has(parent.tagName)) return 2;
        if (!node.nodeValue || !node.nodeValue.trim()) return 2;
        return 1;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }

  const changedTextNodes = new Set();

  function replaceNodeText(node, translated) {
    const original = node.nodeValue;
    const match = original.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!match || !translated || translated === match[2]) return false;
    if (!changedTextNodes.has(node)) {
      node.__achlocOriginal = original;
      changedTextNodes.add(node);
    }
    node.nodeValue = match[1] + translated + match[3];
    return true;
  }

  function resetAchievementTexts() {
    for (const node of changedTextNodes) {
      if (typeof node.__achlocOriginal === "string") node.nodeValue = node.__achlocOriginal;
      try { delete node.__achlocOriginal; } catch (err) {}
    }
    changedTextNodes.clear();
  }

  function rowIcons(element) {
    if (!element || typeof element.querySelectorAll !== "function") return [];
    return Array.from(element.querySelectorAll("img"))
      .map((img) => {
        const src = (img.getAttribute && img.getAttribute("src")) || img.src || "";
        return iconBasename(src);
      })
      .filter(Boolean);
  }

  /**
   * DOM-aware translation bound to concrete achievement rows by api_name.
   * Never performs a global text replacement: every changed text node belongs
   * to a row resolved to a single api_name; ambiguous rows are skipped.
   */
  function applyAchievementTranslations(doc, achievementData, translation, log) {
    const stats = { matched: 0, replaced: 0, ambiguous: 0, skipped: 0 };
    const records = achievementRecords(achievementData, translation);
    if (!records.length || !doc || !doc.body) return stats;
    const byName = new Map();
    for (const record of records) {
      const key = record.sourceName.trim();
      if (!key) continue;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(record);
    }
    const nodes = textNodesIn(doc.body, doc);
    for (const node of nodes) {
      const text = node.nodeValue.trim();
      const pool = byName.get(text);
      if (!pool) continue;
      const parent = node.parentElement;
      if (!parent) continue;
      const descSet = new Set(pool.map((r) => r.sourceDescription.trim()).filter(Boolean));
      let row = null;
      let descNode = null;
      let boundRecord = null;
      let element = parent;
      for (let depth = 0; depth < 10 && element; depth++) {
        if (element === doc.body || element === doc.documentElement) break;
        if (rowBindings.has(element)) {
          row = element;
          boundRecord = rowBindings.get(element);
          break;
        }
        const icons = rowIcons(element);
        const descCandidates = descSet.size
          ? textNodesIn(element, doc).filter((n) => n !== node && descSet.has(n.nodeValue.trim()))
          : [];
        const iconMatches = icons.length && pool.some((r) => r.icons.some((ic) => icons.includes(ic)));
        if (descCandidates.length || iconMatches) {
          row = element;
          descNode = descCandidates[0] || null;
          break;
        }
        element = element.parentElement;
      }
      if (!row) {
        stats.skipped += 1;
        continue;
      }
      let record = boundRecord;
      if (!record) {
        const icons = rowIcons(row);
        const descText = descNode ? descNode.nodeValue.trim() : null;
        const resolved = resolveAchievementRow({ name: text, description: descText, icons }, pool);
        if (resolved.ambiguous) {
          stats.ambiguous += 1;
          if (!reportedAmbiguousRows.has(row)) {
            reportedAmbiguousRows.add(row);
            if (log) log("неоднозначное достижение пропущено: " + text);
          }
          continue;
        }
        if (!resolved.record) {
          stats.skipped += 1;
          continue;
        }
        record = resolved.record;
        rowBindings.set(row, record);
      }
      stats.matched += 1;
      if (record.translatedName && record.translatedName.trim() && record.translatedName.trim() !== text) {
        if (replaceNodeText(node, record.translatedName)) stats.replaced += 1;
      }
      if (descNode && record.translatedDescription && record.translatedDescription.trim()) {
        const descSource = descNode.nodeValue.trim();
        if (descSource === record.sourceDescription.trim() && descSource !== record.translatedDescription.trim()) {
          if (replaceNodeText(descNode, record.translatedDescription)) stats.replaced += 1;
        }
      }
    }
    return stats;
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
    listCatalogEntries,
    selectCatalogEntry,
    buildReplacementMap,
    applyTranslations,
    achievementRecords,
    resolveAchievementRow,
    applyAchievementTranslations,
    resetRowBindings,
    resetAchievementTexts,
    catalogCacheKey,
    translationCacheKey,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.AchLocCore;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
