local join = require("./subject")
local order = {}
local opaque = {}
local marker = {}
local keys = setmetatable({opaque, false, "gone"}, {
    __index = function() error("unexpected key lookup") end,
})
local values = setmetatable({}, {
    __index = function(_, i)
        table.insert(order, i)
        if i == 1 then return marker end
        if i == 2 then return false end
        return nil
    end,
})
local result = join(keys, values)
print(result[opaque] == marker, result[false] == false, result.gone == nil, table.concat(order, ","))
