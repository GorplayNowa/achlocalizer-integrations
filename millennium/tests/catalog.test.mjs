/* Node test for the Millennium frontend catalog helpers.
 * Run: node --experimental-strip-types tests/catalog.test.mjs
 */
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CATALOG_URL,
  applySchemaTranslations,
  resolveCatalogUrl,
  verifyIndexSignature,
  sha256Hex,
  validateIndex,
  validateTranslation,
} from "../frontend/catalog.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogRoot = process.env.ACHLOC_CATALOG_DIR
  ? path.resolve(process.env.ACHLOC_CATALOG_DIR)
  : path.resolve(here, "..", "..", "..", "achlocalizer-catalog");
const catalogDir = path.join(catalogRoot, "catalog", "v2");
const indexPath = path.join(catalogDir, "index.json");
if (!fs.existsSync(indexPath)) {
  console.log("catalog.test.mjs skipped: sibling achlocalizer-catalog is not available");
  process.exit(0);
}

const indexText = fs.readFileSync(indexPath, "utf8");
const index = validateIndex(JSON.parse(indexText));
const entry = index.entries.find((e) => e.app_id === "925950" && e.language === "russian");
assert.ok(entry, "Niko Russian entry exists in index");
const translationText = fs.readFileSync(path.join(catalogDir, entry.path), "utf8");
assert.strictEqual(await sha256Hex(translationText), entry.sha256);
const translation = validateTranslation(JSON.parse(translationText), entry);
assert.strictEqual(translation.FROG_FAN.title, "Фанат лягушек.");
assert.strictEqual(translation.LOST_AT_SEA.description, "Попробовать покинуть остров.");

assert.strictEqual(
  resolveCatalogUrl(DEFAULT_CATALOG_URL, "", entry.path),
  "https://gorplaynowa.github.io/achlocalizer-catalog/v2/teams/tdot-ru/games/925950.json"
);
assert.strictEqual(
  resolveCatalogUrl(DEFAULT_CATALOG_URL, "https://cdn.test/cat/", entry.path),
  "https://cdn.test/cat/teams/tdot-ru/games/925950.json"
);

// invalid documents
assert.throws(() => validateIndex({ format: "x" }), /формат/);
assert.throws(() => validateTranslation({ format: "x" }, entry), /формат/);
assert.throws(
  () => validateTranslation({ format: "achlocalizer-translation", format_version: 2, app_id: "620", profile_id: "tdot-ru", team: "TDoT", language: "russian", entries: {} }, entry),
  /App ID/
);
assert.throws(
  () => validateTranslation({ format: "achlocalizer-translation", format_version: 2, app_id: "925950", language: "english", profile_id: "tdot-ru", team: "TDoT", entries: {} }, entry),
  /Язык/
);

// schema translation: same shape as the object returned by Steam's parser
const schema = {
  appid: 925950,
  language: "english",
  groups: [
    {
      id: 0,
      name: "group name",
      achievements: [
        { internal_key: 256, api_name: "FROG_FAN", name: "Frog fan", description: "Bumped frogs 1000 times." },
        { internal_key: 257, api_name: "LOST_AT_SEA", name: "Lost at sea", description: "Tried to leave the island." },
        { internal_key: 258, api_name: "UNKNOWN_ACH", name: "Keep me", description: "Keep description" },
      ],
    },
  ],
  schema_hash: 123,
};
const result = applySchemaTranslations(schema, translation);
assert.strictEqual(result, schema);
assert.strictEqual(schema.groups[0].achievements[0].name, "Фанат лягушек.");
assert.strictEqual(schema.groups[0].achievements[0].description, "Коснуться лягушек 1000 раз.");
assert.strictEqual(schema.groups[0].achievements[1].name, "Затерянный в море.");
assert.strictEqual(schema.groups[0].achievements[1].description, "Попробовать покинуть остров.");
assert.strictEqual(schema.groups[0].achievements[2].name, "Keep me");
assert.strictEqual(schema.groups[0].achievements[2].description, "Keep description");
assert.strictEqual(schema.groups[0].name, "group name"); // no group entry for Niko
assert.strictEqual(schema.appid, 925950);
assert.strictEqual(schema.schema_hash, 123);

// group names use __group__/<id>
const groupSchema = { groups: [{ id: 2, name: "Basics", achievements: [] }] };
applySchemaTranslations(groupSchema, { "__group__/2": { title: "Основы" } });
assert.strictEqual(groupSchema.groups[0].name, "Основы");

// empty/disabled maps leave the schema intact
assert.deepStrictEqual(applySchemaTranslations({ groups: [] }, {}), { groups: [] });
assert.strictEqual(applySchemaTranslations(null, translation), null);

// index signature API rejects malformed signatures (real signature verified live in Steam)
assert.strictEqual(verifyIndexSignature("{}", "AAAA"), false);
assert.strictEqual(verifyIndexSignature("{}", ""), false);

console.log("millennium catalog.test.mjs: OK");
