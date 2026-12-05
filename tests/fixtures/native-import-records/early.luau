local fetch = math.max
local ops = {floor = function(value) return "mock:" .. tostring(value) end, max = fetch}
out("mixed", ops.floor(1.5), ops.max(1,2))
