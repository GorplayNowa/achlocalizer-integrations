local logger = require("logger")
local millennium = require("millennium")

require("rpc_functions")

local DEFAULT_CATALOG_URL = "https://gorplaynowa.github.io/achlocalizer-catalog/v2/index.json"
local OLD_DEFAULT_CATALOG_URL = "https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json"

local function migrate_catalog_url(value)
    local url = tostring(value or "")
    if url == "" or url == OLD_DEFAULT_CATALOG_URL then
        return DEFAULT_CATALOG_URL
    end
    return url
end
local frontend_loaded = false

local function ensure_default(key, value)
    local current = millennium.config.get(key)
    if current == nil then
        millennium.config.set(key, value)
        return value
    end
    return current
end

local function snapshot()
    return {
        enabled = millennium.config.get("enabled") == true,
        language = tostring(millennium.config.get("language") or "russian"),
        defaultProfile = tostring(millennium.config.get("defaultProfile") or ""),
        catalogUrl = migrate_catalog_url(millennium.config.get("catalogUrl")),
    }
end

local function push_config_to_frontend()
    if not frontend_loaded then
        return
    end
    local cfg = snapshot()
    local ok, err = pcall(function()
        millennium.call_frontend_method("reloadConfig", { cfg.enabled, cfg.language, cfg.catalogUrl, cfg.defaultProfile })
    end)
    if not ok then
        logger:error("Failed to push config to frontend: " .. tostring(err))
    end
end

local function on_load()
    -- Defaults are stored in Millennium's plugin config and can be changed in
    -- the plugin settings page (usePluginConfig in the frontend).
    ensure_default("enabled", true)
    ensure_default("language", "russian")
    ensure_default("defaultProfile", "")
    ensure_default("catalogUrl", DEFAULT_CATALOG_URL)
    if migrate_catalog_url(millennium.config.get("catalogUrl")) ~= tostring(millennium.config.get("catalogUrl") or "") then
        millennium.config.set("catalogUrl", DEFAULT_CATALOG_URL)
    end

    local ok, err = pcall(function()
        millennium.config.on_change(function(key, value)
            logger:info("Config changed: " .. tostring(key) .. " = " .. tostring(value))
            push_config_to_frontend()
        end)
    end)
    if not ok then
        logger:warn("Could not subscribe to config changes: " .. tostring(err))
    end

    logger:info("AchLocalizer backend loaded, Millennium " .. tostring(millennium.version()))
    millennium.ready()
end

local function on_frontend_loaded()
    frontend_loaded = true
    logger:info("Steam UI loaded; pushing AchLocalizer settings to frontend")
    push_config_to_frontend()
end

local function on_unload()
    frontend_loaded = false
    logger:info("AchLocalizer plugin unloaded")
end

-- Steam's UI parses GetGameAchievements in two places and builds objects like:
--   {appid: <var>, language: <var or g.LANGUAGE>, groups: Object.values(...), schema_hash: ..., schema_version: ...}
-- (both are comma-expression results, and the early-return branch uses
-- "groups:[]", which is why the pattern requires groups:Object.values and
-- therefore targets only populated schemas in both parsers).
-- We wrap that object literal with translateSteamSchema(appId, language, schema)
-- from the frontend.  The plugin returns the original object untouched whenever
-- no translation is loaded or the pattern no longer matches (e.g. after a
-- Steam UI update), so it fails safe instead of breaking the page.
local function get_patches()
    return {
        -- Main UI parser (tkt): {appid: t, language: n, groups: Object.values(i)...}
        {
            file = [[chunk~[0-9a-f]+\.js]],
            find = [[\{appid:\w+,language:\w+,groups:Object\.values\([^}]*\}]],
            transforms = {
                {
                    match = [[(\{appid:(\w+),language:(\w+),groups:Object\.values\([^}]*\})]],
                    replace = [[#{{self}}?.translateSteamSchema?.(\2,\3,\1,(typeof document!=="undefined"?document:null))??\1]],
                },
            },
        },
        -- Second parser (GZn / GetGameAchievementsHandler): language:g.LANGUAGE, schema_hash:0
        {
            file = [[chunk~[0-9a-f]+\.js]],
            find = [[\{appid:\w+,language:[\w.]+,groups:Object\.values\([^}]*schema_hash:0,schema_version:[^}]*\}]],
            transforms = {
                {
                    match = [[(\{appid:(\w+),language:([\w.]+),groups:Object\.values\([^}]*schema_hash:0,schema_version:[^}]*\})]],
                    replace = [[#{{self}}?.translateSteamSchema?.(\2,\3,\1,(typeof document!=="undefined"?document:null))??\1]],
                },
            },
        },
    }
end

return {
    on_load = on_load,
    on_frontend_loaded = on_frontend_loaded,
    on_unload = on_unload,
    patches = get_patches(),
}
