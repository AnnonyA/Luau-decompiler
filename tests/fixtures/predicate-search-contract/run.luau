local findMatch = require("./subject")
local array, calls = {1, 2, 3}, {}
local function predicate(value, index, owner)
    assert(owner == array)
    table.insert(calls, index)
    if value == 2 then return 0, "extra" end
    return nil, true
end
local first = findMatch(array, predicate, "default")
local offset = findMatch(array, predicate, -1)
local noMatch = table.pack(findMatch(array, function() return false end, 1))
print(first, offset, noMatch.n, table.concat(calls, ","))
