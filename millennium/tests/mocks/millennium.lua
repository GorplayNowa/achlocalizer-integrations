-- Minimal mock of Millennium's Lua API for offline backend tests.
local cfg = {}
local listeners = {}
local m = {}
function m.version()
  return "3.7.0"
end
function m.ready()
  TEST_STATE.ready = (TEST_STATE.ready or 0) + 1
  return true
end
m.config = {}
function m.config.get(key)
  return cfg[key]
end
function m.config.set(key, value)
  cfg[key] = value
end
function m.config.on_change(cb)
  listeners[#listeners + 1] = cb
end
function m.test_change(key, value)
  cfg[key] = value
  for _, cb in ipairs(listeners) do
    cb(key, value)
  end
end
function m.call_frontend_method(name, params)
  local calls = TEST_STATE.frontend_calls
  calls[#calls + 1] = { name = name, params = params }
end
return m
