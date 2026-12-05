local ops = {floor = function(value) return "mock:" .. tostring(value) end, max = math.max}
out("mixed", ops.floor(1.5), ops.max(1,2))
