local trace = {}
local function guarded()
    local old = 10 < lookup(2)
    return emit(if old then 50 else 20)
end
local function ordinary()
    return emit(if 10 < lookup(2) then 50 else 20)
end
local function closures()
    local low, mid, high = first, second, third
    local function c() return high end
    local function a() return low end
    local function b() return mid end
    return c, a, b
end
local env = setmetatable({}, {__index = function(_, key)
    trace[#trace + 1] = key
    if key == "lookup" then return function() return 20 end end
    if key == "emit" then return function(x) return x end end
    return key
end})
setfenv(guarded, env)
setfenv(ordinary, env)
setfenv(closures, env)
print(guarded(), table.concat(trace, ","))
table.clear(trace)
print(ordinary(), table.concat(trace, ","))
table.clear(trace)
local c, a, b = closures()
print(c(), a(), b(), table.concat(trace, ","))
