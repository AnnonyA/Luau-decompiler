local count = 1
local function inc()
    count += 4
    return count
end
local obj = {}
function obj:take(...)
    return "old", ...
end
function obj:take(...)
    return "new", count, nil, ...
end
print(obj:take(count, inc(), count))
