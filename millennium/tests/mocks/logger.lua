-- Minimal mock of Millennium's logger for offline backend tests.
local logger = {}
function logger:info(...) end
function logger:warn(...) end
function logger:error(...) end
return logger
