local copy = require("fixture")
local function revise(source, slot, payload)
    local rebuilt = copy(source)
    rebuilt[slot] = payload
    return source
end
return revise
