local copy = require("fixture")
local function revise(source, slot, payload)
    local rebuilt = copy(source)
    rebuilt[slot] = payload
    return rebuilt
end
return revise
