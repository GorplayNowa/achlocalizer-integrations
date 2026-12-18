-- Minimal mock of Millennium's http module for offline backend tests.
local h = {}
function h.get(url, _options)
  local calls = TEST_STATE.http_calls
  calls[#calls + 1] = { url = url }
  if url:find("fail", 1, true) then
    return nil, "network down"
  end
  if url:find("404", 1, true) then
    return { status = 404, body = "not found" }, nil
  end
  return { status = 200, body = '{"ok":true}' }, nil
end
return h
