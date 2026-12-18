-- Minimal JSON encoder for offline backend tests (flat objects/strings/booleans/numbers).
local json = {}
local function esc(s)
  return '"' .. tostring(s):gsub("\\", "\\\\"):gsub('"', '\\"'):gsub("\n", "\\n") .. '"'
end
local function enc(v)
  local t = type(v)
  if t == "string" then
    return esc(v)
  elseif t == "boolean" or t == "number" then
    return tostring(v)
  elseif t == "table" then
    local parts = {}
    for k, val in pairs(v) do
      parts[#parts + 1] = esc(k) .. ":" .. enc(val)
    end
    return "{" .. table.concat(parts, ",") .. "}"
  end
  return "null"
end
json.encode = enc
json.decode = function(_s)
  return {}
end
return json
