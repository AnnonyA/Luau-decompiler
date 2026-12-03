local trace = {}
local function ordered()
    return first >= second
end
local function ordinary()
    return first <= second
end
local env = setmetatable({}, {__index = function(_, key)
    trace[#trace + 1] = key
    return if #trace == 1 then 7 else 2
end})
setfenv(ordered, env)
setfenv(ordinary, env)
print(ordered(), table.concat(trace, ","))
table.clear(trace)
print(ordinary(), table.concat(trace, ","))
