local count = 1
local function inc()
    count += 4
    return count
end
local obj = {}
function obj:take(...)
    return type(self), nil, select("#", ...), ...
end
print(obj:take(count, inc(), count))
