local copy = require("./subject")
local accesses = {}
local token = {}
local object = setmetatable({}, {
    __len = function()
        table.insert(accesses, "length")
        return 3
    end,
    __index = function(_, i)
        table.insert(accesses, i)
        if i == 1 then return token end
        if i == 3 then return "end" end
    end,
})
local output = copy(object)
print(table.concat(accesses, ","), output[1] == token, output[2] == nil, output[3])
