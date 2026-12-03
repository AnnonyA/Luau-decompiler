local loads = 0
local env = setmetatable({}, {__index = function(_, key)
    if key == "probe" then
        loads += 1
        return loads == 1
    end
    return nil
end})
local function twoReads()
    local result
    if probe then
        result = probe
    else
        result = "fallback"
    end
    return result
end
local function oneRead()
    return probe or "fallback"
end
setfenv(twoReads, env)
setfenv(oneRead, env)
print(twoReads(), loads)
loads = 0
print(oneRead(), loads)
