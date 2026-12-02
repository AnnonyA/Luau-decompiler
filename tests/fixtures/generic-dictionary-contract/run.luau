local duplicateMap = require("./subject")
local key, marker = {}, {}
local original = setmetatable({[false] = false, [key] = marker, name = 7}, {
    __iter = function() error("pairs must not use this hook") end,
})
local rebuilt = duplicateMap(original)
print(rebuilt ~= original, rebuilt[false] == false, rebuilt[key] == marker, rebuilt.name)
