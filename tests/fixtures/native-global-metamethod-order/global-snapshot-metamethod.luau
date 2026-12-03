local events = {}
local targetEnv = setmetatable({}, { __index = getfenv() })
targetEnv.sink = function(x)
    table.insert(events, "old:" .. tostring(x))
    return x
end
local obj = setmetatable({}, {__unm = function()
    table.insert(events, "unm")
    targetEnv.sink = function(x)
        table.insert(events, "new:" .. tostring(x))
        return x
    end
    return { value = 42 }
end})
local function readBeforeNegation(obj)
    sink((-obj).value, (-obj).value, (-obj).value)
    return 42
end
local function directRead(v)
    return sink(v)
end
setfenv(readBeforeNegation,targetEnv)
setfenv(directRead,targetEnv)
print(readBeforeNegation(obj), directRead(7), table.concat(events, "|"))
