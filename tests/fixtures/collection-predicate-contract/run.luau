local someValue = require("./subject")
local values, calls = {false, 9, "x"}, {}
local ok = someValue(values, function(value, index, source)
    assert(source == values and source[index] == value)
    table.insert(calls, index)
    if index == 2 then return 0, "unused" end
    return false
end)
local nope = someValue(values, function() return nil, true end)
print(ok, nope, table.concat(calls, ","))
