/* Integration test for content.js + catalog-core.js with a mocked browser/DOM.
 * Uses the real catalog files from ../../../achlocalizer-catalog if present.
 * Run: node extension/tests/content.test.cjs
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const core = require("../catalog-core.js");

async function main() {
  const catalogDir = path.resolve(__dirname, "..", "..", "..", "achlocalizer-catalog", "catalog", "v2");
  const indexPath = path.join(catalogDir, "index.json");
  const translationPath = path.join(catalogDir, "teams", "tdot-ru", "games", "925950.json");
  if (!fs.existsSync(indexPath) || !fs.existsSync(translationPath)) {
    console.log("content test skipped: sibling achlocalizer-catalog is not available");
    return;
  }
  const indexText = fs.readFileSync(indexPath, "utf8");
  const translationText = fs.readFileSync(translationPath, "utf8");
  const index = JSON.parse(indexText);
  const entry = index.entries.find((e) => e.app_id === "925950" && e.language === "russian");
  assert.ok(entry);
  assert.strictEqual(await core.sha256Hex(translationText), entry.sha256);

  const testCatalogUrl = "https://catalog.test/v2/index.json";
  const base = "https://catalog.test/v2/";
  const files = {
    [base + "index.json"]: indexText,
    [base + entry.path]: translationText,
  };

  // Real SSR structure from Steam Community (abbreviated).
  const ssrData = {
    renderContext: {
      queryData: JSON.stringify({
        queries: [
          {
            state: {
              data: {
                appid: 925950,
                language: "english",
                groups: [
                  {
                    id: 0,
                    achievements: [
                      { api_name: "FROG_FAN", name: "Frog fan", description: "Bumped frogs 1000 times." },
                      { api_name: "LOST_AT_SEA", name: "Lost at sea", description: "Tried to leave the island." },
                    ],
                  },
                ],
              },
            },
          },
        ],
      }),
    },
  };
  const ssrText = JSON.stringify(ssrData);

  // --- mock DOM -------------------------------------------------------
  const textNodes = [
    { nodeValue: "Frog fan", parentElement: { tagName: "H3" } },
    { nodeValue: "Bumped frogs 1000 times.", parentElement: { tagName: "DIV" } },
    { nodeValue: "Unrelated text", parentElement: { tagName: "P" } },
  ];
  const documentMock = {
    readyState: "complete",
    getElementById(id) {
      return id === "valve-ssr-data" ? { textContent: ssrText } : null;
    },
    createTreeWalker(root, what, filter) {
      let index = -1;
      return {
        get currentNode() {
          return textNodes[index];
        },
        nextNode() {
          while (++index < textNodes.length) {
            if (filter.acceptNode(textNodes[index]) === 1) return true;
          }
          return false;
        },
      };
    },
    addEventListener() {},
  };
  const body = { ownerDocument: documentMock };
  documentMock.body = body;
  globalThis.document = documentMock;
  globalThis.location = { pathname: "/stats/925950/achievements", search: "?achloc_debug=1" };
  globalThis.window = { addEventListener() {} };
  globalThis.MutationObserver = class {
    constructor(cb) {
      this.cb = cb;
    }
    observe() {}
    disconnect() {}
  };

  // --- mock extension APIs -------------------------------------------
  const store = {
    achloc_settings: {
      enabled: true,
      language: "russian",
      catalogUrl: testCatalogUrl,
      cacheTtlMinutes: 360,
    },
  };
  const storageGet = async (keys) => {
    if (keys === null || keys === undefined) return Object.assign({}, store);
    if (Array.isArray(keys)) {
      const out = {};
      for (const k of keys) if (k in store) out[k] = store[k];
      return out;
    }
    const out = {};
    for (const [k, def] of Object.entries(keys)) out[k] = k in store ? store[k] : def;
    return out;
  };
  globalThis.chrome = {
    storage: {
      local: {
        get: storageGet,
        set: async (values) => Object.assign(store, values),
        remove: async (keys) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
        },
      },
    },
    runtime: {
      async sendMessage(message) {
        assert.strictEqual(message.type, "achloc:fetchText");
        if (Object.prototype.hasOwnProperty.call(files, message.url)) {
          return { ok: true, text: files[message.url] };
        }
        return { ok: false, error: "404 " + message.url };
      },
    },
  };

  // --- run content script --------------------------------------------
  const contentSource = fs.readFileSync(path.join(__dirname, "..", "content.js"), "utf8");
  // eslint-disable-next-line no-eval
  (0, eval)(contentSource);
  await new Promise((resolve) => setTimeout(resolve, 100));

  assert.strictEqual(textNodes[0].nodeValue, "Фанат лягушек.");
  assert.strictEqual(textNodes[1].nodeValue, "Коснуться лягушек 1000 раз.");
  assert.strictEqual(textNodes[2].nodeValue, "Unrelated text");
  assert.ok(store["achloc_index:" + testCatalogUrl], "index cached");
  assert.ok(store["achloc_translation:" + entry.sha256], "translation cached");

  // cached run with the network disabled still translates
  const secondRunNodes = [
    { nodeValue: "Frog fan", parentElement: { tagName: "H3" } },
    { nodeValue: "Bumped frogs 1000 times.", parentElement: { tagName: "DIV" } },
  ];
  textNodes.length = 0;
  textNodes.push(...secondRunNodes);
  globalThis.chrome.runtime.sendMessage = async () => ({ ok: false, error: "offline" });
  (0, eval)(contentSource);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.strictEqual(textNodes[0].nodeValue, "Фанат лягушек.");
  assert.strictEqual(textNodes[1].nodeValue, "Коснуться лягушек 1000 раз.");

  console.log("content.js integration test: OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
