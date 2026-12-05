local count = 1
local function inc()
    count += 4
    return count
end
local obj = setmetatable({}, {
    __index = function()
        print("lookup", count)
        return function(_, ...)
            return "proxy", nil, select("#", ...), ...
        end
    end,
})
print(obj:take(count, inc(), count))
