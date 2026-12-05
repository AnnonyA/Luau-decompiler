local log = {}

local function capture(tag, ...)
    table.insert(log, tag)
    print(tag, select("#", ...), ...)
end

local function packet(tag)
    table.insert(log, tag)
    return "first", nil, "last"
end

local obj = {}
function obj:observe(...)
    capture("method", ...)
end

local array = { "prefix", packet("array") }
for i = 1, 4 do
    print(i, array[i])
end
obj:observe(packet("method argument"))
print("ordinary", packet("last argument"))
obj:observe((packet("parenthesized")))
obj:observe(packet("non-final argument"), "fixed")
local map = { key = packet("named field") }
print(map.key)
print(table.concat(log, ";"))
