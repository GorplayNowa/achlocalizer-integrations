/* Node tests for catalog-core.js: node extension/tests/core.test.cjs */
"use strict";

const assert = require("assert");
globalThis.nacl = require("../vendor/tweetnacl.min.js");
const core = require("../catalog-core.js");

const ssr = {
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
                    { api_name: "UNTRANSLATED", name: "No translation", description: "Stay as is." },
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

async function main() {
  // findAchievementData walks nested objects and JSON strings
  const data = core.parseSsrAchievements(ssr);
  assert.strictEqual(data.appid, 925950);
  assert.strictEqual(data.groups[0].achievements.length, 3);
  assert.strictEqual(core.findAchievementData({ appid: 1, groups: [] }), null);
  assert.strictEqual(core.findAchievementData(null), null);

  // index validation and entry selection
  const index = core.validateIndex({
    format: core.CATALOG_FORMAT,
    format_version: 2,
    profiles: {
      "alpha-ru": { id: "alpha-ru", team: "Alpha", language: "russian", created_at: "2026-01-01T00:00:00Z" },
      "beta-ru": { id: "beta-ru", team: "Beta", language: "russian", created_at: "2026-06-01T00:00:00Z" },
    },
    entries: [
      { app_id: "925950", language: "russian", profile_id: "beta-ru", team: "Beta", version: "1.1.0", path: "b.json", sha256: "b".repeat(64) },
      { app_id: "925950", language: "russian", profile_id: "alpha-ru", team: "Alpha", version: "1.0.0", path: "a.json", sha256: "a".repeat(64) },
      { app_id: "620", language: "russian", profile_id: "beta-ru", team: "Beta", version: "1.0.0", path: "c.json", sha256: "c".repeat(64) },
    ],
  });
  assert.strictEqual(core.selectCatalogEntry(index, "925950", "russian").path, "a.json");
  assert.strictEqual(core.selectCatalogEntry(index, "925950", "russian", { defaultProfile: "beta-ru" }).path, "b.json");
  assert.strictEqual(core.selectCatalogEntry(index, "925950", "russian", { defaultProfile: "beta-ru", appChoice: "alpha-ru" }).path, "a.json");
  assert.strictEqual(core.selectCatalogEntry(index, "925950", "english"), null);
  assert.strictEqual(core.selectCatalogEntry(index, "620", "russian").path, "c.json");
  assert.throws(() => core.validateIndex(null), /формат/);
  assert.throws(() => core.validateIndex({ format: core.CATALOG_FORMAT, format_version: 1, entries: [] }), /версия/);
  assert.throws(() => core.validateTranslation({ format: "bad" }), /формат/);
  assert.throws(
    () => core.validateTranslation({ format: core.TRANSLATION_FORMAT, format_version: 2, app_id: "1", language: "russian", profile_id: "alpha-ru", team: "Alpha", entries: {} }, "2", "russian", "alpha-ru"),
    /App ID/
  );

  // URL resolution (base_url overrides index location)
  assert.strictEqual(
    core.resolveCatalogUrl("https://x.test/catalog/v1/index.json", "", "games/1/ru.json"),
    "https://x.test/catalog/v1/games/1/ru.json"
  );
  assert.strictEqual(
    core.resolveCatalogUrl("https://x.test/catalog/v1/index.json", "https://cdn.test/cat/", "games/1/ru.json"),
    "https://cdn.test/cat/games/1/ru.json"
  );
  assert.strictEqual(
    core.resolveCatalogUrl("https://x.test/index.json", "", "https://other.test/a.json"),
    "https://other.test/a.json"
  );

  // SHA-256
  const sha = await core.sha256Hex("abc");
  assert.strictEqual(sha, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

  // replacement map uses api_name; no English text is needed in the catalog
  const translation = core.validateTranslation(
    {
      format: core.TRANSLATION_FORMAT,
      format_version: 2,
      app_id: "925950",
      language: "russian",
      profile_id: "alpha-ru",
      team: "Alpha",
      entries: {
        FROG_FAN: { title: "Фанат лягушек", description: "Потолкайте лягушек 1000 раз." },
        LOST_AT_SEA: { title: "Lost at sea" }, // same as source => skipped
        UNTRANSLATED: { title: "" }, // empty => skipped
      },
    },
    "925950",
    "russian",
    "alpha-ru"
  );
  const built = core.buildReplacementMap(data, translation);
  assert.strictEqual(built.total, 3);
  assert.strictEqual(built.matched, 1);
  assert.strictEqual(built.map.get("Frog fan"), "Фанат лягушек");
  assert.strictEqual(built.map.get("Bumped frogs 1000 times."), "Потолкайте лягушек 1000 раз.");
  assert.strictEqual(built.map.has("Lost at sea"), false);
  assert.strictEqual(built.map.has("No translation"), false);

  // DOM text-node replacement with whitespace preservation
  function makeRoot(values) {
    const nodes = values.map(([value, tagName]) => ({
      nodeValue: value,
      parentElement: { tagName: tagName || "DIV" },
    }));
    const documentObject = {
      createTreeWalker(root, what, filter) {
        let index = -1;
        return {
          get currentNode() {
            return nodes[index];
          },
          nextNode() {
            while (++index < nodes.length) {
              if (filter.acceptNode(nodes[index]) === 1) return true;
            }
            return false;
          },
        };
      },
    };
    return { ownerDocument: documentObject, nodes };
  }
  const root = makeRoot([
    ["  Frog fan \n", "H3"],
    ["Bumped frogs 1000 times.", "DIV"],
    ["Frog fan", "SCRIPT"],
    ["  Frog fan  ", "DIV"],
    ["Other text", "DIV"],
    ["Frog fan", "H3"],
  ]);
  const changed = core.applyTranslations(root, built.map);
  assert.strictEqual(changed, 4);
  assert.strictEqual(root.nodes[0].nodeValue, "  Фанат лягушек \n");
  assert.strictEqual(root.nodes[1].nodeValue, "Потолкайте лягушек 1000 раз.");
  assert.strictEqual(root.nodes[2].nodeValue, "Frog fan"); // script is skipped
  assert.strictEqual(root.nodes[3].nodeValue, "  Фанат лягушек  ");
  assert.strictEqual(root.nodes[4].nodeValue, "Other text");
  assert.strictEqual(root.nodes[5].nodeValue, "Фанат лягушек");
  // applying again does not change anything
  assert.strictEqual(core.applyTranslations(root, built.map), 0);

  // Ed25519 signature verification (RFC 8032 test vector: empty message)
  const pubHex = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
  const sigB64 = Buffer.from("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b", "hex").toString("base64");
  // verifyIndexSignature uses the embedded production key, so a vector signed by another key must fail.
  assert.strictEqual(core.verifyIndexSignature("", sigB64), false);
  assert.strictEqual(core.verifyIndexSignature("tampered", "AAAA"), false);
  // and a signature produced by the production public key's counterpart is tested live in CI/deploy.

  // Duplicate English source titles must bind by row context, not global text replacement.
  const dupData = {
    appid: 1,
    groups: [{ id: 0, achievements: [
      { api_name: "MAIN_STORY", name: "Complete the game", description: "Finish the main story.", icon_unachieved: "a1.jpg" },
      { api_name: "COOP_STORY", name: "Complete the game", description: "Finish the co-op story.", icon_unachieved: "b2.jpg" },
      { api_name: "SAME_ALL", name: "Identical", description: "Same description.", icon_unachieved: "same1.jpg" },
      { api_name: "SAME_ALL_2", name: "Identical", description: "Same description.", icon_unachieved: "same2.jpg" },
    ] }],
  };
  const dupTranslation = {
    appid: 1,
    entries: {
      MAIN_STORY: { title: "Пройдите игру" },
      COOP_STORY: { title: "Завершите приключение" },
      SAME_ALL: { title: "Одинаково 1" },
      SAME_ALL_2: { title: "Одинаково 2" },
    },
  };
  const dupRecords = core.achievementRecords(dupData, dupTranslation);
  const mainRes = core.resolveAchievementRow({ name: "Complete the game", description: "Finish the main story.", icons: ["a1.jpg"] }, dupRecords);
  const coopRes = core.resolveAchievementRow({ name: "Complete the game", description: "Finish the co-op story.", icons: ["b2.jpg"] }, dupRecords);
  assert.strictEqual(mainRes.record.apiName, "MAIN_STORY");
  assert.strictEqual(mainRes.record.translatedName, "Пройдите игру");
  assert.strictEqual(coopRes.record.apiName, "COOP_STORY");
  assert.strictEqual(coopRes.record.translatedName, "Завершите приключение");
  // Without a description, icons disambiguate duplicate names.
  const byIcon = core.resolveAchievementRow({ name: "Complete the game", description: null, icons: ["b2.jpg"] }, dupRecords);
  assert.strictEqual(byIcon.record.apiName, "COOP_STORY");
  // Same name and same description without distinguishing icons => ambiguous, must skip.
  const ambiguous = core.resolveAchievementRow({ name: "Identical", description: "Same description.", icons: [] }, dupRecords);
  assert.strictEqual(ambiguous.record, null);
  assert.strictEqual(ambiguous.ambiguous, true);
  // With a unique icon, even identical name+description resolves safely.
  const byIcon2 = core.resolveAchievementRow({ name: "Identical", description: "Same description.", icons: ["same2.jpg"] }, dupRecords);
  assert.strictEqual(byIcon2.record.apiName, "SAME_ALL_2");
  assert.strictEqual(byIcon2.record.translatedName, "Одинаково 2");

  console.log("catalog-core tests: OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
