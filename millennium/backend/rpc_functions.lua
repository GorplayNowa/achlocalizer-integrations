local logger = require("logger")
local millennium = require("millennium")
local http = require("http")
local cjson = require("json")

local DEFAULT_CATALOG_URL = "https://achlocalizer.github.io/achlocalizer-catalog/v1/index.json"

local function config_value(key)
    local value = millennium.config.get(key)
    if value == nil then
        if key == "enabled" then
            value = true
        elseif key == "language" then
            value = "russian"
        elseif key == "catalogUrl" then
            value = DEFAULT_CATALOG_URL
        end
    end
    return value
end

local function config_snapshot()
    return {
        enabled = config_value("enabled") == true,
        language = tostring(config_value("language") or "russian"),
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
