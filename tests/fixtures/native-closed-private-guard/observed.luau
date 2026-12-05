local config = {enabled = false}
local useConfig = false
local trace = {}
local function supported()
    if useConfig then
        return config.enabled
    end
    return true
end
setmetatable(config, {__index = function(_, key)
    trace[#trace + 1] = key .. ":" .. tostring(debug.info(2, "n"))
    return "observed"
end})
config.enabled = nil
local first = supported()
useConfig = true
local second = supported()
print(first, second, table.concat(trace, ";"))
