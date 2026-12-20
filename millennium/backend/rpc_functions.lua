local logger = require("logger")
local millennium = require("millennium")
local http = require("http")
local cjson = require("json")

local DEFAULT_CATALOG_URL = "https://gorplaynowa.github.io/achlocalizer-catalog/v2/index.json"
local OLD_DEFAULT_CATALOG_URL = "https://gorplaynowa.github.io/achlocalizer-catalog/v1/index.json"

local function config_value(key)
    local value = millennium.config.get(key)
    if value == nil then
        if key == "enabled" then
            value = true
        elseif key == "language" then
            value = "russian"
        elseif key == "defaultProfile" then
            value = ""
        elseif key == "catalogUrl" then
            value = DEFAULT_CATALOG_URL
        end
    end
    if key == "catalogUrl" and (value == nil or tostring(value) == "" or tostring(value) == OLD_DEFAULT_CATALOG_URL) then
        return DEFAULT_CATALOG_URL
    end
    return value
end

local function config_snapshot()
    return {
        enabled = config_value("enabled") == true,
        language = tostring(config_value("language") or "russian"),
        defaultProfile = tostring(config_value("defaultProfile") or ""),
        catalogUrl = tostring(config_value("catalogUrl") or DEFAULT_CATALOG_URL),
    }
end

---@ffi
---@return string JSON with the current plugin settings
function getConfigJson()
    local ok, encoded = pcall(cjson.encode, config_snapshot())
    if not ok then
        logger:error("Failed to encode config: " .. tostring(encoded))
        return '{"enabled":true,"language":"russian","catalogUrl":"' .. DEFAULT_CATALOG_URL .. '"}'
    end
    return encoded
end

---@ffi
---@param url string
---@return string JSON {ok=boolean, text=string, error=string}
function fetchText(url)
    if type(url) ~= "string" or not url:match("^https?://") then
        return cjson.encode({ ok = false, error = "only http(s) URLs are allowed" })
    end
    local response, err = http.get(url, {
        timeout = 15,
        follow_redirects = true,
        verify_ssl = true,
        user_agent = "AchLocalizer-Millennium/0.1",
        headers = { ["Cache-Control"] = "no-cache" },
    })
    if not response then
        return cjson.encode({ ok = false, error = tostring(err or "request failed") })
    end
    if response.status < 200 or response.status >= 300 then
        return cjson.encode({ ok = false, error = "HTTP " .. tostring(response.status) })
    end
    return cjson.encode({ ok = true, text = response.body or "" })
end

logger:info("AchLocalizer RPC functions registered")


---@ffi
---@return string JSON map app_id -> installed profile_id
function getInstalledProfiles()
    local result = {}
    local base = os.getenv("LOCALAPPDATA")
    if not base or base == "" then
        return "{}"
    end
    local path = base .. "\\AchLocalizer\\installed.json"
    local fh = io.open(path, "r")
    if not fh then
        return "{}"
    end
    local body = fh:read("*a")
    fh:close()
    local ok, decoded = pcall(cjson.decode, body or "")
    if not ok or type(decoded) ~= "table" then
        return "{}"
    end
    for app_id, info in pairs(decoded) do
        if type(info) == "table" then
            local profile_id = info.profile_id or info.profile
            if type(profile_id) == "string" and profile_id ~= "" then
                result[tostring(app_id)] = profile_id
            end
        elseif type(info) == "string" and info ~= "" then
            result[tostring(app_id)] = info
        end
    end
    local encoded_ok, encoded = pcall(cjson.encode, result)
    if not encoded_ok then
        return "{}"
    end
    return encoded
end
