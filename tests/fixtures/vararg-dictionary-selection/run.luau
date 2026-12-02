local selectEntries = require("./subject")
local token = {}
local reads = {}
local values = setmetatable({ [token] = false }, { __index = function(_, key)
    table.insert(reads, key)
    return key == "derive" and 42 or nil
end })
local chosen = selectEntries(values, token, "derive", "absent", nil, "skip")
print(chosen[token] == false, chosen.derive, chosen.absent == nil, chosen.skip == nil,
    table.concat(reads, ","), chosen ~= values)
