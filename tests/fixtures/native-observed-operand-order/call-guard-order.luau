local trace = {}
local function guarded()
    local old = lookup(0.1)
    return emit(if old == "yes" then 50 else 20)
end
local function ordinary()
    return emit(if lookup(0.1) == "yes" then 50 else 20)
end
local env = setmetatable({}, {__index = function(_, key)
    trace[#trace + 1] = key
    if key == "lookup" then return function() return "yes" end end
    return function(x) return x end
end})
setfenv(guarded, env)
setfenv(ordinary, env)
print(guarded(), table.concat(trace, ","))
table.clear(trace)
print(ordinary(), table.concat(trace, ","))
